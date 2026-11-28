/* ============================================================
 * Reports: a ReportSpec describes WHAT to report; buildReport reads the real
 * transaction store; toWorkbook writes an actual .xlsx. Voice follow-ups
 * ("only unpaid", "sort by highest amount") are applied as edits to the spec,
 * then the workbook is regenerated from stored data.
 * ============================================================ */
import * as XLSX from 'xlsx';
import { inr, partyBalance, round2, startOfDay, type Derived, type State, type Txn } from './store';

export type ReportKind = 'purchases' | 'sales' | 'expenses' | 'all' | 'khata' | 'stock';
export type ColumnKey = 'date' | 'type' | 'product' | 'qty' | 'unit' | 'rate' | 'amount' | 'party' | 'phone' | 'status' | 'method' | 'category' | 'note' | 'cogs' | 'balance' | 'stock' | 'avgCost' | 'value';

export interface ReportSpec {
  kind: ReportKind;
  period: { from: number; to: number; label: string };
  filters: { unpaidOnly?: boolean; paidOnly?: boolean; partyId?: string; productId?: string; category?: string; batchId?: string };
  sort: { by: 'date' | 'amount' | 'product' | 'party'; dir: 'asc' | 'desc' };
  options: { phone: boolean; perPartySheets: boolean; includeTotal: boolean };
  hidden: ColumnKey[];
}

export interface Column { key: ColumnKey; label: string; money?: boolean }
export type Row = Partial<Record<ColumnKey, string | number>> & { _party?: string };

export interface Report {
  spec: ReportSpec;
  title: string;
  columns: Column[];
  rows: Row[];
  summary: { label: string; value: string | number }[];
  total: number;
  count: number;
}

const DAY = 86400000;
const KIND_LABEL: Record<ReportKind, string> = { purchases: 'Purchase', sales: 'Sales', expenses: 'Expense', all: 'Business', khata: 'Khata', stock: 'Stock' };

export function periodFor(t: string, now: number): ReportSpec['period'] {
  const today = startOfDay(now);
  if (/\b(yesterday|nethu|kal)\b/.test(t)) return { from: today - DAY, to: today, label: 'Yesterday' };
  if (/\b(this week|last 7 days|week|hafta|vaaram)\b/.test(t)) return { from: today - 6 * DAY, to: today + DAY, label: 'Last 7 days' };
  if (/\b(this month|month|mahina|maasam)\b/.test(t)) { const d = new Date(now); return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), to: today + DAY, label: 'This month' }; }
  if (/\b(all time|everything|all records|full)\b/.test(t)) return { from: 0, to: today + DAY, label: 'All time' };
  return { from: today, to: today + DAY, label: 'Today' };
}

export function kindFor(t: string): ReportKind | undefined {
  if (/\b(purchase|purchases|bought|buying|kharid|stock in)\b/.test(t)) return 'purchases';
  if (/\b(sale|sales|sold|selling|bikri)\b/.test(t)) return 'sales';
  if (/\b(expense|expenses|spending|kharcha|selavu)\b/.test(t)) return 'expenses';
  if (/\b(khata|udhaar|dues|owe|receivable|payable|balances?)\b/.test(t)) return 'khata';
  if (/\b(stock|inventory|maal)\b/.test(t)) return 'stock';
  if (/\b(business|all transactions|all records|everything|summary|profit)\b/.test(t)) return 'all';
  return undefined;
}

export function defaultSpec(kind: ReportKind, period: ReportSpec['period']): ReportSpec {
  return { kind, period, filters: {}, sort: { by: kind === 'khata' || kind === 'stock' ? 'amount' : 'date', dir: kind === 'khata' || kind === 'stock' ? 'desc' : 'asc' }, options: { phone: false, perPartySheets: false, includeTotal: true }, hidden: [] };
}

