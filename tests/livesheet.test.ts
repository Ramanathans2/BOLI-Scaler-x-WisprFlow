import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { seed, derive, reduce, type State, type Action } from '../src/store';
import { emptyCtx, handle, liveIngest, previewRows, sheetCommand, type Ctx, type Env } from '../src/assistant';
import { reportFilename, workbookBytes } from '../src/reports';
import { draftIssues, type Draft } from '../src/parser';

// Logic tests for the live sheet: text arrives in pieces, as the speech engine finalises it.
// These do not prove a real microphone works.

const NOW = new Date(2026, 10, 27, 15, 0).getTime();
function harness() {
  let state: State = { ...seed(), txns: [] };
  let clock = NOW;
  const files: XLSX.WorkBook[] = [];
  const env: Env = {
    get: () => ({ s: state, derived: derive(state.products, state.txns) }),
    apply: (a: Action) => { try { state = reduce(state, a); return { ok: true }; } catch (e) { return { ok: false, error: (e as Error).message }; } },
    makeFile: (r, v) => { files.push(XLSX.read(workbookBytes(r), { type: 'array' })); return { ok: true, filename: reportFilename(r, v) }; },
    now: () => clock,
  };
  let ctx: Ctx = emptyCtx();
  const heard = (piece: string) => { clock += 1500; const o = liveIngest(piece, ctx, env); ctx = o.ctx; return o; };
  const say = (text: string) => { clock += 6000; const o = handle(text, ctx, env); ctx = o.ctx; return o.replies; };
  const rows = (): Draft[] => { const p = ctx.pending; return p && (p.kind === 'review' || p.kind === 'duplicate') ? p.drafts : []; };
  const row = (name: string) => rows().find(d => state.products.find(p => p.id === d.productId)?.name === name || d.productGuess === name.toLowerCase());
  const issues = () => draftIssues(rows(), state, derive(state.products, state.txns));
  return { env, heard, say, rows, row, issues, files, get ctx() { return ctx; }, get state() { return state; } };
}
const sid = (h: ReturnType<typeof harness>, name: string) => h.state.parties.find(p => p.name === name)!.id;

test('1. one purchase appears as soon as its words are final', () => {
  const h = harness();
  const o = h.heard('I bought 10 kilos of rice from Kumar for 500 rupees');
  assert.equal(o.consumed, true);
  assert.deepEqual(h.rows().map(d => [d.qty, d.rate, d.amount, d.partyId]), [[10, 50, 500, sid(h, 'Kumar')]]);
  assert.equal(h.state.txns.length, 0, 'a sheet row is a draft, not a saved transaction');
});

test('2–3. multiple purchases with different units build up row by row; earlier rows are kept', () => {
  const h = harness();
  h.heard('I bought 10 kilos of rice from Kumar for 500 rupees');
  const first = h.rows()[0];
  h.heard('5 kilos of sugar for 250 rupees');
  h.heard('and 2 litres of oil for 360 rupees');
  assert.deepEqual(h.rows().map(d => [h.state.products.find(p => p.id === d.productId)!.name, d.qty, h.state.products.find(p => p.id === d.productId)!.unit, d.amount]),
    [['Rice', 10, 'kg', 500], ['Sugar', 5, 'kg', 250], ['Oil', 2, 'litre', 360]]);
  assert.deepEqual(h.rows()[0], first, 'row 1 unchanged by later speech');
  assert.deepEqual(h.rows().map(d => d.key), ['r0', 'r1', 'r2'], 'stable row identities');
});

test('8–9. a sentence split by a pause stays ONE row (no duplicates), and fills in', () => {
  const h = harness();
  h.heard('I bought 10 kilos of rice');
  assert.equal(h.rows().length, 1);
  assert.equal(h.rows()[0].amount, undefined, 'price not said yet → missing');
  h.heard('from Kumar for 500 rupees');
  assert.equal(h.rows().length, 1, 'continuation updates the same row');
  assert.deepEqual([h.rows()[0].amount, h.rows()[0].partyId], [500, sid(h, 'Kumar')]);
});

test('4. missing supplier is flagged; "Actually, the supplier was Ravi" updates that row, no new row', () => {
  const h = harness();
  h.heard('I bought 5 kilos of sugar for 250 rupees');
  assert.ok(h.issues().some(i => i.field === 'party' && /Supplier not said/.test(i.msg)));
  const before = h.rows().length;
  const o = h.heard('Actually, the supplier was Ravi');
  assert.equal(h.rows().length, before);
  // Ravi is saved as a customer, so a new supplier named Ravi is proposed — never the customer record
  assert.deepEqual([h.rows()[0].partyId, h.rows()[0].partyName], [undefined, 'Ravi']);
  assert.match(o.replies[0].say, /saved as a customer/);
});

