import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, ChevronUp, Info, ListChecks, Sheet as SheetIcon, Trash2, X, FileSpreadsheet, Volume2 } from 'lucide-react';
import { draftIssues, type Draft, type Issue } from './parser';
import { inr, qtyStr, TYPE_META, useStore } from './store';
import { DraftCard, patchDraft } from './Review';
import { sheetTotals, type Sheet } from './assistant';

type Field = 'product' | 'qty' | 'unit' | 'rate' | 'amount' | 'party' | 'status' | 'date' | 'method';
const FIELDS: Field[] = ['product', 'qty', 'unit', 'rate', 'amount', 'party', 'status', 'date', 'method'];

/** Live, editable spreadsheet draft. Rows are drafts — nothing here is saved until confirmation. */
export function LiveSheet({ rows, tentative, sheet, listening, duplicate, onEdit, onRemove, onSay }: {
  rows: Draft[]; tentative: Set<string>; sheet: Sheet | null; listening: boolean; duplicate?: boolean;
  onEdit: (key: string, next: Draft) => void; onRemove: (key: string) => void; onSay: (text: string) => void;
}) {
  const { s, derived } = useStore();
  const issues = useMemo(() => draftIssues(rows.filter(r => !tentative.has(r.key)), s, derived), [rows, tentative, s, derived]);
  const confirmed = rows.filter(r => !tentative.has(r.key));
  const tot = sheetTotals(confirmed);
  const blocks = issues.filter(i => i.level === 'block');
  const cols = sheet?.cols ?? [];
  const [open, setOpen] = useState<string | null>(null);

  // highlight rows that just appeared and values that just changed
  const prev = useRef<Map<string, Draft>>(new Map());
  const [flash, setFlash] = useState<{ rows: Set<string>; cells: Set<string> }>({ rows: new Set(), cells: new Set() });
  useEffect(() => {
    const newRows = new Set<string>(), cells = new Set<string>();
    for (const r of confirmed) {
      const p = prev.current.get(r.key);
      if (!p) { if (prev.current.size || confirmed.length) newRows.add(r.key); continue; }
      for (const f of FIELDS) if (JSON.stringify(cellValue(p, f, s)) !== JSON.stringify(cellValue(r, f, s))) cells.add(`${r.key}:${f}`);
    }
    prev.current = new Map(confirmed.map(r => [r.key, r]));
    if (newRows.size || cells.size) {
      setFlash({ rows: newRows, cells });
      // keep the row that just changed in view while the user is speaking
      const key = [...newRows].pop() ?? [...cells].pop()?.split(':')[0];
      if (key) requestAnimationFrame(() => document.querySelector(`[data-row="${key}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
      const id = window.setTimeout(() => setFlash({ rows: new Set(), cells: new Set() }), 2600);
      return () => clearTimeout(id);
    }
  }, [JSON.stringify(confirmed.map(r => FIELDS.map(f => cellValue(r, f, s))))]); // eslint-disable-line react-hooks/exhaustive-deps

  const kinds = new Set(confirmed.map(r => r.type));
  const title = kinds.size === 1 ? `${TYPE_META[confirmed[0].type].label} sheet` : 'Business sheet';
  const partyLabel = kinds.size === 1 && (kinds.has('sale') || kinds.has('payment_in')) ? 'Customer' : kinds.size === 1 && (kinds.has('purchase') || kinds.has('payment_out')) ? 'Supplier' : 'Supplier / customer';
  const show = (f: Field) => f === 'status' ? cols.includes('status') : f === 'date' ? cols.includes('date') : f === 'method' ? cols.includes('method') : true;

  return (
    <section className="ls" data-testid="live-sheet" aria-label="Live spreadsheet draft">
      <header className="ls-head">
        <div className="ls-title">
          <SheetIcon size={18} />
          <div>
            <p className="eyebrow">{listening ? 'Building as you speak' : 'Draft — not saved yet'}</p>
            <h2>{rows.length ? title : 'Listening for entries…'}</h2>
          </div>
        </div>
        <div className="ls-stats" data-testid="sheet-stats">
          <span><b>{tot.count}</b> item{tot.count === 1 ? '' : 's'}</span>
          <span>Total <b data-testid="sheet-total">{inr(tot.total)}</b></span>
          {blocks.length > 0 && <span className="bad"><AlertTriangle size={13} /> {blocks.length} to fix</span>}
          {tentative.size > 0 && <span className="hearing">hearing…</span>}
        </div>
      </header>

      <div className="ls-grid" role="table" style={{ ['--ls-cols' as string]: ['36px', 'minmax(96px,1.5fr)', '70px', '50px', '84px', '88px', 'minmax(96px,1.3fr)', ...(show('status') ? ['minmax(96px,1fr)'] : []), ...(show('date') ? ['70px'] : []), ...(show('method') ? ['64px'] : []), '84px'].join(' ') }}>
        <div className="ls-row ls-header" role="row">
          <span role="columnheader">#</span>
          <span role="columnheader">Product</span><span role="columnheader">Qty</span><span role="columnheader">Unit</span>
          <span role="columnheader">Rate</span><span role="columnheader">Total</span><span role="columnheader">{partyLabel}</span>
          {show('status') && <span role="columnheader">Payment</span>}{show('date') && <span role="columnheader">Date</span>}{show('method') && <span role="columnheader">Method</span>}
          <span role="columnheader" className="sr">Actions</span>
        </div>
        {rows.map((d, i) => {
          const tent = tentative.has(d.key);
          const rowIssues = issues.filter(x => x.key === d.key);
          const cls = `ls-row ${tent ? 'is-tentative' : ''} ${flash.rows.has(d.key) ? 'is-new' : ''} ${rowIssues.some(x => x.level === 'block') ? 'has-block' : ''}`;
          const st = (f: Field) => cellState(d, f, rowIssues, s) + (flash.cells.has(`${d.key}:${f}`) ? ' is-mod' : '');
          const edit = (patch: Partial<Draft>, rc?: 'fromRate' | 'fromAmount') => onEdit(d.key, patchDraft(d, patch, rc));
          return (
            <div key={d.key} className="ls-block">
              <div className={cls} role="row" data-testid="sheet-row" data-row={d.key}>
                <span className="ls-n" role="cell">{i + 1}{d.type !== 'purchase' && <em className={`tag tone-${TYPE_META[d.type].tone}`}>{TYPE_META[d.type].label}</em>}</span>
                <Cell label="Product" state={st('product')}>
                  {tent ? <span>{cellText(d, 'product', s)}</span> : (
                    <select value={d.productId ?? ''} onChange={e => { const p = s.products.find(x => x.id === e.target.value); edit({ productId: e.target.value || undefined, productGuess: e.target.value ? undefined : d.productGuess, productFromContext: false, ...(p && d.rateFromCatalog ? { rate: p.price } : {}) }, p && d.rateFromCatalog ? 'fromRate' : undefined); }} aria-label={`Row ${i + 1} product`}>
                      <option value="">{d.productGuess ? `${cap(d.productGuess)} (new)` : '—'}</option>
                      {s.products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                  )}
                </Cell>
                <Cell label="Qty" state={st('qty')}>{tent ? cellText(d, 'qty', s) : <input inputMode="decimal" value={d.qty ?? ''} placeholder="missing" aria-label={`Row ${i + 1} quantity`} onChange={e => edit({ qty: num(e.target.value) }, d.rate !== undefined ? 'fromRate' : 'fromAmount')} />}</Cell>
                <Cell label="Unit" state={st('unit')}><span>{cellText(d, 'unit', s) || '—'}</span></Cell>
                <Cell label="Rate ₹" state={st('rate')}>{tent ? cellText(d, 'rate', s) : <input inputMode="decimal" value={d.rate ?? ''} placeholder={d.ambiguousMoney !== undefined ? `${d.ambiguousMoney}?` : 'missing'} aria-label={`Row ${i + 1} rate`} onChange={e => edit({ rate: num(e.target.value), rateFromCatalog: false, ambiguousMoney: undefined }, 'fromRate')} />}</Cell>
                <Cell label="Total ₹" state={st('amount')}>{tent ? cellText(d, 'amount', s) : <input inputMode="decimal" value={d.amount ?? ''} placeholder={d.ambiguousMoney !== undefined ? `${d.ambiguousMoney}?` : 'missing'} aria-label={`Row ${i + 1} total`} onChange={e => edit({ amount: num(e.target.value), rateFromCatalog: false, ambiguousMoney: undefined }, d.type === 'sale' || d.type === 'purchase' ? 'fromAmount' : undefined)} />}</Cell>
                <Cell label={partyLabel} state={st('party')}><span>{cellText(d, 'party', s) || (d.type === 'expense' ? d.category : 'Not specified')}</span></Cell>
                {show('status') && <Cell label="Payment" state={st('status')}><span>{cellText(d, 'status', s)}</span></Cell>}
                {show('date') && <Cell label="Date" state={st('date')}><span>{cellText(d, 'date', s)}</span></Cell>}
                {show('method') && <Cell label="Method" state={st('method')}><span>{cellText(d, 'method', s) || '—'}</span></Cell>}
                <span className="ls-actions" role="cell">
                  {!tent && <button className="icon-btn sm" onClick={() => setOpen(open === d.key ? null : d.key)} aria-label={`Row ${i + 1} details`} aria-expanded={open === d.key}>{open === d.key ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</button>}
                  {!tent && <button className="icon-btn sm" onClick={() => onRemove(d.key)} aria-label={`Remove row ${i + 1}`}><Trash2 size={15} /></button>}
                </span>
              </div>
              {rowIssues.length > 0 && !tent && (
                <ul className="issues ls-issues">{rowIssues.map((x, k) => <li key={k} className={x.level}>{x.level === 'block' ? <AlertTriangle size={13} /> : <Info size={13} />}{x.msg}</li>)}</ul>
              )}
              {d.ambiguousMoney !== undefined && d.qty && !tent && (
                <div className="choose">
                  <button className="btn ghost sm" onClick={() => edit({ rate: d.ambiguousMoney, ambiguousMoney: undefined }, 'fromRate')}>₹{d.ambiguousMoney} per {cellText(d, 'unit', s)} (= {inr(d.ambiguousMoney * d.qty)})</button>
                  <button className="btn ghost sm" onClick={() => edit({ amount: d.ambiguousMoney, ambiguousMoney: undefined }, 'fromAmount')}>₹{d.ambiguousMoney} total</button>
                </div>
              )}
              {open === d.key && <div className="ls-detail"><DraftCard n={i + 1} d={d} issues={rowIssues} update={(_k, p, rc) => edit(p, rc)} remove={() => onRemove(d.key)} /></div>}
            </div>
          );
        })}
        {!rows.length && <p className="muted pad">Say what you bought or sold — rows appear here while you speak.</p>}
      </div>

      {sheet && sheet.heard.length > 0 && (
        <details className="ls-heard"><summary>What BOLI heard ({sheet.heard.length})</summary>
          <ol>{sheet.heard.map((h, i) => <li key={i}><em>{h.as}</em> {h.text}</li>)}</ol>
        </details>
      )}

      {duplicate && <p className="msg warn">This matches a batch you saved a moment ago. Say “save again” to record it twice, or cancel.</p>}
      {rows.length > 0 && (
        <div className="ls-cmds">
          <div className="chips wrap">
            <button onClick={() => onSay('Read out the total')}><Volume2 size={14} /> Read total</button>
            <button onClick={() => onSay('Check for mistakes')}><ListChecks size={14} /> Check</button>
            <button onClick={() => onSay(cols.includes('status') ? 'Remove the payment status column' : 'Add a column for payment status')}>{cols.includes('status') ? 'Hide' : 'Show'} payment</button>
            <button onClick={() => onSay(cols.includes('date') ? 'Remove the date column' : 'Add a column for date')}>{cols.includes('date') ? 'Hide' : 'Show'} date</button>
            <button onClick={() => onSay('Cancel this sheet')}><X size={14} /> Cancel sheet</button>
          </div>
          <div className="row2">
            <button className="btn ghost" onClick={() => onSay('Finish the sheet')} disabled={listening}><FileSpreadsheet size={17} /> Finish &amp; Excel</button>
            <button className="btn primary" data-testid="confirm-all" onClick={() => onSay(duplicate ? 'save again' : 'confirm')} disabled={listening || blocks.length > 0 || !confirmed.length}>
              <Check size={17} /> {blocks.length ? `Fix ${blocks.length} first` : sheet?.excel ? 'Confirm, save & Excel' : 'Confirm & save'}
            </button>
          </div>
          <p className="muted small center">Say “finish the sheet”, then “confirm”. Nothing is saved until you confirm.</p>
        </div>
      )}
    </section>
  );
}

function Cell({ label, state, children }: { label: string; state: string; children: React.ReactNode }) {
  return <span role="cell" className={`ls-cell ${state}`} data-label={label}>{children}</span>;
}

const num = (v: string) => (v.trim() === '' ? undefined : parseFloat(v));
const cap = (s: string) => s.replace(/\b\p{L}/gu, c => c.toUpperCase());

function cellValue(d: Draft, f: Field, s: ReturnType<typeof useStore>['s']) { return cellText(d, f, s); }

function cellText(d: Draft, f: Field, s: ReturnType<typeof useStore>['s']): string {
  const p = s.products.find(x => x.id === d.productId);
  switch (f) {
    case 'product': return p?.name ?? (d.productGuess ? cap(d.productGuess) : d.type === 'expense' ? d.note || 'Expense' : d.type === 'payment_in' || d.type === 'payment_out' ? TYPE_META[d.type].label : '');
    case 'qty': return d.qty !== undefined ? qtyStr(d.qty) : '';
    case 'unit': return p?.unit ?? d.newProductUnit ?? '';
    case 'rate': return d.rate !== undefined ? inr(d.rate) : d.ambiguousMoney !== undefined ? `₹${d.ambiguousMoney}?` : '';
    case 'amount': return d.amount !== undefined ? inr(d.amount) : d.ambiguousMoney !== undefined ? `₹${d.ambiguousMoney}?` : '';
    case 'party': return s.parties.find(x => x.id === d.partyId)?.name ?? (d.partyName ? `${d.partyName} (new)` : '');
    case 'status': return d.type === 'sale' || d.type === 'purchase' ? (!d.paid ? (d.type === 'sale' ? 'Udhaar' : 'Unpaid') : d.paidSaid ? 'Paid' : 'Not specified') : '';
    case 'date': return new Date(d.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    case 'method': return d.method ? d.method.toUpperCase() : '';
  }
}

/** known / missing / uncertain / invalid for each cell */
function cellState(d: Draft, f: Field, issues: Issue[], s: ReturnType<typeof useStore>['s']): string {
  const goods = d.type === 'sale' || d.type === 'purchase';
  const block = (field: string) => issues.some(i => i.field === field && i.level === 'block');
  switch (f) {
    case 'product': return block('product') ? 'miss' : d.productFromContext || (d.productGuess && !d.productId) ? 'unsure' : '';
    case 'qty': return goods && (d.productId || d.productGuess) && d.qty === undefined ? 'miss' : '';
    case 'unit': return goods && !cellText(d, 'unit', s) && (d.productId || d.productGuess) ? 'miss' : '';
    case 'rate': return d.ambiguousMoney !== undefined ? 'unsure' : d.rateFromCatalog ? 'unsure' : goods && d.rate === undefined && d.qty ? 'miss' : '';
    case 'amount': {
      if (d.ambiguousMoney !== undefined) return 'unsure';
      if (d.amount === undefined) return 'miss';
      if (d.qty && d.rate !== undefined && Math.abs(d.qty * d.rate - d.amount) > 0.5) return 'bad';
      return '';
    }
    case 'party': return block('party') || (d.type !== 'expense' && !d.partyId && !d.partyName) ? 'miss' : d.partyFromContext || d.partyName ? 'unsure' : '';
    case 'status': return goods && !d.paidSaid ? 'unsure' : '';
    case 'date': return d.dateNote ? 'unsure' : '';
    default: return '';
  }
}