function baseColumns(spec: ReportSpec): Column[] {
  switch (spec.kind) {
    case 'purchases': return [
      { key: 'date', label: 'Date' }, { key: 'product', label: 'Product' }, { key: 'qty', label: 'Quantity' }, { key: 'unit', label: 'Unit' },
      { key: 'rate', label: 'Unit price (₹)', money: true }, { key: 'amount', label: 'Total (₹)', money: true }, { key: 'party', label: 'Supplier' },
      ...(spec.options.phone ? [{ key: 'phone' as const, label: 'Supplier phone' }] : []), { key: 'status', label: 'Payment status' }];
    case 'sales': return [
      { key: 'date', label: 'Date' }, { key: 'product', label: 'Product' }, { key: 'qty', label: 'Quantity' }, { key: 'unit', label: 'Unit' },
      { key: 'rate', label: 'Unit price (₹)', money: true }, { key: 'amount', label: 'Total (₹)', money: true }, { key: 'cogs', label: 'Cost of goods (₹)', money: true },
      { key: 'party', label: 'Customer' }, ...(spec.options.phone ? [{ key: 'phone' as const, label: 'Customer phone' }] : []), { key: 'status', label: 'Payment status' }];
    case 'expenses': return [{ key: 'date', label: 'Date' }, { key: 'category', label: 'Category' }, { key: 'note', label: 'Description' }, { key: 'amount', label: 'Amount (₹)', money: true }];
    case 'all': return [
      { key: 'date', label: 'Date' }, { key: 'type', label: 'Type' }, { key: 'product', label: 'Product' }, { key: 'qty', label: 'Quantity' }, { key: 'unit', label: 'Unit' },
      { key: 'rate', label: 'Unit price (₹)', money: true }, { key: 'amount', label: 'Amount (₹)', money: true }, { key: 'party', label: 'Customer / supplier' },
      ...(spec.options.phone ? [{ key: 'phone' as const, label: 'Phone' }] : []), { key: 'status', label: 'Payment status' }];
    case 'khata': return [{ key: 'party', label: 'Name' }, { key: 'type', label: 'Type' }, ...(spec.options.phone ? [{ key: 'phone' as const, label: 'Phone' }] : []), { key: 'balance', label: 'Balance (₹)', money: true }, { key: 'note', label: 'Meaning' }];
    case 'stock': return [{ key: 'product', label: 'Product' }, { key: 'unit', label: 'Unit' }, { key: 'stock', label: 'Current stock' }, { key: 'avgCost', label: 'Avg cost (₹)', money: true }, { key: 'value', label: 'Value at cost (₹)', money: true }];
  }
}

export function columnsOf(spec: ReportSpec) { return baseColumns(spec).filter(c => !spec.hidden.includes(c.key)); }

const TYPES_FOR: Partial<Record<ReportKind, Txn['type'][]>> = {
  purchases: ['purchase'], sales: ['sale'], expenses: ['expense'], all: ['sale', 'purchase', 'expense', 'payment_in', 'payment_out', 'adjustment'],
};
const TYPE_NAME: Record<Txn['type'], string> = { sale: 'Sale', purchase: 'Purchase', expense: 'Expense', payment_in: 'Payment received', payment_out: 'Paid supplier', adjustment: 'Stock adjustment' };

