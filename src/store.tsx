import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

/* ============================================================
 * BOLI data layer — single source of truth.
 * Raw state = products (with opening stock), parties, transactions, vocabulary, settings.
 * Stock, average cost and COGS are DERIVED by replaying transactions in date order,
 * so editing or deleting any record always gives a consistent result.
 * ============================================================ */

export type TxnType = 'sale' | 'purchase' | 'expense' | 'payment_in' | 'payment_out' | 'adjustment';
export type PayMethod = 'cash' | 'upi' | 'card' | 'bank';
export const EXPENSE_CATEGORIES = ['Transport', 'Rent', 'Electricity', 'Wages', 'Packaging', 'Maintenance', 'Other'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export interface Txn {
  id: string;
  type: TxnType;
  /** Total money value. 0 for stock adjustments. */
  amount: number;
  productId?: string;
  /** Quantity. For adjustments this is a signed delta (+ found / − damaged). */
  qty?: number;
  /** Price per unit, when known. */
  rate?: number;
  /** Customer (sale, payment_in) or supplier (purchase, payment_out). */
  partyId?: string;
  /** Sales and purchases: false = on credit (udhaar / supplier dues). */
  paid?: boolean;
  /** false = the payment status was never said. Shown as "Not specified"; not counted as credit dues. */
  paymentStated?: boolean;
  method?: PayMethod;
  category?: ExpenseCategory;
  note: string;
  at: number;
  via: 'voice' | 'manual';
  /** Transactions saved together from one voice review share a batchId. */
  batchId?: string;
}

export interface Product {
  id: string;
  name: string;
  unit: string;
  /** Selling price per unit. */
  price: number;
  /** Stock and cost before the first recorded transaction. */
  openingStock: number;
  openingCost: number;
  low: number;
  aliases: string[];
}

export interface Party { id: string; name: string; phone: string; kind: 'customer' | 'supplier' }

export interface VocabEntry {
  id: string;
  /** What the speech engine hears / what the shopkeeper says. */
  heard: string;
  kind: 'product' | 'customer' | 'supplier' | 'phrase';
  /** Product or party id for product/customer/supplier entries. */
  targetId?: string;
  /** Replacement text for phrase entries. */
  text?: string;
}

export type Lang = 'en-IN' | 'hi-IN' | 'ta-IN';
export interface Settings { shopName: string; lang: Lang; speak: boolean }

export interface State {
  version: 2;
  txns: Txn[];
  products: Product[];
  parties: Party[];
  vocab: VocabEntry[];
  settings: Settings;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const round2 = (n: number) => Math.round(n * 100) / 100;
const DAY = 86400000;

/* ---------------- seed ---------------- */
export function seed(): State {
  const products: Product[] = [
    { id: 'p1', name: 'Sugar', unit: 'kg', price: 45, openingStock: 50, openingCost: 36, low: 10, aliases: ['cheeni', 'chini', 'shakkar', 'sakkarai'] },
    { id: 'p2', name: 'Rice', unit: 'kg', price: 60, openingStock: 80, openingCost: 48, low: 15, aliases: ['chawal', 'arisi', 'ponni'] },
    { id: 'p3', name: 'Atta', unit: 'kg', price: 38, openingStock: 12, openingCost: 30, low: 10, aliases: ['flour', 'aata', 'maavu'] },
    { id: 'p4', name: 'Milk', unit: 'packet', price: 28, openingStock: 30, openingCost: 24, low: 12, aliases: ['doodh', 'dudh', 'paal'] },
    { id: 'p5', name: 'Tea', unit: 'packet', price: 120, openingStock: 18, openingCost: 96, low: 5, aliases: ['chai', 'chai patti', 'tea powder'] },
    { id: 'p6', name: 'Oil', unit: 'litre', price: 150, openingStock: 8, openingCost: 125, low: 6, aliases: ['tel', 'cooking oil', 'ennai'] },
    { id: 'p7', name: 'Dal', unit: 'kg', price: 110, openingStock: 25, openingCost: 88, low: 8, aliases: ['daal', 'toor dal', 'paruppu'] },
    { id: 'p8', name: 'Salt', unit: 'kg', price: 25, openingStock: 20, openingCost: 18, low: 5, aliases: ['namak', 'uppu'] },
    { id: 'p9', name: 'Soap', unit: 'piece', price: 35, openingStock: 30, openingCost: 27, low: 10, aliases: ['sabun', 'saabun', 'sopu'] },
  ];
  const parties: Party[] = [
    { id: 'c1', name: 'Ramesh', phone: '9000000001', kind: 'customer' },
    { id: 'c2', name: 'Lakshmi', phone: '9000000002', kind: 'customer' },
    { id: 'c3', name: 'Ravi', phone: '9000000003', kind: 'customer' },
    { id: 's1', name: 'Kumar', phone: '9000000004', kind: 'supplier' },
    { id: 's2', name: 'Selvam Traders', phone: '', kind: 'supplier' },
  ];
  const now = Date.now();
  const txns: Txn[] = [];
  const add = (t: Omit<Txn, 'id' | 'via' | 'note'> & { note?: string; via?: Txn['via'] }) =>
    txns.push({ id: uid(), via: 'manual', note: '', ...t });
  for (let d = 6; d >= 0; d--) {
    const base = now - d * DAY - 2 * 3600000;
    const n = 2 + ((d * 5) % 3);
    for (let i = 0; i < n; i++) {
      const p = products[(d + i * 4) % products.length];
      const qty = 1 + ((d + i) % 3);
      add({ type: 'sale', productId: p.id, qty, rate: p.price, amount: p.price * qty, paid: true, method: 'cash', at: base - i * 3600000, via: i % 2 ? 'voice' : 'manual' });
    }
    if (d % 2 === 0) add({ type: 'expense', amount: 80 + d * 25, category: d % 4 ? 'Electricity' : 'Transport', note: d % 4 ? 'Electricity bill' : 'Auto to market', at: base - 5 * 3600000 });
  }
  add({ type: 'purchase', productId: 'p2', qty: 25, rate: 46, amount: 1150, partyId: 's1', paid: false, at: now - 5 * DAY, note: 'Ponni rice' });
  add({ type: 'payment_out', amount: 500, partyId: 's1', method: 'cash', at: now - 3 * DAY, note: 'Part payment' });
  add({ type: 'sale', productId: 'p7', qty: 3, rate: 110, amount: 330, partyId: 'c1', paid: false, at: now - 4 * DAY, via: 'voice' });
  add({ type: 'payment_in', amount: 200, partyId: 'c1', method: 'upi', at: now - 2 * DAY, via: 'voice' });
  add({ type: 'sale', productId: 'p1', qty: 4, rate: 45, amount: 180, partyId: 'c2', paid: false, at: now - 3 * DAY });
  return {
    version: 2, txns, products, parties,
    vocab: [
      { id: 'v1', heard: 'kumar anna', kind: 'supplier', targetId: 's1' },
      { id: 'v2', heard: 'ponni', kind: 'product', targetId: 'p2' },
    ],
    settings: { shopName: 'Sri Ganesh Stores', lang: 'en-IN', speak: true },
  };
}

/* ---------------- persistence ---------------- */
export const STORAGE_KEY = 'boli-data-v2';
const LEGACY_KEY = 'boli-state-v1';

export interface LoadResult { state: State; notice?: string }

function isState(x: unknown): x is State {
  const s = x as State;
  return !!s && s.version === 2 && Array.isArray(s.txns) && Array.isArray(s.products) && Array.isArray(s.parties) && Array.isArray(s.vocab) && !!s.settings;
}

/** Migrate data saved by BOLI v1 (stock stored on product, 'credit'/'payment'/'restock' types). The v1 key is left untouched. */
export function migrateV1(raw: any): State {
  const products: Product[] = (raw.products ?? []).map((p: any) => ({
    id: p.id, name: p.name, unit: p.unit ?? 'kg', price: +p.price || 0, low: +p.low || 0, aliases: p.aliases ?? [],
    openingStock: 0, openingCost: p.cost ?? Math.round((+p.price || 0) * 0.8),
  }));
  const parties: Party[] = (raw.customers ?? []).map((c: any) => ({ id: c.id, name: c.name, phone: c.phone ?? '', kind: 'customer' as const }));
  const txns: Txn[] = (raw.txns ?? []).map((t: any): Txn => {
    const common = { id: t.id ?? uid(), amount: +t.amount || 0, note: t.note ?? '', at: +t.at || Date.now(), via: t.via === 'voice' ? 'voice' as const : 'manual' as const };
    const rate = t.qty ? round2((+t.amount || 0) / t.qty) : undefined;
    switch (t.type) {
      case 'credit': return { ...common, type: 'sale', productId: t.productId, qty: t.qty, rate, partyId: t.customerId, paid: false };
      case 'payment': return { ...common, type: 'payment_in', partyId: t.customerId };
      case 'restock': return { ...common, type: 'purchase', productId: t.productId, qty: t.qty, rate, paid: true };
      case 'expense': return { ...common, type: 'expense', category: 'Other' };
      default: return { ...common, type: 'sale', productId: t.productId, qty: t.qty, rate, partyId: t.customerId, paid: true };
    }
  });
  // v1 stored *current* stock. Work back to an opening stock that replays to the same number.
  for (const p of products) {
    const v1 = (raw.products ?? []).find((x: any) => x.id === p.id);
    const net = txns.reduce((a, t) => a + (t.productId === p.id ? stockDelta(t) : 0), 0);
    p.openingStock = round2((+v1?.stock || 0) - net);
  }
  return { version: 2, txns, products, parties, vocab: [], settings: { shopName: raw.settings?.shopName ?? 'My Shop', lang: raw.settings?.lang ?? 'en-IN', speak: raw.settings?.speak ?? true } };
}

export function loadState(storage: Storage = localStorage): LoadResult {
  let raw: string | null = null;
  try { raw = storage.getItem(STORAGE_KEY); } catch { return { state: seed(), notice: 'This browser blocked local storage. Changes will not be kept after closing the page.' }; }
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (isState(parsed)) return { state: { ...parsed, vocab: parsed.vocab ?? [] } };
      throw new Error('bad shape');
    } catch {
      const backupKey = `${STORAGE_KEY}-corrupt-${Date.now()}`;
      try { storage.setItem(backupKey, raw); } catch { /* ignore */ }
      return { state: seed(), notice: `Saved data could not be read, so sample data was loaded. The unreadable copy was kept under "${backupKey}".` };
    }
  }
  try {
    const legacy = storage.getItem(LEGACY_KEY);
    if (legacy) return { state: migrateV1(JSON.parse(legacy)), notice: 'Your earlier BOLI data was upgraded to the new format.' };
  } catch { /* fall through to seed */ }
  // First visit: save the sample data once so a reload shows the same records
  const fresh = seed();
  try { storage.setItem(STORAGE_KEY, JSON.stringify(fresh)); } catch { /* shown on first save attempt */ }
  return { state: fresh };
}

