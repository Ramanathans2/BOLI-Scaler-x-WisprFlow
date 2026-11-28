import { useMemo } from 'react';
import { AlertTriangle, Check, Info, Trash2, X } from 'lucide-react';
import { draftIssues, describeDraft, fillTotals, unitOf, type Draft, type DraftType } from './parser';
import { EXPENSE_CATEGORIES, inr, qtyStr, TYPE_META, useStore, type ExpenseCategory, type PayMethod } from './store';
import { toLocalInput } from './ui';

const TYPES: DraftType[] = ['sale', 'purchase', 'expense', 'payment_in', 'payment_out'];
const UNITS = ['kg', 'g', 'litre', 'packet', 'piece', 'dozen', 'bag', 'box'];

/** Pending items, editable by touch. The voice engine owns the drafts; this only displays and edits them.
 *  Confirming / cancelling goes through the same engine as the spoken "confirm" / "cancel". */
export function Review({ drafts, transcript, duplicate, onChange, onConfirm, onCancel }: {
  drafts: Draft[]; transcript: string; duplicate?: boolean;
  onChange: (d: Draft[]) => void; onConfirm: () => void; onCancel: () => void;
}) {
  const { s, derived } = useStore();
  const issues = useMemo(() => draftIssues(drafts, s, derived), [drafts, s, derived]);
  const blocking = issues.filter(i => i.level === 'block').length;

  const update = (key: string, patch: Partial<Draft>, recompute?: 'fromRate' | 'fromAmount') => onChange(drafts.map(d => {
    if (d.key !== key) return d;
    const n = { ...d, ...patch };
    if (recompute === 'fromRate') { n.amount = undefined; fillTotals(n); }
    if (recompute === 'fromAmount') { n.rate = undefined; fillTotals(n); }
    return n;
  }));

  const sum = drafts.reduce((a, d) => {
    const v = d.amount ?? 0;
    if (d.type === 'sale') a.sales += v; else if (d.type === 'purchase') a.purchases += v; else if (d.type === 'expense') a.expenses += v;
    else if (d.type === 'payment_in') a.inn += v; else a.out += v;
    if (d.productId && d.qty && (d.type === 'sale' || d.type === 'purchase')) a.moves.set(d.productId, (a.moves.get(d.productId) ?? 0) + (d.type === 'sale' ? -d.qty : d.qty));
    return a;
  }, { sales: 0, purchases: 0, expenses: 0, inn: 0, out: 0, moves: new Map<string, number>() });

  return (
    <div className="review" data-testid="review">
      <div className="review-head">
        <div>
          <p className="eyebrow">Waiting for your confirmation</p>
          <h2>{drafts.length} item{drafts.length === 1 ? '' : 's'} to save</h2>
        </div>
        <button className="btn ghost sm" onClick={onCancel}><X size={16} /> Cancel</button>
      </div>
      <p className="review-said">“{transcript}”</p>

      <div className="review-summary" data-testid="batch-summary">
        {sum.purchases > 0 && <span>Purchases <b>{inr(sum.purchases)}</b></span>}
        {sum.sales > 0 && <span>Sales <b>{inr(sum.sales)}</b></span>}
        {sum.expenses > 0 && <span>Expenses <b>{inr(sum.expenses)}</b></span>}
        {sum.inn > 0 && <span>Received <b>{inr(sum.inn)}</b></span>}
        {sum.out > 0 && <span>Paid out <b>{inr(sum.out)}</b></span>}
        {[...sum.moves].map(([id, q]) => { const p = s.products.find(x => x.id === id)!; return <span key={id}>{p.name} stock <b>{q > 0 ? '+' : ''}{qtyStr(q)} {p.unit}</b></span>; })}
      </div>

      {drafts.map((d, i) => (
        <DraftCard key={d.key} n={i + 1} d={d} issues={issues.filter(x => x.key === d.key)} update={update} remove={() => onChange(drafts.filter(x => x.key !== d.key))} />
      ))}

      {duplicate && <p className="msg warn">This matches a batch you saved a moment ago. Say “save again” to record it twice, or cancel.</p>}
      <div className="review-actions">
        <button className="btn primary block" onClick={onConfirm} disabled={!drafts.length || blocking > 0} data-testid="confirm-all">
          <Check size={18} /> {blocking ? `Resolve ${blocking} issue${blocking > 1 ? 's' : ''} to save` : duplicate ? 'Save again' : `Confirm & save ${drafts.length}`}
        </button>
        <p className="muted center small">Say “confirm” or tap. Say “actually, make it 6 kilos” to correct. Nothing is saved until you confirm.</p>
      </div>
    </div>
  );
}

