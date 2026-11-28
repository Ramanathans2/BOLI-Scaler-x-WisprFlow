import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed, derive, reduce, summarize, partyBalance, loadState, migrateV1, STORAGE_KEY, type State, type Txn } from '../src/store';
import { parseUtterance, applyCorrection, draftIssues, draftsToTxns, type Draft } from '../src/parser';

const NOW = new Date(2026, 10, 27, 15, 0).getTime();

/** Empty shop with the seed catalog and parties, no history — so numbers are easy to check. */
function shop(): State {
  const s = seed();
  return { ...s, txns: [] };
}
const drafts = (s: State, text: string): Draft[] => {
  const r = parseUtterance(text, s, derive(s.products, s.txns), NOW);
  assert.equal(r.kind, 'drafts', `expected drafts for "${text}", got ${r.kind}: ${'text' in r ? r.text : ''}`);
  return (r as { drafts: Draft[] }).drafts;
};
const pid = (s: State, name: string) => s.products.find(p => p.name === name)!.id;
const party = (s: State, name: string) => s.parties.find(p => p.name === name)!;
const save = (s: State, ds: Draft[]) => {
  const out = draftsToTxns(ds, s, derive(s.products, s.txns));
  assert.ok(out, `blocked: ${JSON.stringify(draftIssues(ds, s, derive(s.products, s.txns)).filter(i => i.level === 'block'))}`);
  return reduce(s, { t: 'addBatch', txns: out!.txns, newParties: out!.newParties, newProducts: out!.newProducts });
};

test('1. single purchase with per-unit rate', () => {
  const s = shop();
  const [d] = drafts(s, 'I bought 20 kg rice at 45 rupees per kg');
  assert.deepEqual([d.type, d.productId, d.qty, d.rate, d.amount], ['purchase', pid(s, 'Rice'), 20, 45, 900]);
});

test('2. single sale with per-unit rate', () => {
  const s = shop();
  const [d] = drafts(s, 'I sold 5 kg rice at 55 rupees per kg');
  assert.deepEqual([d.type, d.qty, d.rate, d.amount], ['sale', 5, 55, 275]);
});

test('3. single expense', () => {
  const s = shop();
  const [d] = drafts(s, 'Paid 200 rupees for transport');
  assert.deepEqual([d.type, d.amount, d.category], ['expense', 200, 'Transport']);
});

test('4. purchase and sale in one sentence', () => {
  const s = shop();
  const ds = drafts(s, 'Bought 10 kg sugar at 38 per kg and sold 4 kg sugar at 45 per kg');
  assert.deepEqual(ds.map(d => [d.type, d.qty, d.rate, d.amount]), [['purchase', 10, 38, 380], ['sale', 4, 45, 180]]);
});

test('5. purchase, sale and expense in one sentence — the reference example', () => {
  const s = shop();
  const ds = drafts(s, 'I bought 4 kilos of rice from Kumar at 30 rupees per kilo, sold 3 kilos to Ravi at 40 rupees per kilo, and paid 200 rupees for transport.');
  assert.equal(ds.length, 3);
  const [p, sl, e] = ds;
  assert.deepEqual([p.type, p.productId, p.qty, p.rate, p.amount, p.partyId], ['purchase', pid(s, 'Rice'), 4, 30, 120, party(s, 'Kumar').id]);
  assert.deepEqual([sl.type, sl.productId, sl.qty, sl.rate, sl.amount, sl.partyId], ['sale', pid(s, 'Rice'), 3, 40, 120, party(s, 'Ravi').id]);
  assert.deepEqual([e.type, e.amount, e.category], ['expense', 200, 'Transport']);

  // Use a product with zero opening stock so COGS is exactly the purchase rate
  const zero: State = { ...s, products: s.products.map(x => (x.name === 'Rice' ? { ...x, openingStock: 0, openingCost: 0 } : x)) };
  const after = save(zero, ds);
  const der = derive(after.products, after.txns);
  assert.equal(der.stock.get(pid(s, 'Rice'))!.stock, 1, 'stock movement +4 −3 = +1');
  const sum = summarize(after.txns, der, 0, Infinity);
  assert.deepEqual([sum.sales, sum.cogs, sum.gross, sum.expenses, sum.purchases, sum.net], [120, 90, 30, 200, 120, -170]);
});