/* ---------------- derived: stock replay ---------------- */
export function stockDelta(t: Pick<Txn, 'type' | 'qty'>) {
  if (!t.qty) return 0;
  if (t.type === 'purchase') return t.qty;
  if (t.type === 'sale') return -t.qty;
  if (t.type === 'adjustment') return t.qty;
  return 0;
}

export interface StockInfo { stock: number; avgCost: number; purchased: number; sold: number; adjusted: number }
export interface Derived { stock: Map<string, StockInfo>; cogs: Map<string, number> }

export function derive(products: Product[], txns: Txn[]): Derived {
  const stock = new Map<string, StockInfo>();
  for (const p of products) stock.set(p.id, { stock: p.openingStock, avgCost: p.openingCost, purchased: 0, sold: 0, adjusted: 0 });
  const cogs = new Map<string, number>();
  const ordered = txns.map((t, i) => ({ t, i })).sort((a, b) => a.t.at - b.t.at || b.i - a.i).map(x => x.t);
  for (const t of ordered) {
    if (!t.productId || !t.qty) continue;
    const s = stock.get(t.productId);
    if (!s) continue;
    if (t.type === 'purchase') {
      const rate = t.rate ?? t.amount / t.qty;
      s.avgCost = s.stock > 0 ? round2((s.stock * s.avgCost + t.qty * rate) / (s.stock + t.qty)) : round2(rate);
      s.stock = round2(s.stock + t.qty);
      s.purchased = round2(s.purchased + t.qty);
    } else if (t.type === 'sale') {
      cogs.set(t.id, round2(t.qty * s.avgCost));
      s.stock = round2(s.stock - t.qty); // never clamped: negative = oversold, shown in UI
      s.sold = round2(s.sold + t.qty);
    } else if (t.type === 'adjustment') {
      s.stock = round2(s.stock + t.qty);
      s.adjusted = round2(s.adjusted + t.qty);
    }
  }
  return { stock, cogs };
}