export function buildReport(spec: ReportSpec, s: State, d: Derived): Report {
  const columns = columnsOf(spec);
  let rows: Row[] = [];
  let total = 0;

  if (spec.kind === 'khata') {
    rows = s.parties.map(p => ({ p, b: partyBalance(s.txns, p) }))
      .filter(x => (!spec.filters.unpaidOnly || x.b > 0) && (!spec.filters.partyId || x.p.id === spec.filters.partyId))
      .map(x => ({ party: x.p.name, type: x.p.kind === 'customer' ? 'Customer' : 'Supplier', phone: x.p.phone || '—', balance: x.b, note: x.b > 0 ? (x.p.kind === 'customer' ? 'They owe you' : 'You owe them') : x.b < 0 ? 'Advance' : 'Settled', amount: x.b, _party: x.p.name }));
    total = rows.reduce((a, r) => a + Math.max(0, Number(r.balance)), 0);
  } else if (spec.kind === 'stock') {
    rows = s.products.filter(p => !spec.filters.productId || p.id === spec.filters.productId).map(p => {
      const i = d.stock.get(p.id)!;
      return { product: p.name, unit: p.unit, stock: i.stock, avgCost: i.avgCost, value: round2(Math.max(0, i.stock) * i.avgCost), amount: round2(Math.max(0, i.stock) * i.avgCost) };
    });
    total = rows.reduce((a, r) => a + Number(r.value), 0);
  } else {
    const types = TYPES_FOR[spec.kind]!;
    const txns = s.txns.filter(t => types.includes(t.type) && t.at >= spec.period.from && t.at < spec.period.to)
      .filter(t => !spec.filters.unpaidOnly || ((t.type === 'sale' || t.type === 'purchase') && t.paid === false))
      .filter(t => !spec.filters.paidOnly || t.paid !== false)
      .filter(t => !spec.filters.partyId || t.partyId === spec.filters.partyId)
      .filter(t => !spec.filters.productId || t.productId === spec.filters.productId)
      .filter(t => !spec.filters.category || t.category === spec.filters.category)
      .filter(t => !spec.filters.batchId || t.batchId === spec.filters.batchId);
    rows = txns.map(t => {
      const p = s.products.find(x => x.id === t.productId);
      const party = s.parties.find(x => x.id === t.partyId);
      const rate = t.rate ?? (t.qty ? round2(t.amount / t.qty) : undefined);
      return {
        date: new Date(t.at).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }),
        type: TYPE_NAME[t.type], product: p?.name ?? (t.type === 'expense' ? '' : '—'), qty: t.qty ?? '', unit: p?.unit ?? '', rate: rate ?? '',
        amount: t.amount, cogs: d.cogs.get(t.id) ?? '',
        party: party?.name ?? (t.type === 'purchase' || t.type === 'sale' ? 'Not specified' : '—'), phone: party?.phone || '—',
        status: t.type === 'sale' || t.type === 'purchase' ? (t.paid === false ? (t.type === 'sale' ? 'Udhaar (unpaid)' : 'Unpaid') : t.paymentStated === false ? 'Not specified' : 'Paid') : '',
        method: t.method ?? '', category: t.category ?? '', note: t.note || t.category || '', _party: party?.name ?? 'No supplier/customer', _at: t.at,
      } as Row & { _at: number };
    });
    total = round2(txns.reduce((a, t) => a + t.amount, 0));
  }

  const dir = spec.sort.dir === 'asc' ? 1 : -1;
  const key = spec.sort.by;
  rows.sort((a, b) => {
    if (key === 'amount') return (Number(a.amount ?? a.balance ?? a.value ?? 0) - Number(b.amount ?? b.balance ?? b.value ?? 0)) * dir;
    if (key === 'date') return (((a as { _at?: number })._at ?? 0) - ((b as { _at?: number })._at ?? 0)) * dir;
    const k = key === 'product' ? 'product' : 'party';
    return String(a[k] ?? '').localeCompare(String(b[k] ?? '')) * dir;
  });

  const label = KIND_LABEL[spec.kind];
  const filt = [spec.filters.unpaidOnly && 'unpaid only', spec.filters.paidOnly && 'paid only', spec.filters.partyId && s.parties.find(p => p.id === spec.filters.partyId)?.name, spec.filters.productId && s.products.find(p => p.id === spec.filters.productId)?.name, spec.filters.category].filter(Boolean).join(', ');
  const title = `${label} report — ${spec.kind === 'khata' || spec.kind === 'stock' ? 'current' : spec.period.label}${filt ? ` (${filt})` : ''}`;
  const totalLabel = spec.kind === 'purchases' ? 'Total purchase value' : spec.kind === 'sales' ? 'Total sales value' : spec.kind === 'expenses' ? 'Total expenses' : spec.kind === 'khata' ? 'Total outstanding' : spec.kind === 'stock' ? 'Total stock value' : 'Total amount';
  // quantity per unit, e.g. "16 kg, 2 litre" — units are never added together
  const qtyByUnit = new Map<string, number>();
  rows.forEach(r => { if (r.unit && typeof r.qty === 'number') qtyByUnit.set(String(r.unit), round2((qtyByUnit.get(String(r.unit)) ?? 0) + r.qty)); });
  const times = rows.map(r => (r as { _at?: number })._at).filter((x): x is number => typeof x === 'number');
  const periodText = spec.filters.batchId && times.length
    ? `${new Date(Math.min(...times)).toLocaleDateString('en-IN')} (one voice sheet)`
    : `${new Date(spec.period.from || Date.now()).toLocaleDateString('en-IN')} – ${new Date(Math.min(spec.period.to, Date.now() + DAY) - 1).toLocaleDateString('en-IN')}`;
  const summary: Report['summary'] = [
    { label: 'Report', value: title }, { label: 'Shop', value: s.settings.shopName },
    ...(spec.kind === 'khata' || spec.kind === 'stock' ? [] : [{ label: 'Period', value: periodText }]),
    { label: spec.kind === 'khata' ? 'People' : spec.kind === 'stock' ? 'Products' : 'Transaction count', value: rows.length },
    ...(spec.options.includeTotal ? [{ label: totalLabel, value: total }] : []),
    ...(qtyByUnit.size && spec.kind !== 'stock' ? [{ label: 'Total number of items', value: [...qtyByUnit].map(([u, q]) => `${q} ${u}`).join(', ') }, { label: 'Distinct products', value: new Set(rows.map(r => r.product).filter(x => x && x !== '—')).size }] : []),
    ...(spec.kind === 'purchases' ? [{ label: 'Unpaid purchase value', value: round2(rows.filter(r => r.status === 'Unpaid').reduce((a, r) => a + Number(r.amount), 0)) }] : []),
    { label: 'Generated', value: new Date().toLocaleString('en-IN') },
  ];
  return { spec, title, columns, rows, summary, total, count: rows.length };
}

