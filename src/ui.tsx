import { useEffect, useState, type ReactNode } from 'react';
import { X, Trash2, Mic } from 'lucide-react';
import { EXPENSE_CATEGORIES, TYPE_META, inr, qtyStr, round2, uid, useStore, type ExpenseCategory, type PayMethod, type Txn, type TxnType } from './store';

export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={e => e.stopPropagation()}>
        <div className="sheet-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={20} /></button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

export function Empty({ icon, title, hint }: { icon: ReactNode; title: string; hint?: string }) {
  return <div className="empty">{icon}<strong>{title}</strong>{hint && <p>{hint}</p>}</div>;
}

let toastFn: ((m: string) => void) | null = null;
export const toast = (m: string) => toastFn?.(m);
export function Toaster() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    toastFn = m => { setMsg(m); clearTimeout(timer); timer = window.setTimeout(() => setMsg(null), 2800); };
    return () => { toastFn = null; clearTimeout(timer); };
  }, []);
  return msg ? <div className="toast" role="status">{msg}</div> : null;
}

export const toLocalInput = (t: number) => { const d = new Date(t); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
export const fmtTime = (t: number) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function statusOf(t: Txn): string | null {
  if (t.type !== 'sale' && t.type !== 'purchase') return null;
  if (t.paid === false) return t.type === 'sale' ? 'Udhaar' : 'On credit';
  return t.paymentStated === false ? 'Not specified' : 'Paid';
}

export function TxnRow({ t, onClick }: { t: Txn; onClick?: () => void }) {
  const { s } = useStore();
  const meta = TYPE_META[t.type];
  const p = s.products.find(x => x.id === t.productId);
  const party = s.parties.find(x => x.id === t.partyId)?.name;
  const title = p
    ? `${t.type === 'adjustment' && (t.qty ?? 0) > 0 ? '+' : ''}${qtyStr(t.qty ?? 0)} ${p.unit} ${p.name}${t.rate !== undefined && t.type !== 'adjustment' ? ` × ${inr(t.rate)}` : ''}`
    : t.type === 'expense' ? (t.note || t.category || 'Expense') : t.note || meta.label;
  const status = statusOf(t);
  return (
    <button className="txn-row" onClick={onClick} data-testid="txn-row">
      <span className={`dot tone-${meta.tone}`} />
      <span className="txn-main">
        <strong>{title}</strong>
        <small>
          {meta.label}{t.type === 'expense' && t.category ? ` · ${t.category}` : ''}{party ? ` · ${party}` : ''}
          {status && <> · <em className={status === 'Paid' || status === 'Not specified' ? '' : 'due'}>{status}</em></>} · {fmtTime(t.at)}
          {t.via === 'voice' && <Mic size={11} className="via" aria-label="by voice" />}
        </small>
      </span>
      <span className={`amt tone-${meta.tone}`}>{t.type === 'adjustment' ? '' : `${meta.sign}${inr(t.amount)}`}</span>
    </button>
  );
}

const FORM_TYPES: TxnType[] = ['sale', 'purchase', 'expense', 'payment_in', 'payment_out'];

/** Manual entry / edit form for every transaction type except stock adjustments (done from Stock). */
export function TxnForm({ initial, presetType, presetParty, onDone }: { initial?: Txn; presetType?: TxnType; presetParty?: string; onDone: () => void }) {
  const { s, derived, apply } = useStore();
  const [type, setType] = useState<TxnType>(initial?.type ?? presetType ?? 'sale');
  const [productId, setProductId] = useState(initial?.productId ?? '');
  const [qty, setQty] = useState(initial?.qty !== undefined ? String(initial.qty) : '');
  const [rate, setRate] = useState(initial?.rate !== undefined ? String(initial.rate) : '');
  const [amount, setAmount] = useState(initial ? String(initial.amount) : '');
  const [partyId, setPartyId] = useState(initial?.partyId ?? presetParty ?? '');
  const [paid, setPaid] = useState(initial?.paid ?? !(presetType === 'sale' && presetParty));
  const [method, setMethod] = useState<PayMethod | ''>(initial?.method ?? '');
  const [category, setCategory] = useState<ExpenseCategory>(initial?.category ?? 'Other');
  const [note, setNote] = useState(initial?.note ?? '');
  const [at, setAt] = useState(toLocalInput(initial?.at ?? Date.now()));
  const [oversellOk, setOversellOk] = useState(false);
  const [err, setErr] = useState('');

  const isAdj = type === 'adjustment';
  const goods = type === 'sale' || type === 'purchase';
  const wantKind = type === 'sale' || type === 'payment_in' ? 'customer' : 'supplier';
  const prod = s.products.find(p => p.id === productId);

  const recalc = (q: string, r: string) => { const qq = parseFloat(q), rr = parseFloat(r); if (qq > 0 && rr >= 0) setAmount(String(round2(qq * rr))); };
  const pickProduct = (id: string) => {
    setProductId(id);
    const p = s.products.find(x => x.id === id);
    if (p) { const r = String(type === 'purchase' ? derived.stock.get(p.id)?.avgCost ?? p.openingCost : p.price); setRate(r); const q = qty || '1'; setQty(q); recalc(q, r); }
  };
  const available = prod ? (derived.stock.get(prod.id)?.stock ?? 0) + (initial?.type === 'sale' && initial.productId === prod.id ? initial.qty ?? 0 : 0) : 0;
  const oversell = type === 'sale' && prod && parseFloat(qty) > available;

  const save = () => {
    const a = parseFloat(amount);
    if (oversell && !oversellOk) return setErr(`Only ${qtyStr(available)} ${prod!.unit} in stock — tick "Sell anyway" to continue.`);
    const txn: Txn = {
      id: initial?.id ?? uid(), type, amount: isAdj ? 0 : a, via: initial?.via ?? 'manual', note: note.trim(), at: new Date(at).getTime(),
      ...(goods || isAdj ? { productId: productId || undefined, qty: productId ? parseFloat(qty) : undefined } : {}),
      ...(goods ? { rate: rate === '' ? undefined : parseFloat(rate), paid, paymentStated: true } : {}),
      ...(type !== 'expense' && !isAdj && partyId ? { partyId } : {}),
      ...(type === 'expense' ? { category } : {}),
      ...(method && (type !== 'expense') && (!goods || paid) ? { method } : {}),
      ...(initial?.batchId ? { batchId: initial.batchId } : {}),
    };
    const r = initial ? apply({ t: 'updateTxn', txn }) : apply({ t: 'addBatch', txns: [txn] });
    if (!r.ok) return setErr(r.error);
    toast(initial ? 'Record updated' : `${TYPE_META[type].label} saved`);
    onDone();
  };

  return (
    <div className="form">
      {!isAdj && (
        <div className="seg wrap" role="radiogroup" aria-label="Type">
          {FORM_TYPES.map(k => <button key={k} role="radio" aria-checked={type === k} className={type === k ? 'on' : ''} onClick={() => { setType(k); setPartyId(''); }}>{TYPE_META[k].label}</button>)}
        </div>
      )}
      {(goods || isAdj) && (
        <div className="row2">
          <Field label="Product">
            <select value={productId} onChange={e => pickProduct(e.target.value)}>
              <option value="">{goods ? '— none —' : 'Choose…'}</option>
              {s.products.map(p => <option key={p.id} value={p.id}>{p.name} ({qtyStr(derived.stock.get(p.id)?.stock ?? 0)} {p.unit})</option>)}
            </select>
          </Field>
          <Field label={isAdj ? 'Change (+/−)' : `Qty${prod ? ` (${prod.unit})` : ''}`}><input inputMode="decimal" value={qty} onChange={e => { setQty(e.target.value); if (!isAdj) recalc(e.target.value, rate); }} disabled={!productId} /></Field>
        </div>
      )}
      {goods && productId && (
        <Field label={`Rate (₹ per ${prod?.unit ?? 'unit'})`}><input inputMode="decimal" value={rate} onChange={e => { setRate(e.target.value); recalc(qty, e.target.value); }} /></Field>
      )}
      {oversell && (
        <label className="toggle warn-toggle"><input type="checkbox" checked={oversellOk} onChange={e => setOversellOk(e.target.checked)} /> Only {qtyStr(available)} {prod!.unit} in stock. Sell anyway (shows as oversold)</label>
      )}
      {!isAdj && (
        <Field label={goods ? 'Total (₹)' : 'Amount (₹)'}><input inputMode="decimal" className="big" value={amount} onChange={e => { setAmount(e.target.value); const q = parseFloat(qty); if (goods && q > 0 && e.target.value) setRate(String(round2(parseFloat(e.target.value) / q))); }} placeholder="0" /></Field>
      )}
      {goods && (
        <div className="seg" role="radiogroup" aria-label="Payment">
          <button role="radio" aria-checked={paid} className={paid ? 'on' : ''} onClick={() => setPaid(true)}>Paid now</button>
          <button role="radio" aria-checked={!paid} className={!paid ? 'on' : ''} onClick={() => setPaid(false)}>{type === 'sale' ? 'Udhaar (credit)' : 'On credit'}</button>
        </div>
      )}
      {type !== 'expense' && !isAdj && (
        <Field label={`${wantKind === 'customer' ? 'Customer' : 'Supplier'}${goods && paid ? ' (optional)' : ''}`}>
          <select value={partyId} onChange={e => setPartyId(e.target.value)}>
            <option value="">— select —</option>
            {s.parties.filter(p => p.kind === wantKind).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
      )}
      {type === 'expense' && (
        <Field label="Category"><select value={category} onChange={e => setCategory(e.target.value as ExpenseCategory)}>{EXPENSE_CATEGORIES.map(c => <option key={c}>{c}</option>)}</select></Field>
      )}
      {type !== 'expense' && !isAdj && (!goods || paid) && (
        <Field label="Method"><select value={method} onChange={e => setMethod(e.target.value as PayMethod | '')}><option value="">Not specified</option><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank">Bank</option></select></Field>
      )}
      <Field label={isAdj ? 'Reason' : 'Note'}><input value={note} onChange={e => setNote(e.target.value)} placeholder={isAdj ? 'e.g. damaged, count correction' : 'Optional'} /></Field>
      <Field label="Date & time"><input type="datetime-local" value={at} onChange={e => setAt(e.target.value)} /></Field>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="actions">
        {initial && (
          <button className="btn ghost danger" onClick={() => { if (confirm('Delete this record? Stock and balances will be recalculated.')) { const r = apply({ t: 'delTxn', id: initial.id }); if (r.ok) { toast('Record deleted'); onDone(); } else setErr(r.error); } }}>
            <Trash2 size={18} /> Delete
          </button>
        )}
        <button className="btn primary" onClick={save}>{initial ? 'Save changes' : 'Save'}</button>
      </div>
      {initial && <p className="muted small">Source: {initial.via === 'voice' ? 'voice' : 'manual entry'}{initial.batchId ? ' · saved in a voice batch' : ''}</p>}
    </div>
  );
}