test('5. ambiguous price blocks the row until resolved', () => {
  const h = harness();
  h.heard('Bought 3 kg dal from Kumar at 90 rupees');
  assert.equal(h.rows()[0].ambiguousMoney, 90);
  assert.ok(h.issues().some(i => i.level === 'block' && i.field === 'rate'));
  h.heard('the rate is 90 per kg');
  assert.equal(h.rows()[0].amount, 270);
});

test('6. spoken corrections target the right row and field', () => {
  const h = harness();
  h.heard('I bought 10 kilos of rice from Kumar for 500 rupees, 5 kilos of sugar for 250 rupees, and 2 litres of oil for 360 rupees');
  h.heard('Change sugar to jaggery');
  assert.equal(h.row('jaggery')?.qty, 5, 'unknown product kept as a new product to add');
  assert.ok(h.issues().some(i => i.field === 'product') === false, 'new product unit taken from the replaced product');
  const ask = h.heard('Make the quantity 3 kilos');
  assert.match(ask.replies[0].say, /Which item/, 'ambiguous → asks, changes nothing');
  assert.equal(h.row('Rice')!.qty, 10);
  h.heard('Make the oil 3 litres');
  assert.deepEqual([h.row('Oil')!.qty, h.row('Oil')!.amount], [3, 540], 'rate kept, total recalculated');
  h.heard('The price is 300 rupees, not 250');
  assert.deepEqual([h.row('jaggery')!.amount, h.row('jaggery')!.rate], [300, 60]);
  h.heard('The supplier is Selvam Traders for the oil');
  assert.equal(h.row('Oil')!.partyId, sid(h, 'Selvam Traders'));
  assert.equal(h.row('Rice')!.partyId, sid(h, 'Kumar'), 'unrelated rows untouched');
});

test('7. removing a row, and corrections survive later speech', () => {
  const h = harness();
  h.heard('Bought 10 kg rice from Kumar for 500 rupees and 5 kg sugar for 250 rupees');
  h.heard('Remove the last entry');
  assert.equal(h.rows().length, 1);
  h.heard('and 2 litres of oil for 360 rupees');
  assert.deepEqual(h.rows().map(d => h.state.products.find(p => p.id === d.productId)!.name), ['Rice', 'Oil'], 'removed row stays removed after re-parse');
});

test('sheet columns, total and mistake check by voice', () => {
  const h = harness();
  h.heard('Bought 10 kg rice from Kumar for 500 rupees and 5 kg sugar for 250 rupees');
  h.heard('Add another column for payment status');
  const p = h.ctx.pending!;
  assert.ok(p.kind === 'review' && p.sheet!.cols.includes('status'));
  assert.match(h.heard('Read out the total').replies[0].say, /2 items, total ₹750/);
  assert.match(h.heard('Check for mistakes').replies[0].say, /No calculation mistakes.*2 items, total ₹750/);
  assert.deepEqual(sheetCommand('generate the excel file'), { cmd: 'excel' });
});

test('10. interrupted session: the sheet survives and continues in the next session', () => {
  const h = harness();
  h.heard('Bought 10 kg rice from Kumar for 500 rupees');
  // (microphone stops, user taps Resume — same conversation context)
  h.heard('5 kg sugar for 250 rupees');
  assert.equal(h.rows().length, 2);
});

test('11–12, 14. finish → read-back → confirm → saved once → workbook from saved rows', () => {
  const h = harness();
  h.heard('I bought 10 kilos of rice from Kumar for 500 rupees, 5 kilos of sugar for 250 rupees on credit');
  h.heard('and 2 litres of oil for 360 rupees');
  const fin = h.heard('Finish the sheet');
  assert.match(fin.replies[0].say, /^3 items, total ₹1,110\. Supplier not specified for Oil\. Supplier assumed from earlier for Sugar \(Kumar\).*Payment status not specified for 2 items\. Say "confirm" to save them and create the Excel file/);
  assert.equal(h.state.txns.length, 0);
  const done = h.say('confirm');
  assert.match(done[0].say, /3 purchase records have been saved/);
  assert.match(done[1].say, /Excel report is ready: 3 transactions, total ₹1,110/);
  assert.equal(h.state.txns.length, 3, 'saved exactly once');
  const wb = h.files[0];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets.Purchases);
  assert.deepEqual(rows.slice(0, 3).map(r => [r.Product, r.Quantity, r.Unit, r['Unit price (₹)'], r['Total (₹)'], r.Supplier, r['Payment status']]), [
    // oil was said separately with no supplier → not inherited; payment never said → "Not specified"
    ['Rice', 10, 'kg', 50, 500, 'Kumar', 'Not specified'], ['Sugar', 5, 'kg', 50, 250, 'Kumar', 'Unpaid'], ['Oil', 2, 'litre', 180, 360, 'Not specified', 'Not specified'],
  ]);
  assert.ok(rows[0].Date, 'date column filled');
  const sum = Object.fromEntries(XLSX.utils.sheet_to_json<{ Field: string; Value: unknown }>(wb.Sheets.Summary).map(x => [x.Field, x.Value]));
  assert.equal(sum['Total purchase value'], 1110);
  assert.equal(sum['Transaction count'], 3);
  assert.equal(sum['Total number of items'], '15 kg, 2 litre');
  assert.equal(sum['Unpaid purchase value'], 250);
  // the workbook contains only this sheet's rows even if other purchases exist today
  h.say('Bought 1 kg salt for 25 rupees'); h.say('confirm');
  assert.equal(XLSX.utils.sheet_to_json(h.files[0].Sheets.Purchases).length, 4, 'first workbook unchanged (3 rows + TOTAL)');
});