/* ---------------- workbook ---------------- */
function sheetFor(report: Report, rows: Row[]) {
  const header = report.columns.map(c => c.label);
  const body = rows.map(r => report.columns.map(c => r[c.key] ?? ''));
  const aoa: (string | number)[][] = [header, ...body];
  const amountCol = report.columns.findIndex(c => c.key === 'amount' || c.key === 'balance' || c.key === 'value');
  if (report.spec.options.includeTotal && amountCol >= 0) {
    const line: (string | number)[] = report.columns.map(() => '');
    line[0] = 'TOTAL';
    line[amountCol] = round2(rows.reduce((a, r) => a + Number(r[report.columns[amountCol].key] || 0), 0));
    aoa.push(line);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = report.columns.map(c => ({ wch: Math.max(c.label.length + 2, c.key === 'date' ? 22 : c.key === 'product' || c.key === 'party' ? 16 : 10) }));
  return ws;
}

const safeSheet = (n: string) => n.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet';

export function toWorkbook(report: Report): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Field', 'Value'], ...report.summary.map(x => [x.label, x.value])]), 'Summary');
  XLSX.utils.book_append_sheet(wb, sheetFor(report, report.rows), safeSheet(KIND_LABEL[report.spec.kind] + (report.spec.kind === 'stock' || report.spec.kind === 'khata' ? '' : 's')));
  if (report.spec.options.perPartySheets) {
    const groups = new Map<string, Row[]>();
    report.rows.forEach(r => groups.set(r._party ?? 'Other', [...(groups.get(r._party ?? 'Other') ?? []), r]));
    const used = new Set<string>(['Summary']);
    for (const [name, rows] of groups) {
      let n = safeSheet(name); let k = 2;
      while (used.has(n)) n = safeSheet(`${name} ${k++}`);
      used.add(n);
      XLSX.utils.book_append_sheet(wb, sheetFor(report, rows), n);
    }
  }
  return wb;
}

export function reportFilename(report: Report, version: number) {
  const k = report.spec.kind;
  return `BOLI-${k}-${report.spec.period.label.toLowerCase().replace(/\s+/g, '-')}-${new Date().toISOString().slice(0, 10)}${version > 1 ? `-v${version}` : ''}.xlsx`;
}