/* ---------------- selectors ---------------- */
export const startOfDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

export function partyBalance(txns: Txn[], party: Party) {
  // Customer: + unpaid sales − payments received  (they owe us)
  // Supplier: + unpaid purchases − payments made  (we owe them)
  return round2(txns.reduce((b, t) => {
    if (t.partyId !== party.id) return b;
    if (party.kind === 'customer') return t.type === 'sale' && t.paid === false ? b + t.amount : t.type === 'payment_in' ? b - t.amount : b;
    return t.type === 'purchase' && t.paid === false ? b + t.amount : t.type === 'payment_out' ? b - t.amount : b;
  }, 0));
}

export interface Summary {
  sales: number; cashSales: number; creditSales: number; cogs: number; gross: number; expenses: number; net: number;
  purchases: number; paymentsIn: number; paymentsOut: number; count: number;
}

/** Sales revenue counts cash and credit sales. Payments received against old dues are NOT revenue. Purchases go to stock, not expenses. */
export function summarize(txns: Txn[], d: Derived, from: number, to: number): Summary {
  const r: Summary = { sales: 0, cashSales: 0, creditSales: 0, cogs: 0, gross: 0, expenses: 0, net: 0, purchases: 0, paymentsIn: 0, paymentsOut: 0, count: 0 };
  for (const t of txns) {
    if (t.at < from || t.at >= to) continue;
    r.count++;
    if (t.type === 'sale') { r.sales += t.amount; if (t.paid === false) r.creditSales += t.amount; else r.cashSales += t.amount; r.cogs += d.cogs.get(t.id) ?? 0; }
    else if (t.type === 'expense') r.expenses += t.amount;
    else if (t.type === 'purchase') r.purchases += t.amount;
    else if (t.type === 'payment_in') r.paymentsIn += t.amount;
    else if (t.type === 'payment_out') r.paymentsOut += t.amount;
  }
  for (const k of Object.keys(r) as (keyof Summary)[]) r[k] = round2(r[k]);
  r.gross = round2(r.sales - r.cogs);
  r.net = round2(r.gross - r.expenses);
  return r;
}