test('5b. reference example WITHOUT punctuation (as speech recognition delivers it)', () => {
  const s = shop();
  const ds = drafts(s, 'I bought 4 kilos of rice from Kumar at 30 rupees per kilo sold 3 kilos to Ravi at 40 rupees per kilo and paid 200 rupees for transport');
  assert.deepEqual(ds.map(d => [d.type, d.qty, d.rate, d.amount]), [['purchase', 4, 30, 120], ['sale', 3, 40, 120], ['expense', undefined, undefined, 200]]);
  const ds2 = drafts(s, 'Ramesh paid 150 Lakshmi paid 200 sold 2 kg sugar at 45 per kg');
  assert.deepEqual(ds2.map(d => [d.type, d.partyId, d.amount]), [['payment_in', party(s, 'Ramesh').id, 150], ['payment_in', party(s, 'Lakshmi').id, 200], ['sale', undefined, 90]]);
});

test('6. multiple products and repeated products in one utterance', () => {
  const s = shop();
  const ds = drafts(s, 'Sold 2 kg sugar and 1 kg dal to Lakshmi on udhaar, then sold 3 kg sugar to Ramesh');
  assert.deepEqual(ds.map(d => [d.type, s.products.find(p => p.id === d.productId)?.name, d.qty, d.partyId, d.paid]), [
    ['sale', 'Sugar', 2, party(s, 'Lakshmi').id, false],
    ['sale', 'Dal', 1, party(s, 'Lakshmi').id, false],
    ['sale', 'Sugar', 3, party(s, 'Ramesh').id, true],
  ]);
  assert.equal(ds[0].amount, 90, 'list price used when no price said');
  assert.ok(draftIssues(ds, s, derive(s.products, s.txns)).some(i => i.field === 'rate' && i.level === 'warn'), 'list price is flagged');
});

test('6b. two products without a separator', () => {
  const s = shop();
  const ds = drafts(s, 'sold 2 kg rice 1 kg dal');
  assert.deepEqual(ds.map(d => d.qty), [2, 1]);
});

test('7. correction of quantity', () => {
  const s = shop();
  const ds = drafts(s, 'Sold 2 kg sugar at 45 rupees per kg');
  const r = applyCorrection('Actually, make it 3 kilos', ds, s);
  assert.ok(r.ok);
  assert.deepEqual([r.drafts[0].qty, r.drafts[0].amount], [3, 135]);
  assert.equal(ds[0].qty, 2, 'original drafts not mutated');
});

test('8. correction of price', () => {
  const s = shop();
  const ds = drafts(s, 'Sold 2 kg sugar');
  const r = applyCorrection('No, the price is 50 rupees', ds, s);
  assert.ok(r.ok);
  assert.deepEqual([r.drafts[0].rate, r.drafts[0].amount, r.drafts[0].rateFromCatalog], [50, 100, false]);
});

test('8b. other corrections: customer, swap product, cancel last', () => {
  const s = shop();
  const ds = drafts(s, 'Sold 2 kg salt to Ramesh at 25 per kg and bought 5 kg dal from Kumar at 90 per kg');
  const c1 = applyCorrection('Change the customer to Ravi', ds, s);
  assert.ok(c1.ok); assert.equal(c1.drafts[0].partyId, party(s, 'Ravi').id);
  const c2 = applyCorrection('I said sugar, not salt', ds, s);
  assert.ok(c2.ok); assert.equal(c2.drafts[0].productId, pid(s, 'Sugar'));
  const c3 = applyCorrection('Cancel the last item', ds, s);
  assert.ok(c3.ok); assert.equal(c3.drafts.length, 1);
  const c4 = applyCorrection('Actually make it 4', ds, s);
  assert.equal(c4.ok, false, 'ambiguous target with two items asks the user');
});

test('9. unknown product is flagged, not invented', () => {
  const s = shop();
  const [d] = drafts(s, 'Sold 2 kg basmati at 90 rupees per kg');
  assert.equal(d.productId, undefined);
  assert.equal(d.productGuess, 'basmati');
  const issues = draftIssues([d], s, derive(s.products, s.txns));
  assert.ok(issues.some(i => i.field === 'product' && i.level === 'block'));
  assert.equal(draftsToTxns([d], s, derive(s.products, s.txns)), null);
  // user chooses "add as new product"
  const added = save(s, [{ ...d, newProductUnit: 'kg' }]);
  assert.ok(added.products.some(p => p.name === 'Basmati' && p.unit === 'kg'));
});