/** Apply an edit the same way the review cards do (rate ↔ total kept consistent). */
export function patchDraft(d: Draft, patch: Partial<Draft>, recompute?: 'fromRate' | 'fromAmount'): Draft {
  const n = { ...d, ...patch };
  if (recompute === 'fromRate') { n.amount = undefined; fillTotals(n); }
  if (recompute === 'fromAmount') { n.rate = undefined; fillTotals(n); }
  return n;
}

export function DraftCard({ n, d, issues, update, remove }: { n: number; d: Draft; issues: ReturnType<typeof draftIssues>; update: (k: string, p: Partial<Draft>, r?: 'fromRate' | 'fromAmount') => void; remove: () => void }) {
  const { s } = useStore();
  const goods = d.type === 'sale' || d.type === 'purchase';
  const wantKind = d.type === 'sale' || d.type === 'payment_in' ? 'customer' : 'supplier';
  const parties = s.parties.filter(p => p.kind === wantKind);
  const u = unitOf(d, s);
  const num = (v: string) => (v.trim() === '' ? undefined : parseFloat(v));
  const has = (f: string) => issues.some(i => i.field === f && i.level === 'block');

  return (
    <article className={`draft ${issues.some(i => i.level === 'block') ? 'blocked' : ''}`} data-testid="draft">
      <header>
        <span className="draft-n">{n}</span>
        <select className={`type-pill tone-${TYPE_META[d.type].tone}`} value={d.type} aria-label="Transaction type"
          onChange={e => update(d.key, { type: e.target.value as DraftType, partyId: undefined })}>
          {TYPES.map(t => <option key={t} value={t}>{TYPE_META[t].label}</option>)}
        </select>
        <span className="draft-desc">{describeDraft(d, s)}</span>
        <button className="icon-btn sm" onClick={remove} aria-label={`Remove item ${n}`}><Trash2 size={16} /></button>
      </header>

      <div className="draft-grid">
        {goods && (
          <label className={`f wide ${has('product') ? 'bad' : ''}`}><span>Product</span>
            <select value={d.productId ?? (d.newProductUnit ? '__new' : '')} onChange={e => {
              const v = e.target.value;
              if (v === '__new') update(d.key, { productId: undefined, newProductUnit: 'kg' });
              else { const p = s.products.find(x => x.id === v); update(d.key, { productId: v || undefined, newProductUnit: undefined, productFromContext: false, ...(d.rateFromCatalog && p ? { rate: p.price, amount: undefined } : {}) }, d.rateFromCatalog ? 'fromRate' : undefined); }
            }}>
              <option value="">{d.productGuess ? `“${d.productGuess}” — choose…` : '— no product —'}</option>
              {d.productGuess && <option value="__new">+ Add “{d.productGuess}” as new product</option>}
              {s.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        {goods && d.newProductUnit && (
          <label className="f"><span>Unit</span>
            <select value={d.newProductUnit} onChange={e => update(d.key, { newProductUnit: e.target.value })}>{UNITS.map(x => <option key={x}>{x}</option>)}</select>
          </label>
        )}
        {goods && (
          <label className={`f ${has('qty') ? 'bad' : ''}`}><span>Qty ({u})</span>
            <input inputMode="decimal" value={d.qty ?? ''} onChange={e => update(d.key, { qty: num(e.target.value) }, d.rate !== undefined ? 'fromRate' : 'fromAmount')} />
          </label>
        )}
        {goods && (
          <label className={`f ${has('rate') ? 'bad' : ''}`}><span>Rate (₹/{u})</span>
            <input inputMode="decimal" value={d.rate ?? ''} onChange={e => update(d.key, { rate: num(e.target.value), rateFromCatalog: false, ambiguousMoney: undefined }, 'fromRate')} />
          </label>
        )}
        <label className={`f ${has('amount') ? 'bad' : ''}`}><span>{goods ? 'Total (₹)' : 'Amount (₹)'}</span>
          <input inputMode="decimal" value={d.amount ?? ''} onChange={e => update(d.key, { amount: num(e.target.value), ambiguousMoney: undefined, rateFromCatalog: false }, goods ? 'fromAmount' : undefined)} />
        </label>
        {d.type === 'expense' ? (
          <label className="f"><span>Category</span>
            <select value={d.category} onChange={e => update(d.key, { category: e.target.value as ExpenseCategory })}>{EXPENSE_CATEGORIES.map(c => <option key={c}>{c}</option>)}</select>
          </label>
        ) : (
          <label className={`f wide ${has('party') ? 'bad' : ''}`}><span>{wantKind === 'customer' ? 'Customer' : 'Supplier'}</span>
            <select value={d.partyId ?? (d.partyName ? '__new' : '')} onChange={e => {
              const v = e.target.value;
              if (v === '__type') { const name = prompt(`New ${wantKind} name`); if (name?.trim()) update(d.key, { partyId: undefined, partyName: name.trim(), partyFromContext: false }); }
              else if (v !== '__new') update(d.key, { partyId: v || undefined, partyName: undefined, partyFromContext: false });
            }}>
              <option value="">— none —</option>
              {d.partyName && <option value="__new">New: {d.partyName}</option>}
              {parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              <option value="__type">+ Another name…</option>
            </select>
          </label>
        )}
        {goods && (
          <div className="f wide"><span>Payment</span>
            <div className="seg sm">
              <button className={d.paid && d.paidSaid ? 'on' : ''} onClick={() => update(d.key, { paid: true, paidSaid: true })}>Paid now</button>
              <button className={!d.paid ? 'on' : ''} onClick={() => update(d.key, { paid: false, paidSaid: true, method: undefined })}>{d.type === 'sale' ? 'Udhaar (credit)' : 'On credit'}</button>
              {d.paid && !d.paidSaid && <span className="seg-note">Not specified</span>}
            </div>
          </div>
        )}
        {(d.paid || !goods) && d.type !== 'expense' && (
          <label className="f"><span>Method</span>
            <select value={d.method ?? ''} onChange={e => update(d.key, { method: (e.target.value || undefined) as PayMethod | undefined })}>
              <option value="">Not said</option><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="bank">Bank</option>
            </select>
          </label>
        )}
        <label className="f wide"><span>Date & time</span>
          <input type="datetime-local" value={toLocalInput(d.at)} onChange={e => { const t = new Date(e.target.value).getTime(); if (Number.isFinite(t)) update(d.key, { at: t, dateNote: undefined }); }} />
        </label>
      </div>

      {d.ambiguousMoney !== undefined && d.qty && (
        <div className="choose" role="group" aria-label="Price per unit or total">
          <button className="btn ghost sm" onClick={() => update(d.key, { rate: d.ambiguousMoney, ambiguousMoney: undefined }, 'fromRate')}>₹{d.ambiguousMoney} per {u} (= {inr(d.ambiguousMoney * d.qty)})</button>
          <button className="btn ghost sm" onClick={() => update(d.key, { amount: d.ambiguousMoney, ambiguousMoney: undefined }, 'fromAmount')}>₹{d.ambiguousMoney} total</button>
        </div>
      )}
      {issues.some(i => i.field === 'oversell') && (
        <label className="toggle warn-toggle"><input type="checkbox" checked={!!d.oversellOk} onChange={e => update(d.key, { oversellOk: e.target.checked })} /> Sell anyway (stock will show as oversold)</label>
      )}
      {issues.length > 0 && (
        <ul className="issues">
          {issues.map((x, k) => <li key={k} className={x.level}>{x.level === 'block' ? <AlertTriangle size={14} /> : <Info size={14} />}{x.msg}</li>)}
        </ul>
      )}
    </article>
  );
}
