import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { seed, derive, reduce, type State, type Action } from '../src/store';
import { handle, emptyCtx, classify, splitCommands, type Ctx, type Env, type Reply } from '../src/assistant';
import { workbookBytes, reportFilename } from '../src/reports';

const NOW = new Date(2026, 10, 27, 15, 0).getTime();

/** A real store (reducer) + a real workbook writer, captured in memory. */
function harness(failExport = false) {
  let state: State = { ...seed(), txns: [] };
  let clock = NOW;
  const files: { name: string; wb: XLSX.WorkBook }[] = [];
  const env: Env = {
    get: () => ({ s: state, derived: derive(state.products, state.txns) }),
    apply: (a: Action) => { try { state = reduce(state, a); return { ok: true }; } catch (e) { return { ok: false, error: (e as Error).message }; } },
    makeFile: (r, v) => {
      if (failExport) return { ok: false, error: 'disk full' };
      const bytes = workbookBytes(r);
      const name = reportFilename(r, v);
      files.push({ name, wb: XLSX.read(bytes, { type: 'array' }) });
      return { ok: true, filename: name };
    },
    now: () => clock,
  };
  let ctx: Ctx = emptyCtx();
  const say = (text: string): Reply[] => { clock += 6000; const o = handle(text, ctx, env); ctx = o.ctx; return o.replies; };
  const sheet = (i = files.length - 1, name?: string) => XLSX.utils.sheet_to_json<Record<string, unknown>>(files[i].wb.Sheets[name ?? files[i].wb.SheetNames[1]]);
  return { env, say, get ctx() { return ctx; }, get state() { return state; }, files, sheet };
}

const PRIMARY = "Record that I bought 10 kilos of rice from Kumar for 500 rupees, 5 kilos of sugar for 250 rupees, and 2 litres of oil for 360 rupees. Then prepare today's purchase report in Excel.";

test('intent recognition is feature-based, not exact phrases', () => {
  const c = emptyCtx();
  const i = (t: string, ctx = c) => classify(t, ctx).intent;
  assert.equal(i('I sold 2 kg sugar'), 'RECORD_TRANSACTION');
  assert.equal(i('bought five packets of tea from Selvam'), 'RECORD_TRANSACTION');
  assert.equal(i('how much did I sell today'), 'QUERY_BUSINESS_DATA');
  assert.equal(i('prepare the sales report in excel'), 'GENERATE_EXCEL');
  assert.equal(i('can you make me a purchase summary'), 'GENERATE_REPORT');
  assert.equal(i('open the stock screen'), 'NAVIGATE');
  assert.equal(i('show records of Ravi'), 'SEARCH_RECORDS');
  assert.equal(i('help'), 'HELP');
  assert.equal(i('yes save it'), 'CONFIRM_PENDING_ACTION', 'routed to the confirm handler, which reports nothing is pending');
  assert.deepEqual(splitCommands(PRIMARY).length, 2);
});

test('1–2, 5–7. primary flow: three purchases → review → confirm → real Excel from stored records', () => {
  const h = harness();
  const r1 = h.say(PRIMARY);
  assert.equal(r1[0].intent, 'RECORD_TRANSACTION');
  assert.match(r1[0].say, /Three purchases detected/);
  assert.equal(h.state.txns.length, 0, 'nothing saved before confirmation');
  const p = h.ctx.pending!;
  assert.equal(p.kind, 'review');
  if (p.kind !== 'review') return;
  assert.deepEqual(p.drafts.map(d => [d.type, d.qty, d.rate, d.amount, d.partyId]), [
    ['purchase', 10, 50, 500, 's1'], ['purchase', 5, 50, 250, 's1'], ['purchase', 2, 180, 360, 's1'],
  ]);
  assert.deepEqual(p.after.length, 1, 'report request waits for confirmation');

  const r2 = h.say('confirm');
  assert.match(r2[0].say, /3 purchase records have been saved/);
  assert.equal(h.state.txns.length, 3);
  assert.equal(r2[1].intent, 'GENERATE_EXCEL');
  assert.match(r2[1].say, /Excel report is ready: 3 transactions, total ₹1,110/);

  const wb = h.files[0].wb;
  assert.deepEqual(wb.SheetNames, ['Summary', 'Purchases']);
  const rows = h.sheet();
  assert.equal(rows.length, 4, '3 purchases + TOTAL row');
  assert.deepEqual(Object.keys(rows[0]), ['Date', 'Product', 'Quantity', 'Unit', 'Unit price (₹)', 'Total (₹)', 'Supplier', 'Payment status']);
  assert.deepEqual(rows.slice(0, 3).map(r => [r.Product, r.Quantity, r.Unit, r['Unit price (₹)'], r['Total (₹)'], r.Supplier, r['Payment status']]), [
    // payment was never mentioned → "Not specified", never silently "Paid"
    ['Rice', 10, 'kg', 50, 500, 'Kumar', 'Not specified'], ['Sugar', 5, 'kg', 50, 250, 'Kumar', 'Not specified'], ['Oil', 2, 'litre', 180, 360, 'Kumar', 'Not specified'],
  ]);
  assert.equal(rows[3]['Total (₹)'], 1110);
  const summary = XLSX.utils.sheet_to_json<{ Field: string; Value: unknown }>(wb.Sheets.Summary);
  assert.equal(summary.find(x => x.Field === 'Transaction count')!.Value, 3);
  assert.equal(summary.find(x => x.Field === 'Total purchase value')!.Value, 1110);
});