test('FINAL SCENARIO: the six spoken steps give the expected sheet and workbook', () => {
  const h = harness();
  h.heard('I bought 10 kilos of rice from Kumar for 500 rupees.');
  h.heard('Also bought 5 kilos of sugar for 250 rupees.');
  assert.equal(h.row('Sugar')!.partyId, undefined, 'supplier NOT silently carried into a separate utterance');
  h.heard('Actually, the supplier for sugar was Ravi.');
  h.heard('Add 2 litres of oil for 360 rupees.');
  const chk = h.heard('Check the sheet for mistakes and tell me the total.');
  assert.match(chk.replies[0].say, /total ₹1,110/);
  const fin = h.heard('Finish the sheet and generate the Excel file.');
  assert.match(fin.replies[0].say, /3 items, total ₹1,110\. Supplier not specified for Oil\. Payment status not specified for all items/);
  assert.equal(h.state.txns.length, 0, 'nothing saved before confirm');
  h.say('confirm');
  assert.equal(h.state.txns.length, 3);
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(h.files[0].Sheets.Purchases);
  assert.deepEqual(rows.slice(0, 3).map(r => [r.Product, r.Quantity, r.Unit, r['Total (₹)'], r.Supplier, r['Payment status']]), [
    ['Rice', 10, 'kg', 500, 'Kumar', 'Not specified'],
    ['Sugar', 5, 'kg', 250, 'Ravi', 'Not specified'],
    ['Oil', 2, 'litre', 360, 'Not specified', 'Not specified'],
  ]);
  const sum = Object.fromEntries(XLSX.utils.sheet_to_json<{ Field: string; Value: unknown }>(h.files[0].Sheets.Summary).map(x => [x.Field, x.Value]));
  assert.deepEqual([sum['Total purchase value'], sum['Total number of items'], sum['Transaction count']], [1110, '15 kg, 2 litre', 3]);
  // Ravi is a saved CUSTOMER — he must become a new supplier, never the customer record
  const ravis = h.state.parties.filter(p => p.name === 'Ravi');
  assert.deepEqual(ravis.map(p => p.kind).sort(), ['customer', 'supplier']);
});

test('generate-the-excel-file with a blocking problem asks first and saves nothing', () => {
  const h = harness();
  h.heard('Bought 3 kg dal from Kumar at 90 rupees');
  const r = h.heard('Generate the Excel file');
  assert.match(r.replies[0].say, /Before I can save/);
  assert.equal(h.state.txns.length, 0);
  assert.equal(h.files.length, 0);
});

test('13. cancelling the sheet discards it', () => {
  const h = harness();
  h.heard('Bought 10 kg rice from Kumar for 500 rupees');
  const r = h.heard('Cancel this sheet');
  assert.match(r.replies[0].say, /Sheet cancelled. 1 item discarded, nothing was saved/);
  assert.equal(h.ctx.pending, null);
  assert.equal(h.state.txns.length, 0);
});

test('questions while a sheet is open are answered, not added as rows', () => {
  const h = harness();
  h.heard('Bought 10 kg rice from Kumar for 500 rupees');
  const r = h.heard('How much rice is left?');
  assert.match(r.replies[0].say, /80 kg of Rice left/);
  assert.equal(h.rows().length, 1);
});

test('report requests with no sheet open are left for the user to send', () => {
  const h = harness();
  assert.equal(h.heard("prepare today's purchase report in Excel").consumed, false);
});

test('preview shows tentative rows from interim words without changing the sheet', () => {
  const h = harness();
  h.heard('Bought 10 kg rice from Kumar for 500 rupees');
  const pv = previewRows(h.ctx, '5 kilos of sugar for 2', h.env);
  assert.equal(pv.rows.length, 2);
  assert.ok(pv.tentative.has('r1') && !pv.tentative.has('r0'));
  assert.equal(h.rows().length, 1, 'confirmed sheet unchanged');
});
