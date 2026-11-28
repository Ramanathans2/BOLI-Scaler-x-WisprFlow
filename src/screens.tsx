import { useEffect, useMemo, useRef, useState } from 'react';
import { getRecognitionCtor } from './speech';
import { Search, Plus, ChevronRight, ChevronLeft, AlertTriangle, Package, Users, ReceiptText, Phone, MessageCircle, Pencil, Trash2, Download, Minus, Settings as Cog, BookOpen, Mic, Upload, Truck, BookA } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import * as XLSX from 'xlsx';
import {
  STORAGE_KEY, TYPE_META, daySummary, inr, partyBalance, qtyStr, round2, seed as sampleState, startOfDay, summarize, uid, useStore,
  type Party, type Product, type State, type Txn, type TxnType, type VocabEntry,
} from './store';
import { Empty, Field, Sheet, TxnForm, TxnRow, fmtTime, statusOf, toast } from './ui';

export type Tab = 'home' | 'stock' | 'records' | 'reports' | 'khata' | 'settings' | 'vocab' | 'discover';
const DAY = 86400000;

/* ---------------- HOME ---------------- */
export function Home({ go, openVoice, openForm }: { go: (t: Tab) => void; openVoice: () => void; openForm: (t: TxnType) => void }) {
  const { s, derived } = useStore();
  const today = daySummary(s.txns, derived);
  const receivable = s.parties.filter(p => p.kind === 'customer').reduce((a, p) => a + Math.max(0, partyBalance(s.txns, p)), 0);
  const payable = s.parties.filter(p => p.kind === 'supplier').reduce((a, p) => a + Math.max(0, partyBalance(s.txns, p)), 0);
  const low = s.products.filter(p => (derived.stock.get(p.id)?.stock ?? 0) <= p.low);
  const recent = [...s.txns].sort((a, b) => b.at - a.at).slice(0, 6);
  const [view, setView] = useState<Txn | null>(null);
  const hour = new Date().getHours();

  return (
    <div className="screen">
      <header className="top">
        <div>
          <p className="eyebrow">{hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}</p>
          <h1>{s.settings.shopName}</h1>
        </div>
        <div className="top-icons">
          <button className="icon-btn" onClick={() => go('khata')} aria-label="Khata"><BookOpen size={19} /></button>
          <button className="icon-btn" onClick={() => go('settings')} aria-label="Settings"><Cog size={19} /></button>
        </div>
      </header>

      <section className="today" data-testid="today">
        <div className="today-main">
          <p className="eyebrow">Today’s sales</p>
          <div className="big-num" data-testid="sales">{inr(today.sales)}</div>
          <p className="muted small">{today.creditSales ? `${inr(today.creditSales)} on udhaar · ` : ''}{today.count} record{today.count === 1 ? '' : 's'}</p>
        </div>
        <dl className="kv">
          <div><dt>Cost of goods</dt><dd data-testid="cogs">{inr(today.cogs)}</dd></div>
          <div><dt>Gross profit</dt><dd data-testid="gross">{inr(today.gross)}</dd></div>
          <div><dt>Expenses</dt><dd data-testid="expenses">{inr(today.expenses)}</dd></div>
          <div><dt>Net profit</dt><dd data-testid="net" className={today.net < 0 ? 'tone-orange' : ''}>{inr(today.net)}</dd></div>
          <div><dt>Purchases</dt><dd data-testid="purchases">{inr(today.purchases)}</dd></div>
          <div><dt>Received</dt><dd>{inr(today.paymentsIn)}</dd></div>
        </dl>
      </section>

      <button className="speak-cta" onClick={openVoice}>
        <span className="speak-cta-icon"><Mic size={20} /></span>
        <span><strong>Speak an entry</strong><small>Several sales, purchases and expenses in one go</small></span>
        <ChevronRight size={18} />
      </button>

      <section className="quick" aria-label="Add manually">
        {(['sale', 'purchase', 'expense', 'payment_in'] as TxnType[]).map(t => (
          <button key={t} onClick={() => openForm(t)}><Plus size={15} />{t === 'payment_in' ? 'Received' : TYPE_META[t].label}</button>
        ))}
      </section>

      <section className="tiles three">
        <button className="tile" onClick={() => go('khata')}><small>To collect</small><b className="tone-orange">{inr(receivable)}</b></button>
        <button className="tile" onClick={() => go('khata')}><small>To pay</small><b>{inr(payable)}</b></button>
        <button className="tile" onClick={() => go('stock')}><small>Low stock</small><b className={low.length ? 'tone-orange' : ''}>{low.length}</b></button>
      </section>

      {low.length > 0 && (
        <button className="alert" onClick={() => go('stock')}>
          <AlertTriangle size={16} /> Reorder soon: {low.map(p => p.name).join(', ')}
        </button>
      )}

      <section className="card">
        <div className="card-head"><h2>Recent</h2><button className="link" onClick={() => go('records')}>All records</button></div>
        {recent.length ? recent.map(t => <TxnRow key={t.id} t={t} onClick={() => setView(t)} />) : <Empty icon={<ReceiptText />} title="No records yet" hint="Tap Speak to record your first sale." />}
      </section>
      <TxnDetail t={view} onClose={() => setView(null)} />
    </div>
  );
}