test('3. ambiguous price triggers a clarification and blocks saving', () => {
  const h = harness();
  const r = h.say('Bought 3 kg dal from Kumar at 90 rupees');
  assert.match(r[0].say, /per kg or the total/);
  const c = h.say('confirm');
  assert.match(c[0].say, /can't save yet/);
  assert.equal(h.state.txns.length, 0);
  h.say('No, the price is 90 per kg');
  h.say('confirm');
  assert.equal(h.state.txns[0].amount, 270);
});

test('4. voice correction of a pending item', () => {
  const h = harness();
  h.say('Bought 10 kg rice from Kumar for 500 rupees and 5 kg sugar for 250 rupees');
  const r = h.say('Actually, make the sugar 6 kilos');
  assert.equal(r[0].intent, 'CORRECT_PENDING_ACTION');
  const p = h.ctx.pending!;
  assert.ok(p.kind === 'review' && p.drafts[1].qty === 6 && p.drafts[1].amount === 300);
});

test('8–9. filter, sort, phone, per-supplier sheets, remove column — workbook regenerated from the store', () => {
  const h = harness();
  h.say('Bought 10 kg rice from Kumar for 500 rupees on credit, 5 kg sugar from Selvam Traders for 250 rupees, and 2 litres oil from Kumar for 360 rupees');
  h.say('confirm');
  h.say("Prepare today's purchase report in Excel");
  assert.equal(h.sheet().length, 4);

  h.say('Show only unpaid purchases');
  let rows = h.sheet();
  assert.deepEqual(rows.filter(r => r.Product).map(r => r.Product), ['Rice'], 'only the unpaid purchase');
  assert.match(h.files.at(-1)!.name, /-v2\.xlsx$/);

  h.say('show all purchases again'); // remove filter
  h.say('Sort by highest amount');
  rows = h.sheet();
  assert.deepEqual(rows.filter(r => r.Product).map(r => r['Total (₹)']), [500, 360, 250]);

  h.say('Add supplier phone numbers');
  rows = h.sheet();
  assert.equal(rows[0]['Supplier phone'], '9000000004');

  h.say('Add a separate sheet for each supplier');
  assert.deepEqual(h.files.at(-1)!.wb.SheetNames, ['Summary', 'Purchases', 'Kumar', 'Selvam Traders']);
  assert.equal(h.sheet(h.files.length - 1, 'Kumar').filter(r => r.Product).length, 2);

  h.say('Remove the last column');
  assert.ok(!('Payment status' in h.sheet()[0]));

  const before = h.files.length;
  h.say('Generate the report again');
  assert.equal(h.files.length, before + 1, 'regenerated as a new file');

  // new purchase is included when added "to the same report"
  h.say('Bought 4 packets of tea from Kumar for 400 rupees');
  const r = h.say('confirm');
  assert.ok(r.some(x => /Excel report is ready/.test(x.say)), 'open report refreshed after saving');
  assert.equal(h.sheet().filter(x => x.Product === 'Tea').length, 1);
});

test('modification without a report asks instead of pretending', () => {
  const h = harness();
  const r = h.say('sort by highest amount');
  assert.doesNotMatch(r[0].say, /ready|done|sorted/i);
});

test('report with no matching records does not create an empty file', () => {
  const h = harness();
  const r = h.say("prepare today's purchase report in excel");
  assert.match(r[0].say, /No purchases found/);
  assert.equal(h.files.length, 0);
});

test('report kind clarification', () => {
  const h = harness();
  const r = h.say('make an excel for yesterday');
  assert.match(r[0].say, /Which report/);
  const r2 = h.say('sales');
  assert.match(r2[0].say, /No sales found for yesterday/);
});

test('10. cancelling a pending operation saves nothing', () => {
  const h = harness();
  h.say(PRIMARY);
  const r = h.say('cancel');
  assert.match(r[0].say, /Cancelled 3 unsaved items. Nothing was saved/);
  assert.equal(h.state.txns.length, 0);
  assert.equal(h.ctx.pending, null);
  assert.match(h.say('confirm')[0].say, /nothing waiting/);
  assert.equal(h.files.length, 0, 'queued report was cancelled too');
});

test('11. duplicate command prevention', () => {
  const h = harness();
  // same utterance delivered twice within seconds is ignored
  const o1 = handle('Sold 2 kg sugar at 45 per kg', h.ctx, h.env);
  const o2 = handle('Sold 2 kg sugar at 45 per kg', o1.ctx, h.env);
  assert.equal(o2.replies[0].ignored, true);
  // saving an identical batch again needs an explicit "save again"
  h.say('Sold 2 kg sugar at 45 per kg'); h.say('confirm');
  h.say('Sold 2 kg sugar at 45 per kg');
  const r = h.say('confirm');
  assert.match(r[0].say, /exactly like what you saved/);
  assert.equal(h.state.txns.length, 1);
  assert.match(h.say('yes')[0].say, /save again/);
  assert.equal(h.state.txns.length, 1);
  h.say('save again');
  assert.equal(h.state.txns.length, 2);
});

test('a new record is added to the open sheet — it never replaces unsaved work', () => {
  const h = harness();
  h.say('Bought 10 kg rice from Kumar for 500 rupees');
  const r = h.say('Sold 2 kg sugar at 45 per kg');
  assert.match(r[0].say, /Added 1 row\. 2 items/);
  const p = h.ctx.pending!;
  assert.ok(p.kind === 'review');
  assert.deepEqual(p.drafts.map(d => [d.type, d.amount]), [['purchase', 500], ['sale', 90]]);
  assert.equal(h.state.txns.length, 0, 'still nothing saved');
});

test('context: "that purchase" — edit and delete need confirmation', () => {
  const h = harness();
  h.say('Bought 10 kg rice from Kumar for 500 rupees'); h.say('confirm');
  const r = h.say('Change the quantity of that purchase to 8 kg');
  assert.equal(r[0].intent, 'EDIT_SAVED_RECORD');
  assert.match(r[0].say, /₹400/);
  assert.equal(h.state.txns[0].qty, 10, 'not changed before confirmation');
  h.say('confirm');
  assert.deepEqual([h.state.txns[0].qty, h.state.txns[0].amount], [8, 400]);
  h.say('Delete the previous purchase');
  assert.equal(h.state.txns.length, 1);
  h.say('confirm');
  assert.equal(h.state.txns.length, 0);
});

test('queries and search never create transactions', () => {
  const h = harness();
  h.say('Bought 10 kg rice from Kumar for 500 rupees on credit'); h.say('confirm');
  assert.match(h.say('How much do I owe Kumar?')[0].say, /You owe Kumar ₹500/);
  const s = h.say('show purchase records of Kumar');
  assert.equal(s[0].intent, 'SEARCH_RECORDS');
  assert.equal(h.state.txns.length, 1);
});

test('failed export is reported honestly and records stay saved', () => {
  const h = harness(true);
  h.say(PRIMARY);
  const r = h.say('confirm');
  assert.equal(h.state.txns.length, 3);
  assert.match(r[1].say, /could not create the Excel file: disk full/);
  assert.equal(h.ctx.report?.file, undefined);
});

test('navigation is refused while work is unsaved', () => {
  const h = harness();
  h.say('Bought 10 kg rice from Kumar for 500 rupees');
  assert.equal(h.say('open the stock screen')[0].navigate, undefined);
  h.say('cancel');
  assert.equal(h.say('open the stock screen')[0].navigate, 'stock');
});