export const daySummary = (txns: Txn[], d: Derived, day = Date.now()) => summarize(txns, d, startOfDay(day), startOfDay(day) + DAY);

export const inr = (n: number) => (Math.round(n) < 0 ? '−₹' : '₹') + Math.abs(Math.round(n)).toLocaleString('en-IN');
export const qtyStr = (n: number) => String(round2(n));

export const TYPE_META: Record<TxnType, { label: string; sign: '+' | '−' | ''; tone: 'cobalt' | 'ink' | 'orange' | 'muted' | 'green' }> = {
  sale: { label: 'Sale', sign: '+', tone: 'cobalt' },
  purchase: { label: 'Purchase', sign: '−', tone: 'ink' },
  expense: { label: 'Expense', sign: '−', tone: 'orange' },
  payment_in: { label: 'Payment received', sign: '+', tone: 'green' },
  payment_out: { label: 'Paid supplier', sign: '−', tone: 'ink' },
  adjustment: { label: 'Stock adjustment', sign: '', tone: 'muted' },
};

/* ---------------- validation ---------------- */
export function validateTxn(t: Txn, s: Pick<State, 'products' | 'parties'>): string | null {
  const prod = t.productId ? s.products.find(p => p.id === t.productId) : undefined;
  const party = t.partyId ? s.parties.find(p => p.id === t.partyId) : undefined;
  if (t.productId && !prod) return 'Product no longer exists.';
  if (t.partyId && !party) return 'Customer or supplier no longer exists.';
  if (!Number.isFinite(t.at)) return 'Invalid date.';
  switch (t.type) {
    case 'adjustment':
      if (!prod) return 'Choose a product to adjust.';
      if (!t.qty || !Number.isFinite(t.qty)) return 'Adjustment quantity cannot be zero.';
      return null;
    case 'sale':
    case 'purchase':
      if (!(t.amount > 0)) return 'Amount must be greater than zero.';
      if (t.productId && !(t.qty && t.qty > 0)) return 'Quantity must be greater than zero.';
      if (t.paid === false && !party) return t.type === 'sale' ? 'A credit (udhaar) sale needs a customer.' : 'A purchase on credit needs a supplier.';
      if (party && party.kind !== (t.type === 'sale' ? 'customer' : 'supplier')) return `${party.name} is a ${party.kind}, not a ${t.type === 'sale' ? 'customer' : 'supplier'}.`;
      return null;
    case 'expense':
      return t.amount > 0 ? null : 'Expense amount must be greater than zero.';
    case 'payment_in':
    case 'payment_out':
      if (!(t.amount > 0)) return 'Payment amount must be greater than zero.';
      if (!party) return t.type === 'payment_in' ? 'Choose the customer who paid.' : 'Choose the supplier you paid.';
      if (party.kind !== (t.type === 'payment_in' ? 'customer' : 'supplier')) return `${party.name} is a ${party.kind}.`;
      return null;
  }
}