/* ---------------- RECORD DETAIL ---------------- */
export function TxnDetail({ t, onClose }: { t: Txn | null; onClose: () => void }) {
  const { s, derived } = useStore();
  const [editing, setEditing] = useState(false);
  const close = () => { setEditing(false); onClose(); };
  if (!t) return null;
  const live = s.txns.find(x => x.id === t.id) ?? t;
  const p = s.products.find(x => x.id === live.productId);
  const party = s.parties.find(x => x.id === live.partyId);
  const rows: [string, string][] = [
    ['Date', fmtTime(live.at)], ['Type', TYPE_META[live.type].label],
    ...(p ? [['Product', p.name], ['Quantity', `${qtyStr(live.qty ?? 0)} ${p.unit}`]] as [string, string][] : []),
    ...(live.rate !== undefined && live.type !== 'adjustment' ? [['Rate', `${inr(live.rate)} / ${p?.unit ?? 'unit'}`]] as [string, string][] : []),
    ...(live.type !== 'adjustment' ? [['Amount', inr(live.amount)]] as [string, string][] : []),
    ...(live.type === 'sale' && derived.cogs.has(live.id) ? [['Cost of goods', inr(derived.cogs.get(live.id)!)], ['Gross profit', inr(live.amount - derived.cogs.get(live.id)!)]] as [string, string][] : []),
    ...(party ? [[party.kind === 'customer' ? 'Customer' : 'Supplier', party.name]] as [string, string][] : []),
    ...(statusOf(live) ? [['Payment', statusOf(live)!]] as [string, string][] : []),
    ...(live.method ? [['Method', live.method.toUpperCase()]] as [string, string][] : []),
    ...(live.category ? [['Category', live.category]] as [string, string][] : []),
    ...(live.note ? [['Note', live.note]] as [string, string][] : []),
    ['Source', live.via === 'voice' ? 'Voice' : 'Manual'],
  ];
  return (
    <Sheet open onClose={close} title={editing ? 'Edit record' : 'Record'}>
      {editing ? <TxnForm initial={live} onDone={close} /> : (
        <>
          <dl className="detail" data-testid="txn-detail">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          {live.type === 'adjustment'
            ? <p className="muted small">Stock adjustments are part of the audit trail. To undo one, add an opposite adjustment from Stock.</p>
            : <div className="actions"><button className="btn primary" onClick={() => setEditing(true)}><Pencil size={16} /> Edit or delete</button></div>}
        </>
      )}
    </Sheet>
  );
}