test('10. ambiguous money: "at 30 rupees" with quantity > 1 asks per-unit vs total', () => {
  const s = shop();
  const [d] = drafts(s, 'Sold 3 kg sugar at 30 rupees');
  assert.equal(d.ambiguousMoney, 30);
  assert.equal(d.amount, undefined);
  assert.ok(draftIssues([d], s, derive(s.products, s.txns)).some(i => i.field === 'rate' && i.level === 'block'));
  const [one] = drafts(s, 'Sold 1 kg sugar for 45 rupees');
  assert.deepEqual([one.amount, one.ambiguousMoney], [45, undefined]);
  const [tot] = drafts(s, 'Sold 3 kg sugar for 120 rupees total');
  assert.deepEqual([tot.amount, tot.rate], [120, 40]);
});

test('11. customer payment is a receivable payment, not a sale or expense', () => {
  const s = shop();
  const [d] = drafts(s, 'Ramesh paid 150');
  assert.deepEqual([d.type, d.partyId, d.amount], ['payment_in', party(s, 'Ramesh').id, 150]);
  const [d2] = drafts(s, 'Received 300 from Lakshmi by UPI');
  assert.deepEqual([d2.type, d2.partyId, d2.method], ['payment_in', party(s, 'Lakshmi').id, 'upi']);
  const after = save(s, [d]);
  const sum = summarize(after.txns, derive(after.products, after.txns), 0, Infinity);
  assert.deepEqual([sum.sales, sum.expenses, sum.paymentsIn], [0, 0, 150]);
});

test('12. supplier payment', () => {
  const s = shop();
  const [d] = drafts(s, 'Paid Kumar 500');
  assert.deepEqual([d.type, d.partyId, d.amount], ['payment_out', party(s, 'Kumar').id, 500]);
  const credit = save(s, drafts(s, 'Bought 10 kg dal from Kumar at 90 per kg on credit'));
  assert.equal(partyBalance(credit.txns, party(s, 'Kumar')), 900);
  const paid = save(credit, drafts(credit, 'Paid Kumar 500'));
  assert.equal(partyBalance(paid.txns, party(s, 'Kumar')), 400);
});

test('13. deleting a purchase recalculates stock exactly (no clamping)', () => {
  let s = shop();
  const rice = pid(s, 'Rice');
  const start = derive(s.products, s.txns).stock.get(rice)!.stock; // 80
  s = save(s, drafts(s, 'Bought 20 kg rice at 45 per kg'));
  s = save(s, drafts(s, 'Sold 90 kg rice at 60 per kg').map(d => ({ ...d, oversellOk: true })));
  assert.equal(derive(s.products, s.txns).stock.get(rice)!.stock, start + 20 - 90);
  const purchase = s.txns.find(t => t.type === 'purchase')!;
  s = reduce(s, { t: 'delTxn', id: purchase.id });
  assert.equal(derive(s.products, s.txns).stock.get(rice)!.stock, start - 90, 'goes negative (oversold), not clamped to 0');
  s = save(s, drafts(s, 'Bought 20 kg rice at 45 per kg'));
  assert.equal(derive(s.products, s.txns).stock.get(rice)!.stock, start + 20 - 90, 're-adding restores the exact figure');
});

test('13b. sale larger than stock needs explicit confirmation', () => {
  const s = shop();
  const ds = drafts(s, 'Sold 500 kg rice at 60 per kg');
  assert.ok(draftIssues(ds, s, derive(s.products, s.txns)).some(i => i.field === 'oversell' && i.level === 'block'));
  assert.ok(!draftIssues([{ ...ds[0], oversellOk: true }], s, derive(s.products, s.txns)).some(i => i.level === 'block'));
});

test('14. editing a transaction re-derives stock and COGS', () => {
  let s = shop();
  s = save(s, drafts(s, 'Sold 2 kg sugar at 45 per kg'));
  const sale = s.txns[0];
  const sugar = pid(s, 'Sugar');
  s = reduce(s, { t: 'updateTxn', txn: { ...sale, qty: 5, amount: 225 } });
  const der = derive(s.products, s.txns);
  assert.equal(der.stock.get(sugar)!.stock, 50 - 5);
  assert.equal(der.cogs.get(sale.id), 5 * 36);
});