/* ---------------- actions ---------------- */
export type Action =
  | { t: 'addBatch'; txns: Txn[]; newProducts?: Product[]; newParties?: Party[] }
  | { t: 'updateTxn'; txn: Txn }
  | { t: 'delTxn'; id: string }
  | { t: 'upsertProduct'; p: Product }
  | { t: 'delProduct'; id: string }
  | { t: 'upsertParty'; p: Party }
  | { t: 'delParty'; id: string }
  | { t: 'upsertVocab'; v: VocabEntry }
  | { t: 'delVocab'; id: string }
  | { t: 'settings'; s: Partial<Settings> }
  | { t: 'replace'; state: State };

export type Result = { ok: true } | { ok: false; error: string };

/** Pure reducer. Throws a user-readable Error when the action is invalid, so nothing partial is applied. */
export function reduce(s: State, a: Action): State {
  switch (a.t) {
    case 'addBatch': {
      if (!a.txns.length) throw new Error('Nothing to save.');
      const products = [...s.products, ...(a.newProducts ?? [])];
      const parties = [...s.parties, ...(a.newParties ?? [])];
      for (const [i, t] of a.txns.entries()) {
        const err = validateTxn(t, { products, parties });
        if (err) throw new Error(a.txns.length > 1 ? `Item ${i + 1}: ${err}` : err);
      }
      return { ...s, products, parties, txns: [...a.txns, ...s.txns] };
    }
    case 'updateTxn': {
      if (!s.txns.some(t => t.id === a.txn.id)) throw new Error('That record no longer exists.');
      const err = validateTxn(a.txn, s);
      if (err) throw new Error(err);
      return { ...s, txns: s.txns.map(t => (t.id === a.txn.id ? a.txn : t)) };
    }
    case 'delTxn':
      return { ...s, txns: s.txns.filter(t => t.id !== a.id) };
    case 'upsertProduct': {
      const n = a.p.name.trim().toLowerCase();
      if (!n) throw new Error('Product name is required.');
      if (s.products.some(p => p.id !== a.p.id && p.name.toLowerCase() === n)) throw new Error('A product with this name already exists.');
      return { ...s, products: s.products.some(p => p.id === a.p.id) ? s.products.map(p => (p.id === a.p.id ? a.p : p)) : [...s.products, a.p] };
    }
    case 'delProduct':
      if (s.txns.some(t => t.productId === a.id)) throw new Error('This product has records. Delete or change those records first.');
      return { ...s, products: s.products.filter(p => p.id !== a.id), vocab: s.vocab.filter(v => v.targetId !== a.id) };
    case 'upsertParty': {
      const n = a.p.name.trim().toLowerCase();
      if (!n) throw new Error('Name is required.');
      if (s.parties.some(p => p.id !== a.p.id && p.kind === a.p.kind && p.name.toLowerCase() === n)) throw new Error(`A ${a.p.kind} with this name already exists.`);
      return { ...s, parties: s.parties.some(p => p.id === a.p.id) ? s.parties.map(p => (p.id === a.p.id ? a.p : p)) : [...s.parties, a.p] };
    }
    case 'delParty':
      if (s.txns.some(t => t.partyId === a.id)) throw new Error('This person has records in the khata. Delete those records first.');
      return { ...s, parties: s.parties.filter(p => p.id !== a.id), vocab: s.vocab.filter(v => v.targetId !== a.id) };
    case 'upsertVocab': {
      const h = a.v.heard.trim().toLowerCase();
      if (!h) throw new Error('Enter what is heard or said.');
      if (s.vocab.some(v => v.id !== a.v.id && v.heard.trim().toLowerCase() === h)) throw new Error(`"${a.v.heard}" is already mapped.`);
      if (a.v.kind === 'phrase' ? !a.v.text?.trim() : !a.v.targetId) throw new Error('Choose what it should mean.');
      const v = { ...a.v, heard: a.v.heard.trim() };
      return { ...s, vocab: s.vocab.some(x => x.id === v.id) ? s.vocab.map(x => (x.id === v.id ? v : x)) : [...s.vocab, v] };
    }
    case 'delVocab':
      return { ...s, vocab: s.vocab.filter(v => v.id !== a.id) };
    case 'settings':
      return { ...s, settings: { ...s.settings, ...a.s } };
    case 'replace':
      if (!isState(a.state)) throw new Error('That file is not a BOLI backup.');
      return a.state;
  }
}