/** Produce the .xlsx bytes. Throws on failure so callers can report it honestly. */
export function workbookBytes(report: Report): Uint8Array {
  const out = XLSX.write(toWorkbook(report), { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new Uint8Array(out);
}

/* ---------------- voice modifications ---------------- */
export type ModResult = { ok: true; spec: ReportSpec; changes: string[]; regenerate: boolean } | { ok: false; question: string };

export function modifySpec(text: string, spec: ReportSpec, s: State, now: number): ModResult {
  const t = text.toLowerCase();
  const next: ReportSpec = JSON.parse(JSON.stringify(spec));
  const changes: string[] = [];
  const cols = columnsOf(spec);
  const neg = /\b(remove|hide|without|drop|don'?t|do not|no)\b/.test(t);

  if (/\b(phone|mobile|contact|number)s?\b/.test(t)) {
    if (spec.kind === 'expenses' || spec.kind === 'stock') return { ok: false, question: 'This report has no customers or suppliers, so there are no phone numbers to add.' };
    next.options.phone = !neg; next.hidden = next.hidden.filter(h => h !== 'phone');
    changes.push(neg ? 'removed phone numbers' : 'added phone numbers');
  }
  if (/\b(unpaid|not paid|pending|credit|udhaar|due)\b/.test(t) && !neg) { next.filters.unpaidOnly = true; next.filters.paidOnly = false; changes.push('showing only unpaid'); }
  if (/\b(paid only|only paid|cash only)\b/.test(t)) { next.filters.paidOnly = true; next.filters.unpaidOnly = false; changes.push('showing only paid'); }
  if (/\b(all|every|remove (the )?filter|clear (the )?filter|show everything)\b/.test(t) && /\b(filter|all purchases|all sales|everything|all records)\b/.test(t)) { next.filters = {}; changes.push('removed filters'); }
  if (/\b(sort|order|arrange|highest|largest|biggest|lowest|smallest|latest|newest|oldest)\b/.test(t)) {
    if (/\b(highest|largest|biggest|most|descending|top)\b/.test(t)) next.sort = { by: 'amount', dir: 'desc' };
    else if (/\b(lowest|smallest|least|ascending)\b/.test(t)) next.sort = { by: 'amount', dir: 'asc' };
    else if (/\b(latest|newest|recent)\b/.test(t)) next.sort = { by: 'date', dir: 'desc' };
    else if (/\b(oldest|date)\b/.test(t)) next.sort = { by: 'date', dir: 'asc' };
    else if (/\b(product|item)\b/.test(t)) next.sort = { by: 'product', dir: 'asc' };
    else if (/\b(supplier|customer|name|party)\b/.test(t)) next.sort = { by: 'party', dir: 'asc' };
    else return { ok: false, question: 'Sort by what — highest amount, latest date, product or supplier?' };
    changes.push(`sorted by ${next.sort.by === 'amount' ? (next.sort.dir === 'desc' ? 'highest amount' : 'lowest amount') : next.sort.by === 'date' ? (next.sort.dir === 'desc' ? 'latest first' : 'oldest first') : next.sort.by}`);
  }
  if (/\b(separate|each|per|individual)\b.*\b(sheet|tab)s?\b|\bsheet (for|per) each\b/.test(t)) {
    if (spec.kind === 'stock' || spec.kind === 'expenses') return { ok: false, question: 'This report has no suppliers or customers to split into sheets.' };
    next.options.perPartySheets = !neg; changes.push(neg ? 'removed per-person sheets' : `added a sheet for each ${spec.kind === 'sales' ? 'customer' : 'supplier'}`);
  }
  if (/\b(total|sum|grand total)\b/.test(t) && !/\bsort\b/.test(t)) { next.options.includeTotal = !neg; changes.push(neg ? 'removed the total' : 'included the total'); }
  if (/\b(remove|hide|delete|drop)\b.*\bcolumn\b/.test(t)) {
    const named = cols.find(c => t.includes(c.label.toLowerCase().replace(/ \(₹\)/, '')) || t.includes(c.key));
    if (/\blast\b/.test(t)) { const c = cols[cols.length - 1]; if (cols.length <= 1) return { ok: false, question: 'That is the only column left.' }; next.hidden.push(c.key); changes.push(`removed the "${c.label}" column`); }
    else if (/\bfirst\b/.test(t)) { const c = cols[0]; next.hidden.push(c.key); changes.push(`removed the "${c.label}" column`); }
    else if (named) { next.hidden.push(named.key); changes.push(`removed the "${named.label}" column`); }
    else return { ok: false, question: `Which column should I remove? ${cols.map(c => c.label.replace(/ \(₹\)/, '')).join(', ')}.` };
  }
  if (/\b(show|add|bring back|restore)\b.*\b(all )?columns?\b/.test(t) && !/\bremove|hide|delete|drop\b/.test(t)) { next.hidden = []; changes.push('restored all columns'); }
  // period change
  if (/\b(yesterday|this week|last 7 days|this month|all time|today)\b/.test(t)) {
    const p = periodFor(t, now);
    if (p.label !== spec.period.label) { next.period = p; changes.push(`period set to ${p.label.toLowerCase()}`); }
  }
  // supplier / customer / product filter
  const party = s.parties.find(p => new RegExp(`\\b${p.name.toLowerCase()}\\b`).test(t));
  if (party && /\b(only|just|for|from|of)\b/.test(t)) { next.filters.partyId = party.id; changes.push(`only ${party.name}`); }
  const prod = s.products.find(p => [p.name, ...p.aliases].some(n => new RegExp(`\\b${n.toLowerCase()}\\b`).test(t)));
  if (prod && /\b(only|just|for)\b/.test(t)) { next.filters.productId = prod.id; changes.push(`only ${prod.name}`); }

  const regenerate = /\b(again|regenerate|re-?generate|redo|refresh|same report|update|this to|add this|same)\b/.test(t);
  if (!changes.length && !regenerate) return { ok: false, question: 'What should I change in the report? For example: "only unpaid", "sort by highest amount", "add supplier phone numbers", "separate sheet for each supplier".' };
  return { ok: true, spec: next, changes, regenerate: true };
}

export const describeTotal = (r: Report) => `${r.count} ${r.spec.kind === 'khata' ? 'people' : r.spec.kind === 'stock' ? 'products' : 'transactions'}${r.spec.options.includeTotal ? `, total ${inr(r.total)}` : ''}`;