test('15. persistence round-trip, corrupt data and v1 migration', () => {
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k), key: () => null, length: 0, clear: () => mem.clear() } as Storage;
  const s = save(shop(), drafts(shop(), 'Sold 2 kg sugar at 45 per kg'));
  storage.setItem(STORAGE_KEY, JSON.stringify(s));
  assert.deepEqual(loadState(storage).state, JSON.parse(JSON.stringify(s)));

  storage.setItem(STORAGE_KEY, '{not json');
  const bad = loadState(storage);
  assert.match(bad.notice!, /could not be read/);
  assert.ok([...mem.keys()].some(k => k.startsWith(`${STORAGE_KEY}-corrupt-`)), 'unreadable data is kept, not overwritten');

  const v1 = { products: [{ id: 'p1', name: 'Sugar', unit: 'kg', price: 45, cost: 36, stock: 38, low: 10, aliases: [] }], customers: [{ id: 'c1', name: 'Ramesh', phone: '' }],
    txns: [{ id: 't1', type: 'sale', amount: 90, note: '', productId: 'p1', qty: 2, at: NOW, via: 'manual' }, { id: 't2', type: 'credit', amount: 100, note: '', customerId: 'c1', at: NOW, via: 'voice' }], settings: { shopName: 'X', lang: 'en-IN', speak: true } };
  const m = migrateV1(v1);
  assert.equal(derive(m.products, m.txns).stock.get('p1')!.stock, 38, 'migrated stock replays to the same figure');
  assert.equal(partyBalance(m.txns, m.parties[0]), 100, 'v1 udhaar becomes a customer receivable');
});

test('20. a failing item rejects the whole batch (atomic save)', () => {
  const s = shop();
  const good: Txn = { id: 'a', type: 'expense', amount: 50, category: 'Other', note: '', at: NOW, via: 'manual' };
  const bad: Txn = { id: 'b', type: 'payment_in', amount: 100, note: '', at: NOW, via: 'manual' }; // no customer
  assert.throws(() => reduce(s, { t: 'addBatch', txns: [good, bad] }), /Item 2/);
  assert.equal(s.txns.length, 0);
});

test('queries never create transactions', () => {
  const s = save(shop(), drafts(shop(), 'Sold 2 kg sugar at 45 per kg and Ramesh paid 100'));
  const der = derive(s.products, s.txns);
  const ask = (q: string) => { const r = parseUtterance(q, s, der, NOW); assert.equal(r.kind, 'answer', q); return (r as { text: string }).text; };
  assert.match(ask('How much did I sell today?'), /₹90/);
  assert.match(ask('How much rice is left?'), /80 kg of Rice/);
  assert.match(ask('Who owes me money?'), /No customer owes|owe you/);
  assert.match(ask('How much did I purchase this week?'), /₹0/);
  assert.match(ask('Show my expenses today'), /No expenses/);
  assert.match(ask('How much does Lakshmi owe?'), /no pending dues/);
});

test('Hinglish and Tamil-English phrases', () => {
  const s = shop();
  const [a] = drafts(s, 'do kilo cheeni becha 45 rupaye kilo');
  assert.deepEqual([a.type, a.productId, a.qty, a.rate, a.amount], ['sale', pid(s, 'Sugar'), 2, 45, 90]);
  const [b] = drafts(s, 'Ramesh ne 150 diya');
  assert.deepEqual([b.type, b.amount], ['payment_in', 150]);
  const [c] = drafts(s, 'moonu kilo arisi vithen 60 rupai kilo ku');
  assert.deepEqual([c.type, c.productId, c.qty, c.rate, c.amount], ['sale', pid(s, 'Rice'), 3, 60, 180]);
  const [d] = drafts(s, 'Ravi ko 200 udhaar');
  assert.deepEqual([d.type, d.paid, d.amount, d.partyId], ['sale', false, 200, party(s, 'Ravi').id]);
});

test('shop vocabulary maps local names before parsing', () => {
  const s = shop(); // seed vocab: "ponni" → Rice, "kumar anna" → supplier Kumar
  const [d] = drafts(s, 'Bought 10 kg ponni from Kumar anna at 46 per kg');
  assert.deepEqual([d.productId, d.partyId, d.amount], [pid(s, 'Rice'), party(s, 'Kumar').id, 460]);
});