/* ---------------- context ---------------- */
interface Ctx {
  s: State; derived: Derived; apply: (a: Action) => Result; notice: string | null; dismissNotice: () => void;
  /** Latest committed state, readable immediately after apply() (before React re-renders). */
  snapshot: () => { s: State; derived: Derived };
}
const StoreCtx = createContext<Ctx | null>(null);

export function StoreProvider({ children, storage = localStorage }: { children: ReactNode; storage?: Storage }) {
  const initial = useRef<LoadResult | null>(null);
  if (!initial.current) initial.current = loadState(storage);
  const [s, setS] = useState<State>(initial.current.state);
  const [notice, setNotice] = useState<string | null>(initial.current.notice ?? null);
  const ref = useRef(s);

  // Commit = compute next state, write it to storage, and only then show it.
  // If the write fails, nothing changes on screen and the caller gets the error.
  const apply = useCallback((a: Action): Result => {
    let next: State;
    try { next = reduce(ref.current, a); } catch (e) { return { ok: false, error: (e as Error).message }; }
    try { storage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch {
      const error = 'Could not save on this device (storage full or blocked). Nothing was saved — export a backup and free some space.';
      setNotice(error);
      return { ok: false, error };
    }
    ref.current = next;
    setS(next);
    return { ok: true };
  }, [storage]);

  const derived = useMemo(() => derive(s.products, s.txns), [s.products, s.txns]);
  const snapshot = useCallback(() => ({ s: ref.current, derived: derive(ref.current.products, ref.current.txns) }), []);
  const value = useMemo(() => ({ s, derived, apply, notice, dismissNotice: () => setNotice(null), snapshot }), [s, derived, apply, notice, snapshot]);
  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>;
}

export function useStore() {
  const v = useContext(StoreCtx);
  if (!v) throw new Error('StoreProvider missing');
  return v;
}

export const partyName = (s: State, id?: string) => (id ? s.parties.find(p => p.id === id)?.name ?? 'Deleted' : '');
export const productOf = (s: State, id?: string) => (id ? s.products.find(p => p.id === id) : undefined);