/* ---------------- RECORDS ---------------- */
export function Records() {
  const { s } = useStore();
  const [q, setQ] = useState('');
  const [f, setF] = useState<TxnType | 'all' | 'voice'>('all');
  const [range, setRange] = useState<'today' | '7d' | '30d' | 'all'>('7d');
  const [view, setView] = useState<Txn | null>(null);
  const [adding, setAdding] = useState(false);

  const list = useMemo(() => {
    const from = range === 'today' ? startOfDay(Date.now()) : range === '7d' ? startOfDay(Date.now()) - 6 * DAY : range === '30d' ? startOfDay(Date.now()) - 29 * DAY : 0;
    const ql = q.trim().toLowerCase();
    return s.txns
      .filter(t => t.at >= from && (f === 'all' || (f === 'voice' ? t.via === 'voice' : t.type === f)))
      .filter(t => !ql || [t.note, t.category, s.products.find(p => p.id === t.productId)?.name, s.parties.find(p => p.id === t.partyId)?.name].some(x => x?.toLowerCase().includes(ql)))
      .sort((a, b) => b.at - a.at);
  }, [s, q, f, range]);

  const groups = useMemo(() => {
    const m = new Map<number, Txn[]>();
    list.forEach(t => { const k = startOfDay(t.at); m.set(k, [...(m.get(k) ?? []), t]); });
    return [...m.entries()];
  }, [list]);
  const tot = (types: TxnType[]) => list.filter(t => types.includes(t.type)).reduce((a, t) => a + t.amount, 0);

  return (
    <div className="screen">
      <header className="top"><h1>Records</h1><button className="btn primary sm" onClick={() => setAdding(true)}><Plus size={16} /> Add</button></header>
      <div className="search"><Search size={18} /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search product, customer, note" aria-label="Search records" /></div>
      <div className="chips" role="group" aria-label="Date range">
        {(['today', '7d', '30d', 'all'] as const).map(r => <button key={r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>{{ today: 'Today', '7d': '7 days', '30d': '30 days', all: 'All' }[r]}</button>)}
      </div>
      <div className="chips" role="group" aria-label="Type">
        {(['all', 'sale', 'purchase', 'expense', 'payment_in', 'payment_out', 'adjustment', 'voice'] as const).map(k => (
          <button key={k} className={f === k ? 'on' : ''} onClick={() => setF(k)}>{k === 'all' ? 'All types' : k === 'voice' ? 'By voice' : TYPE_META[k].label}</button>
        ))}
      </div>
      <div className="totals"><span>Sales <b>{inr(tot(['sale']))}</b></span><span>Purchases <b>{inr(tot(['purchase']))}</b></span><span>Expenses <b>{inr(tot(['expense']))}</b></span><span>{list.length} records</span></div>
      {groups.length === 0 && <Empty icon={<ReceiptText />} title="No records match" hint="Try another filter or date range." />}
      {groups.map(([day, items]) => (
        <section key={day} className="card">
          <div className="card-head"><h2>{new Date(day).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</h2></div>
          {items.map(t => <TxnRow key={t.id} t={t} onClick={() => setView(t)} />)}
        </section>
      ))}
      <TxnDetail t={view} onClose={() => setView(null)} />
      <Sheet open={adding} onClose={() => setAdding(false)} title="New record">{adding && <TxnForm onDone={() => setAdding(false)} />}</Sheet>
    </div>
  );
}

/* ---------------- KHATA (customers + suppliers) ---------------- */
function PartyForm({ kind, initial, onDone }: { kind: Party['kind']; initial?: Party; onDone: (p: Party) => void }) {
  const { apply } = useStore();
  const [name, setName] = useState(initial?.name ?? '');
  const [phone, setPhone] = useState(initial?.phone ?? '');
  const [err, setErr] = useState('');
  const save = () => {
    const ph = phone.replace(/[\s-]/g, '');
    if (ph && !/^\+?\d{10,13}$/.test(ph)) return setErr('Enter a valid phone number or leave it empty.');
    const p: Party = { id: initial?.id ?? uid(), name: name.trim(), phone: ph, kind };
    const r = apply({ t: 'upsertParty', p });
    if (!r.ok) return setErr(r.error);
    toast(initial ? 'Saved' : `${kind === 'customer' ? 'Customer' : 'Supplier'} added`);
    onDone(p);
  };
  return (
    <div className="form">
      <Field label="Name"><input value={name} onChange={e => setName(e.target.value)} autoFocus /></Field>
      <Field label="Phone"><input inputMode="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="10-digit mobile (optional)" /></Field>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="actions"><button className="btn primary" onClick={save}>Save</button></div>
    </div>
  );
}

export function Khata({ back }: { back: () => void }) {
  const { s, apply } = useStore();
  const [kind, setKind] = useState<Party['kind']>('customer');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [entry, setEntry] = useState<TxnType | null>(null);
  const [view, setView] = useState<Txn | null>(null);
  const [onlyDue, setOnlyDue] = useState(false);

  const rows = s.parties.filter(p => p.kind === kind)
    .map(p => ({ p, bal: partyBalance(s.txns, p), last: Math.max(0, ...s.txns.filter(t => t.partyId === p.id).map(t => t.at)) }))
    .filter(r => r.p.name.toLowerCase().includes(q.toLowerCase()) && (!onlyDue || r.bal > 0))
    .sort((a, b) => b.bal - a.bal || a.p.name.localeCompare(b.p.name));
  const total = s.parties.filter(p => p.kind === kind).reduce((a, p) => a + Math.max(0, partyBalance(s.txns, p)), 0);

  const party = open ? s.parties.find(p => p.id === open) : undefined;
  if (party) {
    const bal = partyBalance(s.txns, party);
    const hist = s.txns.filter(t => t.partyId === party.id).sort((a, b) => b.at - a.at);
    const isC = party.kind === 'customer';
    const reminder = `Namaste ${party.name}, your pending balance at ${s.settings.shopName} is ${inr(bal)}. Kindly pay at your convenience. Thank you!`;
    return (
      <div className="screen">
        <header className="top">
          <button className="icon-btn" onClick={() => setOpen(null)} aria-label="Back"><ChevronLeft size={20} /></button>
          <h1 className="grow">{party.name}</h1>
          <button className="icon-btn" onClick={() => setEditing(true)} aria-label="Edit"><Pencil size={17} /></button>
          <button className="icon-btn" aria-label="Delete" onClick={() => { if (!confirm(`Delete ${party.name}?`)) return; const r = apply({ t: 'delParty', id: party.id }); if (r.ok) { setOpen(null); toast('Deleted'); } else toast(r.error); }}><Trash2 size={17} /></button>
        </header>
        <section className="balance-card" data-testid="party-balance">
          <p className="eyebrow">{bal > 0 ? (isC ? 'Owes you' : 'You owe') : bal < 0 ? 'Advance' : 'Settled'}</p>
          <div className={`big-num ${bal > 0 ? 'tone-orange' : ''}`}>{inr(Math.abs(bal))}</div>
          <p className="muted small">{isC ? 'Customer' : 'Supplier'}{party.phone ? ` · ${party.phone}` : ''}</p>
          <div className="row2">
            <button className="btn ghost" onClick={() => setEntry(isC ? 'sale' : 'purchase')}>+ {isC ? 'Udhaar sale' : 'Credit purchase'}</button>
            <button className="btn primary" onClick={() => setEntry(isC ? 'payment_in' : 'payment_out')}>+ {isC ? 'Payment received' : 'Payment made'}</button>
          </div>
        </section>
        {party.phone && (
          <div className="row2">
            <a className="btn ghost" href={`tel:${party.phone}`}><Phone size={16} /> Call</a>
            {isC && bal > 0 && <a className="btn ghost" href={`https://wa.me/${party.phone.length === 10 ? '91' + party.phone : party.phone.replace('+', '')}?text=${encodeURIComponent(reminder)}`} target="_blank" rel="noreferrer"><MessageCircle size={16} /> Remind</a>}
          </div>
        )}
        <section className="card">
          <div className="card-head"><h2>History</h2></div>
          {hist.length ? hist.map(t => <TxnRow key={t.id} t={t} onClick={() => setView(t)} />) : <Empty icon={<ReceiptText />} title="No records yet" />}
        </section>
        <Sheet open={!!entry} onClose={() => setEntry(null)} title={entry ? (entry === 'sale' ? 'Udhaar sale' : entry === 'purchase' ? 'Purchase on credit' : entry === 'payment_in' ? 'Payment received' : 'Payment made') : ''}>
          {entry && <TxnForm presetType={entry} presetParty={party.id} onDone={() => setEntry(null)} />}
        </Sheet>
        <TxnDetail t={view} onClose={() => setView(null)} />
        <Sheet open={editing} onClose={() => setEditing(false)} title="Edit">{editing && <PartyForm kind={party.kind} initial={party} onDone={() => setEditing(false)} />}</Sheet>
      </div>
    );
  }

  return (
    <div className="screen">
      <header className="top">
        <button className="icon-btn" onClick={back} aria-label="Back"><ChevronLeft size={20} /></button>
        <h1 className="grow">Khata</h1>
        <button className="btn primary sm" onClick={() => setAdding(true)}><Plus size={16} /> {kind === 'customer' ? 'Customer' : 'Supplier'}</button>
      </header>
      <div className="seg" role="tablist">
        <button role="tab" aria-selected={kind === 'customer'} className={kind === 'customer' ? 'on' : ''} onClick={() => setKind('customer')}><Users size={15} /> Customers</button>
        <button role="tab" aria-selected={kind === 'supplier'} className={kind === 'supplier' ? 'on' : ''} onClick={() => setKind('supplier')}><Truck size={15} /> Suppliers</button>
      </div>
      <section className="summary-strip"><small>{kind === 'customer' ? 'Total to collect' : 'Total you owe'}</small><b className={total ? 'tone-orange' : ''} data-testid="khata-total">{inr(total)}</b></section>
      <div className="search"><Search size={18} /><input value={q} onChange={e => setQ(e.target.value)} placeholder={`Search ${kind}s`} aria-label={`Search ${kind}s`} /></div>
      <div className="chips"><button className={!onlyDue ? 'on' : ''} onClick={() => setOnlyDue(false)}>All</button><button className={onlyDue ? 'on' : ''} onClick={() => setOnlyDue(true)}>With balance</button></div>
      <section className="card">
        {rows.length === 0 && <Empty icon={<Users />} title={`No ${kind}s`} hint={kind === 'customer' ? 'Add one, or say “Sold 2 kg rice to Ravi on udhaar”.' : 'Add one, or say “Bought 10 kg dal from Kumar on credit”.'} />}
        {rows.map(({ p, bal, last }) => (
          <button key={p.id} className="cust-row" onClick={() => setOpen(p.id)}>
            <span className="avatar">{p.name.slice(0, 1).toUpperCase()}</span>
            <span className="txn-main"><strong>{p.name}</strong><small>{last ? `Last ${new Date(last).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : 'No records'}</small></span>
            <span className={`amt ${bal > 0 ? 'tone-orange' : 'tone-muted'}`}>{bal ? inr(Math.abs(bal)) : 'Settled'}</span>
          </button>
        ))}
      </section>
      <Sheet open={adding} onClose={() => setAdding(false)} title={`New ${kind}`}>{adding && <PartyForm kind={kind} onDone={p => { setAdding(false); setOpen(p.id); }} />}</Sheet>
    </div>
  );
}

/* ---------------- STOCK ---------------- */
function ProductForm({ initial, onDone }: { initial?: Product; onDone: () => void }) {
  const { apply } = useStore();
  const [p, setP] = useState({ name: initial?.name ?? '', unit: initial?.unit ?? 'kg', price: String(initial?.price ?? ''), low: String(initial?.low ?? '5'), aliases: initial?.aliases.join(', ') ?? '', opening: '', cost: '' });
  const [err, setErr] = useState('');
  const set = (k: keyof typeof p) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setP({ ...p, [k]: e.target.value });
  const save = () => {
    const price = parseFloat(p.price);
    if (!(price >= 0) || p.price === '') return setErr('Enter a valid selling price.');
    const prod: Product = initial
      ? { ...initial, name: p.name.trim(), unit: p.unit, price, low: parseFloat(p.low) || 0, aliases: p.aliases.split(',').map(a => a.trim()).filter(Boolean) }
      : { id: uid(), name: p.name.trim(), unit: p.unit, price, low: parseFloat(p.low) || 0, aliases: p.aliases.split(',').map(a => a.trim()).filter(Boolean), openingStock: parseFloat(p.opening) || 0, openingCost: parseFloat(p.cost) || round2(price * 0.8) };
    const r = apply({ t: 'upsertProduct', p: prod });
    if (!r.ok) return setErr(r.error);
    toast(initial ? 'Product saved' : 'Product added');
    onDone();
  };
  return (
    <div className="form">
      <Field label="Name"><input value={p.name} onChange={set('name')} autoFocus={!initial} /></Field>
      <div className="row2">
        <Field label="Selling price (₹)"><input inputMode="decimal" value={p.price} onChange={set('price')} /></Field>
        <Field label="Unit"><select value={p.unit} onChange={set('unit')}>{['kg', 'g', 'litre', 'packet', 'piece', 'dozen', 'bag', 'box'].map(u => <option key={u}>{u}</option>)}</select></Field>
      </div>
      {!initial && (
        <div className="row2">
          <Field label="Opening stock"><input inputMode="decimal" value={p.opening} onChange={set('opening')} placeholder="0" /></Field>
          <Field label="Cost per unit (₹)"><input inputMode="decimal" value={p.cost} onChange={set('cost')} placeholder="purchase price" /></Field>
        </div>
      )}
      <Field label="Alert when stock is at or below"><input inputMode="decimal" value={p.low} onChange={set('low')} /></Field>
      <Field label="Other names (comma separated)"><input value={p.aliases} onChange={set('aliases')} placeholder="e.g. cheeni, sakkarai" /></Field>
      {initial && <p className="muted small">Stock changes are recorded as adjustments from the product’s stock panel, so the history stays traceable.</p>}
      {err && <p className="err" role="alert">{err}</p>}
      <div className="actions">
        {initial && <button className="btn ghost danger" onClick={() => { if (!confirm(`Delete ${initial.name}?`)) return; const r = apply({ t: 'delProduct', id: initial.id }); if (r.ok) { toast('Deleted'); onDone(); } else setErr(r.error); }}><Trash2 size={18} /> Delete</button>}
        <button className="btn primary" onClick={save}>Save</button>
      </div>
    </div>
  );
}

function AdjustForm({ product, onDone }: { product: Product; onDone: () => void }) {
  const { derived, apply } = useStore();
  const cur = derived.stock.get(product.id)?.stock ?? 0;
  const [count, setCount] = useState(String(cur));
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const delta = round2((parseFloat(count) || 0) - cur);
  const save = () => {
    if (!reason.trim()) return setErr('Give a reason, e.g. "physical count" or "damaged".');
    if (!delta) return setErr('The counted stock is the same as the current stock.');
    const r = apply({ t: 'addBatch', txns: [{ id: uid(), type: 'adjustment', amount: 0, productId: product.id, qty: delta, note: reason.trim(), at: Date.now(), via: 'manual' }] });
    if (!r.ok) return setErr(r.error);
    toast(`Stock adjusted ${delta > 0 ? '+' : ''}${qtyStr(delta)} ${product.unit}`);
    onDone();
  };
  return (
    <div className="form">
      <p className="muted">Current stock from records: <b>{qtyStr(cur)} {product.unit}</b></p>
      <Field label={`Actual stock now (${product.unit})`}><input inputMode="decimal" className="big" value={count} onChange={e => setCount(e.target.value)} /></Field>
      <p className="muted small">Adjustment: <b>{delta > 0 ? '+' : ''}{qtyStr(delta)} {product.unit}</b></p>
      <Field label="Reason"><input value={reason} onChange={e => setReason(e.target.value)} placeholder="physical count, damaged, expired, returned…" /></Field>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="actions"><button className="btn primary" onClick={save}>Record adjustment</button></div>
    </div>
  );
}

export function Stock() {
  const { s, derived, apply } = useStore();
  const [q, setQ] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [open, setOpen] = useState<Product | null>(null);
  const [mode, setMode] = useState<'moves' | 'edit' | 'adjust'>('moves');
  const [adding, setAdding] = useState(false);
  const info = (p: Product) => derived.stock.get(p.id) ?? { stock: 0, avgCost: 0, purchased: 0, sold: 0, adjusted: 0 };
  const list = s.products.filter(p => p.name.toLowerCase().includes(q.toLowerCase()) && (!onlyLow || info(p).stock <= p.low));
  const value = s.products.reduce((a, p) => a + Math.max(0, info(p).stock) * info(p).avgCost, 0);
  const lowCount = s.products.filter(p => info(p).stock <= p.low).length;
  const quick = (p: Product, by: number) => {
    const r = apply({ t: 'addBatch', txns: [{ id: uid(), type: 'adjustment', amount: 0, productId: p.id, qty: by, note: by > 0 ? 'Quick count +1' : 'Quick count −1', at: Date.now(), via: 'manual' }] });
    if (!r.ok) toast(r.error);
  };
  const live = open ? s.products.find(p => p.id === open.id) ?? null : null;

  return (
    <div className="screen">
      <header className="top"><h1>Stock</h1><button className="btn primary sm" onClick={() => setAdding(true)}><Plus size={16} /> Product</button></header>
      <section className="summary-strip"><small>Stock value at average cost</small><b>{inr(value)}</b><small>{s.products.length} products · {lowCount} low</small></section>
      <div className="search"><Search size={18} /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search products" aria-label="Search products" /></div>
      <div className="chips"><button className={!onlyLow ? 'on' : ''} onClick={() => setOnlyLow(false)}>All</button><button className={onlyLow ? 'on' : ''} onClick={() => setOnlyLow(true)}>Low stock</button></div>
      <section className="card">
        {list.length === 0 && <Empty icon={<Package />} title="No products" />}
        {list.map(p => {
          const i = info(p);
          const isLow = i.stock <= p.low;
          return (
            <div key={p.id} className="prod-row" data-testid={`stock-${p.name}`}>
              <button className="prod-main" onClick={() => { setOpen(p); setMode('moves'); }}>
                <strong>{p.name} {i.stock < 0 ? <span className="chip tone-orange">Oversold</span> : isLow && <span className="chip tone-orange">Low</span>}</strong>
                <small>Sell {inr(p.price)} · Avg cost {inr(i.avgCost)} / {p.unit}</small>
                <small className="moves">In {qtyStr(i.purchased)} · Out {qtyStr(i.sold)}{i.adjusted ? ` · Adj ${i.adjusted > 0 ? '+' : ''}${qtyStr(i.adjusted)}` : ''}</small>
              </button>
              <div className="stepper">
                <button onClick={() => quick(p, -1)} aria-label={`Decrease ${p.name}`}><Minus size={16} /></button>
                <span data-testid="qty" className={i.stock < 0 ? 'tone-orange' : ''}>{qtyStr(i.stock)}<small>{p.unit}</small></span>
                <button onClick={() => quick(p, 1)} aria-label={`Increase ${p.name}`}><Plus size={16} /></button>
              </div>
            </div>
          );
        })}
      </section>
      <Sheet open={!!live} onClose={() => setOpen(null)} title={live?.name ?? ''}>
        {live && (
          <>
            <div className="seg" role="tablist">
              <button className={mode === 'moves' ? 'on' : ''} onClick={() => setMode('moves')}>Movements</button>
              <button className={mode === 'adjust' ? 'on' : ''} onClick={() => setMode('adjust')}>Adjust stock</button>
              <button className={mode === 'edit' ? 'on' : ''} onClick={() => setMode('edit')}>Details</button>
            </div>
            {mode === 'moves' && <Movements p={live} />}
            {mode === 'adjust' && <AdjustForm product={live} onDone={() => setMode('moves')} />}
            {mode === 'edit' && <ProductForm initial={live} onDone={() => setOpen(null)} />}
          </>
        )}
      </Sheet>
      <Sheet open={adding} onClose={() => setAdding(false)} title="New product">{adding && <ProductForm onDone={() => setAdding(false)} />}</Sheet>
    </div>
  );
}

function Movements({ p }: { p: Product }) {
  const { s, derived } = useStore();
  const i = derived.stock.get(p.id)!;
  const moves = s.txns.filter(t => t.productId === p.id && t.qty).sort((a, b) => b.at - a.at);
  return (
    <div>
      <dl className="detail">
        <div><dt>Opening stock</dt><dd>{qtyStr(p.openingStock)} {p.unit}</dd></div>
        <div><dt>Purchased</dt><dd>+{qtyStr(i.purchased)}</dd></div>
        <div><dt>Sold</dt><dd>−{qtyStr(i.sold)}</dd></div>
        <div><dt>Adjustments</dt><dd>{i.adjusted > 0 ? '+' : ''}{qtyStr(i.adjusted)}</dd></div>
        <div><dt><b>Current stock</b></dt><dd><b>{qtyStr(i.stock)} {p.unit}</b></dd></div>
      </dl>
      {moves.length ? moves.map(t => <TxnRow key={t.id} t={t} />) : <Empty icon={<Package />} title="No movements yet" />}
    </div>
  );
}

/* ---------------- REPORTS ---------------- */
export function Reports() {
  const { s, derived } = useStore();
  const [days, setDays] = useState(7);
  const from = startOfDay(Date.now()) - (days - 1) * DAY, to = startOfDay(Date.now()) + DAY;
  const sum = useMemo(() => summarize(s.txns, derived, from, to), [s.txns, derived, from, to]);
  const series = useMemo(() => Array.from({ length: days }, (_, i) => {
    const day = from + i * DAY;
    const r = daySummary(s.txns, derived, day);
    return { label: new Date(day).toLocaleDateString('en-IN', days > 7 ? { day: 'numeric' } : { weekday: 'short' }), Sales: r.sales, Expenses: r.expenses, Purchases: r.purchases };
  }), [s.txns, derived, days, from]);
  const receivable = s.parties.filter(p => p.kind === 'customer').reduce((a, p) => a + Math.max(0, partyBalance(s.txns, p)), 0);
  const payable = s.parties.filter(p => p.kind === 'supplier').reduce((a, p) => a + Math.max(0, partyBalance(s.txns, p)), 0);
  const oversold = s.products.filter(p => (derived.stock.get(p.id)?.stock ?? 0) < 0);
  const stockValue = s.products.reduce((a, p) => { const i = derived.stock.get(p.id)!; return a + Math.max(0, i.stock) * i.avgCost; }, 0);
  const top = useMemo(() => {
    const m = new Map<string, { amt: number; qty: number; gp: number }>();
    s.txns.filter(t => t.type === 'sale' && t.productId && t.at >= from && t.at < to).forEach(t => {
      const r = m.get(t.productId!) ?? { amt: 0, qty: 0, gp: 0 };
      r.amt += t.amount; r.qty += t.qty ?? 0; r.gp += t.amount - (derived.cogs.get(t.id) ?? 0);
      m.set(t.productId!, r);
    });
    return [...m].map(([id, v]) => ({ p: s.products.find(p => p.id === id)!, ...v })).filter(x => x.p).sort((a, b) => b.amt - a.amt).slice(0, 5);
  }, [s, derived, from, to]);

  return (
    <div className="screen">
      <header className="top"><h1>Reports</h1><button className="btn primary sm" onClick={() => exportExcel(s, derived, days)}><Download size={16} /> Excel</button></header>
      <div className="chips">{[1, 7, 30].map(n => <button key={n} className={days === n ? 'on' : ''} onClick={() => setDays(n)}>{n === 1 ? 'Today' : `${n} days`}</button>)}</div>

      <section className="card pnl" data-testid="pnl">
        <div className="card-head"><h2>Profit &amp; loss</h2></div>
        <dl>
          <dt>Sales (cash)</dt><dd>{inr(sum.cashSales)}</dd>
          <dt>Sales (udhaar)</dt><dd>{inr(sum.creditSales)}</dd>
          <dt className="strong">Total sales</dt><dd className="strong" data-testid="pnl-sales">{inr(sum.sales)}</dd>
          <dt>Cost of goods sold</dt><dd data-testid="pnl-cogs">−{inr(sum.cogs)}</dd>
          <dt className="strong">Gross profit</dt><dd className="strong" data-testid="pnl-gross">{inr(sum.gross)}</dd>
          <dt>Expenses</dt><dd data-testid="pnl-expenses">−{inr(sum.expenses)}</dd>
          <dt className="strong total">Net operating profit</dt><dd className={`strong total ${sum.net < 0 ? 'tone-orange' : 'tone-cobalt'}`} data-testid="pnl-net">{inr(sum.net)}</dd>
        </dl>
        <p className="muted small pad-x">Cost of goods uses the weighted-average purchase cost at the time of each sale. Stock purchases are not expenses; they become cost of goods when sold.</p>
      </section>

      <section className="tiles two">
        <div className="tile"><small>Purchases</small><b data-testid="pnl-purchases">{inr(sum.purchases)}</b></div>
        <div className="tile"><small>Stock value (at cost)</small><b>{inr(stockValue)}</b></div>
        <div className="tile"><small>Customers owe you</small><b className="tone-orange">{inr(receivable)}</b></div>
        <div className="tile"><small>You owe suppliers</small><b>{inr(payable)}</b></div>
        <div className="tile"><small>Payments received</small><b>{inr(sum.paymentsIn)}</b></div>
        <div className="tile"><small>Paid to suppliers</small><b>{inr(sum.paymentsOut)}</b></div>
      </section>
      {oversold.length > 0 && <p className="msg warn">Oversold: {oversold.map(p => p.name).join(', ')}. Stock value excludes these until purchases are recorded.</p>}

      {days > 1 && (
        <section className="card chart">
          <div className="card-head"><h2>Daily sales and expenses</h2></div>
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={series} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--line)" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} interval={days > 14 ? 4 : 0} />
              <YAxis tickLine={false} axisLine={false} fontSize={11} width={40} tickFormatter={(v: number) => (v >= 1000 ? `${round2(v / 1000)}k` : String(v))} />
              <Tooltip formatter={(v: number) => inr(v)} contentStyle={{ borderRadius: 10, border: '1px solid var(--line)', fontSize: 12 }} />
              <Bar dataKey="Sales" fill="var(--cobalt)" radius={[4, 4, 0, 0]} />
              <Bar dataKey="Expenses" fill="var(--orange)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </section>
      )}

      <section className="card">
        <div className="card-head"><h2>Top products</h2></div>
        {top.length === 0 ? <Empty icon={<Package />} title="No product sales in this period" /> : (
          <table className="table">
            <thead><tr><th>Product</th><th>Qty</th><th>Sales</th><th>Gross profit</th></tr></thead>
            <tbody>{top.map(t => <tr key={t.p.id}><td>{t.p.name}</td><td>{qtyStr(t.qty)} {t.p.unit}</td><td>{inr(t.amt)}</td><td>{inr(t.gp)}</td></tr>)}</tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function exportExcel(s: State, derived: ReturnType<typeof useStore>['derived'], days: number) {
  const wb = XLSX.utils.book_new();
  const pn = (id?: string) => s.products.find(p => p.id === id)?.name ?? '';
  const party = (id?: string) => s.parties.find(p => p.id === id);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([...s.txns].sort((a, b) => b.at - a.at).map(t => ({
    Date: new Date(t.at).toLocaleString('en-IN'), Type: TYPE_META[t.type].label, Product: pn(t.productId), Qty: t.qty ?? '', Rate: t.rate ?? '', Amount: t.amount,
    'Cost of goods': derived.cogs.get(t.id) ?? '', Party: party(t.partyId)?.name ?? '', 'Party type': party(t.partyId)?.kind ?? '', Payment: statusOf(t) ?? '', Method: t.method ?? '',
    Category: t.category ?? '', Note: t.note, Source: t.via,
  }))), 'Records');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(s.products.map(p => { const i = derived.stock.get(p.id)!; return { Product: p.name, Unit: p.unit, 'Selling price': p.price, 'Avg cost': i.avgCost, 'Opening stock': p.openingStock, Purchased: i.purchased, Sold: i.sold, Adjusted: i.adjusted, 'Current stock': i.stock, 'Value at cost': round2(Math.max(0, i.stock) * i.avgCost) }; })), 'Stock');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(s.parties.map(p => ({ Name: p.name, Type: p.kind, Phone: p.phone, Balance: partyBalance(s.txns, p), Meaning: p.kind === 'customer' ? 'they owe you' : 'you owe them' }))), 'Khata');
  const from = startOfDay(Date.now()) - (days - 1) * DAY;
  const rows = Array.from({ length: days }, (_, i) => { const r = daySummary(s.txns, derived, from + i * DAY); return { Day: new Date(from + i * DAY).toLocaleDateString('en-IN'), Sales: r.sales, 'Cost of goods': r.cogs, 'Gross profit': r.gross, Expenses: r.expenses, 'Net operating profit': r.net, Purchases: r.purchases }; });
  const t = summarize(s.txns, derived, from, startOfDay(Date.now()) + DAY);
  rows.push({ Day: 'TOTAL', Sales: t.sales, 'Cost of goods': t.cogs, 'Gross profit': t.gross, Expenses: t.expenses, 'Net operating profit': t.net, Purchases: t.purchases });
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), `P&L ${days === 1 ? 'today' : `${days} days`}`);
  XLSX.writeFile(wb, `BOLI-${new Date().toISOString().slice(0, 10)}.xlsx`);
  toast('Excel report downloaded');
}

/* ---------------- SETTINGS ---------------- */
export function Settings({ back, go }: { back: () => void; go: (t: Tab) => void }) {
  const { s, apply } = useStore();
  const [name, setName] = useState(s.settings.shopName);
  const file = useRef<HTMLInputElement>(null);
  const exportBackup = () => {
    const blob = new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `BOLI-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast('Backup downloaded');
  };
  const importBackup = async (f: File) => {
    try {
      const data = JSON.parse(await f.text());
      if (!confirm(`Replace all data on this device with the backup "${f.name}"? Export a backup of the current data first if you need it.`)) return;
      const r = apply({ t: 'replace', state: data });
      toast(r.ok ? 'Backup restored' : r.error);
    } catch { toast('That file could not be read as a BOLI backup.'); }
  };
  return (
    <div className="screen">
      <header className="top"><button className="icon-btn" onClick={back} aria-label="Back"><ChevronLeft size={20} /></button><h1 className="grow">Profile &amp; settings</h1></header>
      <section className="profile" aria-label="Shop profile">
        <span className="avatar lg">{s.settings.shopName.slice(0, 1).toUpperCase()}</span>
        <div><strong>{s.settings.shopName}</strong><small>{s.products.length} products · {s.parties.filter(p => p.kind === 'customer').length} customers · {s.parties.filter(p => p.kind === 'supplier').length} suppliers</small></div>
      </section>
      <button className="row-link discover" onClick={() => go('discover')} data-testid="discover-link"><Sparkle /><span><strong>Discover BOLI</strong><small>What BOLI is, how it works and where it is going</small></span><ChevronRight size={18} /></button>
      <section className="card form pad">
        <Field label="Shop name"><input value={name} onChange={e => setName(e.target.value)} onBlur={() => name.trim() && apply({ t: 'settings', s: { shopName: name.trim() } })} /></Field>
        <Field label="Speech language">
          <select value={s.settings.lang} onChange={e => apply({ t: 'settings', s: { lang: e.target.value as State['settings']['lang'] } })}>
            <option value="en-IN">English (India)</option><option value="hi-IN">हिन्दी — Hindi</option><option value="ta-IN">தமிழ் — Tamil</option>
          </select>
        </Field>
        <label className="toggle"><input type="checkbox" checked={s.settings.speak} onChange={e => apply({ t: 'settings', s: { speak: e.target.checked } })} /><span>Read answers aloud</span></label>
      </section>
      <VoiceServices />
      <button className="row-link" onClick={() => go('vocab')}><BookA size={18} /><span><strong>Shop vocabulary</strong><small>{s.vocab.length} local names and phrases</small></span><ChevronRight size={18} /></button>
      <section className="card form pad">
        <h2 className="h2">Your data</h2>
        <p className="muted small">BOLI keeps everything in this browser on this device (key “{STORAGE_KEY}”). It is not synced to the cloud. Clearing browser data or using another phone will not show these records — download a backup regularly.</p>
        <div className="row2">
          <button className="btn ghost" onClick={exportBackup}><Download size={16} /> Backup</button>
          <button className="btn ghost" onClick={() => file.current?.click()}><Upload size={16} /> Restore</button>
        </div>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={e => { const f = e.target.files?.[0]; if (f) importBackup(f); e.target.value = ''; }} />
        <button className="btn ghost danger" onClick={() => { if (confirm('Replace everything with sample data? Download a backup first if you need your records.')) { apply({ t: 'replace', state: sampleState() }); setName(sampleState().settings.shopName); toast('Sample data loaded'); } }}>Load sample data</button>
      </section>
    </div>
  );
}
/** BOLI mark used for the Discover entry (simple, no decoration). */
function Sparkle() {
  return <span className="discover-mark" aria-hidden><Mic size={16} /></span>;
}

/** Shows which voice services this browser really provides. No keys are needed; nothing is faked. */
function VoiceServices() {
  const rec = !!getRecognitionCtor();
  const tts = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const [voices, setVoices] = useState(() => (tts ? window.speechSynthesis.getVoices() : []));
  useEffect(() => {
    if (!tts) return;
    const upd = () => setVoices(window.speechSynthesis.getVoices());
    window.speechSynthesis.addEventListener?.('voiceschanged', upd);
    return () => window.speechSynthesis.removeEventListener?.('voiceschanged', upd);
  }, [tts]);
  const indian = voices.filter(v => /-IN$/i.test(v.lang)).map(v => v.lang);
  const secure = typeof window !== 'undefined' && window.isSecureContext;
  const rows: [string, string, boolean][] = [
    ['Speech recognition', rec ? (secure ? 'Browser Web Speech API — available (Chrome/Edge send audio to their online speech service)' : 'Needs HTTPS or localhost to use the microphone') : 'Not available in this browser — use Chrome or Edge, or type', rec && secure],
    ['Voice replies', tts ? `Browser speech synthesis — ${voices.length} voice${voices.length === 1 ? '' : 's'}${indian.length ? ` (Indian: ${[...new Set(indian)].join(', ')})` : ''}` : 'Not available — replies are shown as text', tts],
    ['AI / LLM provider', 'None used — BOLI understands commands on this device. No API key needed.', true],
  ];
  return (
    <section className="card pad" data-testid="voice-services">
      <h2 className="h2">Voice services</h2>
      <dl className="detail">{rows.map(([k, v, ok]) => <div key={k}><dt>{k}</dt><dd className={ok ? '' : 'tone-orange'} style={{ fontWeight: 500, maxWidth: '65%' }}>{v}</dd></div>)}</dl>
    </section>
  );
}

/* ---------------- SHOP VOCABULARY ---------------- */
function VocabForm({ initial, onDone }: { initial?: VocabEntry; onDone: () => void }) {
  const { s, apply } = useStore();
  const [heard, setHeard] = useState(initial?.heard ?? '');
  const [kind, setKind] = useState<VocabEntry['kind']>(initial?.kind ?? 'product');
  const [targetId, setTargetId] = useState(initial?.targetId ?? '');
  const [text, setText] = useState(initial?.text ?? '');
  const [err, setErr] = useState('');
  const targets = kind === 'product' ? s.products.map(p => ({ id: p.id, name: p.name })) : s.parties.filter(p => p.kind === kind).map(p => ({ id: p.id, name: p.name }));
  const save = () => {
    const r = apply({ t: 'upsertVocab', v: { id: initial?.id ?? uid(), heard, kind, ...(kind === 'phrase' ? { text } : { targetId }) } });
    if (!r.ok) return setErr(r.error);
    toast('Saved');
    onDone();
  };
  return (
    <div className="form">
      <Field label="When I say / it hears"><input value={heard} onChange={e => setHeard(e.target.value)} placeholder='e.g. "ponni", "kumar anna"' autoFocus /></Field>
      <div className="seg wrap">
        {(['product', 'customer', 'supplier', 'phrase'] as const).map(k => <button key={k} className={kind === k ? 'on' : ''} onClick={() => { setKind(k); setTargetId(''); }}>{k[0].toUpperCase() + k.slice(1)}</button>)}
      </div>
      {kind === 'phrase'
        ? <Field label="It means"><input value={text} onChange={e => setText(e.target.value)} placeholder='e.g. "transport" for "vandi kooli"' /></Field>
        : <Field label="It means"><select value={targetId} onChange={e => setTargetId(e.target.value)}><option value="">Choose…</option>{targets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>}
      <p className="muted small">BOLI replaces these words in the transcript before understanding it. The browser’s speech engine itself does not learn new pronunciations — add the spelling it actually writes.</p>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="actions">
        {initial && <button className="btn ghost danger" onClick={() => { apply({ t: 'delVocab', id: initial.id }); toast('Removed'); onDone(); }}><Trash2 size={18} /> Delete</button>}
        <button className="btn primary" onClick={save}>Save</button>
      </div>
    </div>
  );
}

export function Vocabulary({ back }: { back: () => void }) {
  const { s } = useStore();
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<VocabEntry | null>(null);
  const [adding, setAdding] = useState(false);
  const meaning = (v: VocabEntry) => v.kind === 'phrase' ? v.text : v.kind === 'product' ? s.products.find(p => p.id === v.targetId)?.name : s.parties.find(p => p.id === v.targetId)?.name;
  const list = s.vocab.filter(v => `${v.heard} ${meaning(v)}`.toLowerCase().includes(q.toLowerCase()));
  const productAliases = s.products.filter(p => p.aliases.length);
  return (
    <div className="screen">
      <header className="top">
        <button className="icon-btn" onClick={back} aria-label="Back"><ChevronLeft size={20} /></button>
        <h1 className="grow">Shop vocabulary</h1>
        <button className="btn primary sm" onClick={() => setAdding(true)}><Plus size={16} /> Add</button>
      </header>
      <p className="muted">Teach BOLI the names you use: local product names, how people are called, and common phrases.</p>
      <div className="search"><Search size={18} /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search vocabulary" aria-label="Search vocabulary" /></div>
      <section className="card">
        {list.length === 0 && <Empty icon={<BookA />} title="No entries" hint='Example: "Kumar anna" → supplier Kumar.' />}
        {list.map(v => (
          <button key={v.id} className="cust-row" onClick={() => setEdit(v)} data-testid="vocab-row">
            <span className="txn-main"><strong>“{v.heard}”</strong><small>{v.kind} → {meaning(v) ?? 'missing'}</small></span>
            <ChevronRight size={16} />
          </button>
        ))}
      </section>
      {productAliases.length > 0 && (
        <section className="card pad">
          <h2 className="h2">Product other-names</h2>
          <p className="muted small">Set on each product in Stock → Details.</p>
          {productAliases.map(p => <p key={p.id} className="small"><b>{p.name}</b>: {p.aliases.join(', ')}</p>)}
        </section>
      )}
      <Sheet open={!!edit} onClose={() => setEdit(null)} title="Edit entry">{edit && <VocabForm initial={edit} onDone={() => setEdit(null)} />}</Sheet>
      <Sheet open={adding} onClose={() => setAdding(false)} title="New vocabulary entry">{adding && <VocabForm onDone={() => setAdding(false)} />}</Sheet>
    </div>
  );
}
