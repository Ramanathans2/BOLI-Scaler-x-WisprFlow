/* ============================================================
 * BOLI command engine.
 *  utterance → segments → intent (scored features + context) → handler → reply
 * Handlers act on the real store (via env.apply) and produce real files (via env.makeFile).
 * Nothing financial is saved without an explicit confirmation turn.
 * ============================================================ */
import { applyCorrection, applyFollowUp, answerQuery, draftIssues, draftsToTxns, fillTotals, isCorrection, isQuestion, normalize, parseUtterance, type Draft } from './parser';
import { buildReport, defaultSpec, describeTotal, kindFor, modifySpec, periodFor, type Report, type ReportKind, type ReportSpec } from './reports';
import { TYPE_META, inr, qtyStr, round2, type Action, type Derived, type Result, type State, type Txn } from './store';

export type Intent =
  | 'RECORD_TRANSACTION' | 'QUERY_BUSINESS_DATA' | 'GENERATE_REPORT' | 'GENERATE_EXCEL' | 'MODIFY_PENDING_REPORT'
  | 'SEARCH_RECORDS' | 'NAVIGATE' | 'CORRECT_PENDING_ACTION' | 'CANCEL_PENDING_ACTION' | 'CONFIRM_PENDING_ACTION'
  | 'EDIT_SAVED_RECORD' | 'HELP' | 'UNKNOWN';

export type Screen = 'home' | 'stock' | 'records' | 'reports' | 'khata' | 'settings';

/* ---------------- live worksheet ---------------- */
export type SheetCol = 'status' | 'date' | 'method';
export type SheetChange = { t: 'op'; text: string } | { t: 'edit'; key: string; patch: Partial<Draft> } | { t: 'remove'; key: string };
export interface Sheet {
  /** Everything spoken as entries, in order. Re-parsed as a whole so a sentence split across pauses stays one row. */
  entry: string;
  /** Corrections, table edits and removals, replayed in order after every re-parse. */
  changes: SheetChange[];
  /** What was heard, chunk by chunk (shown as the sheet's transcript). */
  heard: { text: string; as: 'entry' | 'correction' | 'command' | 'question' }[];
  cols: SheetCol[];
  startedAt: number;
  /** User asked to finish / make the Excel file: save + workbook after confirmation. */
  excel?: boolean;
}

// Payment column is shown by default so "Not specified" is always visible
export const newSheet = (now: number): Sheet => ({ entry: '', changes: [], heard: [], cols: ['status'], startedAt: now });

/** Rows of a sheet: parse the full entry text, give rows stable keys by position, then replay changes in order. */
export function computeRows(sheet: Sheet, s: State, derived: Derived): Draft[] {
  const r = sheet.entry.trim() ? parseUtterance(sheet.entry, s, derived, sheet.startedAt) : null;
  let ds: Draft[] = r?.kind === 'drafts' ? r.drafts.map((d, i) => ({ ...d, key: `r${i}` })) : [];
  for (const c of sheet.changes) {
    if (c.t === 'op') { const res = applyCorrection(c.text, ds, s); if (res.ok) ds = res.drafts; }
    else if (c.t === 'remove') ds = ds.filter(d => d.key !== c.key);
    else ds = ds.map(d => (d.key === c.key ? { ...d, ...c.patch } : d));
  }
  return ds;
}

/** Turn "before → after" rows into stable changes keyed by row. */
export function diffChanges(before: Draft[], after: Draft[]): SheetChange[] {
  const out: SheetChange[] = [];
  for (const b of before) {
    const a = after.find(x => x.key === b.key);
    if (!a) { out.push({ t: 'remove', key: b.key }); continue; }
    const patch: Partial<Draft> = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof Draft>) {
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) (patch as Record<string, unknown>)[k] = a[k];
    }
    if (Object.keys(patch).length) out.push({ t: 'edit', key: b.key, patch });
  }
  return out;
}

export type SheetCmd = { cmd: 'finish' | 'total' | 'check' | 'excel' | 'cancel' } | { cmd: 'col'; col: SheetCol; add: boolean };
export function sheetCommand(text: string): SheetCmd | null {
  const t = text.toLowerCase().replace(/[.!?]/g, '').trim();
  if (/\b(cancel|discard|delete|clear|scrap)\b.*\b(sheet|worksheet|list|everything)\b/.test(t)) return { cmd: 'cancel' };
  // "check the sheet for mistakes and tell me the total" → check (its reply always includes the total)
  if (/\b(check|verify|review)\b.*\b(mistakes?|errors?|sheet|everything|it)\b/.test(t)) return { cmd: 'check' };
  if (/\b(read|tell|say|what'?s|what is)\b.*\btotal\b/.test(t)) return { cmd: 'total' };
  if (/\b(generate|create|make|prepare|export|download|give me)\b.*\b(excel|xlsx|workbook|file|spreadsheet)\b/.test(t)) return { cmd: 'excel' };
  if (/\b(finish|complete|close|done with|end)\b.*\b(sheet|worksheet|list)\b|^(that'?s all|that is all|done|finished|bas|that'?s it)$/.test(t)) return { cmd: 'finish' };
  const col = /\b(add|show|include|remove|hide|drop)\b.*\bcolumns?\b.*\b(payment status|status|payment|date|method|payment method|mode)\b/.exec(t);
  if (col) return { cmd: 'col', col: /date/.test(col[2]) ? 'date' : /method|mode/.test(col[2]) ? 'method' : 'status', add: !/remove|hide|drop/.test(col[1]) };
  return null;
}

export function sheetTotals(rows: Draft[]) {
  const total = rows.reduce((a, d) => a + (d.amount ?? 0), 0);
  const byType = new Map<string, number>();
  rows.forEach(d => byType.set(d.type, (byType.get(d.type) ?? 0) + 1));
  return { total: round2(total), count: rows.length, byType };
}

export type Pending =
  | { kind: 'review'; drafts: Draft[]; transcript: string; after: string[]; sheet?: Sheet }
  | { kind: 'duplicate'; drafts: Draft[]; transcript: string; after: string[]; sheet?: Sheet }
  | { kind: 'edit'; before: Txn; after: Txn; summary: string }
  | { kind: 'delete'; txn: Txn; summary: string }
  | { kind: 'reportKind'; excel: boolean; period: ReportSpec['period'] };

export interface ReportState { spec: ReportSpec; report: Report; version: number; file?: { filename: string; url?: string }; changes: string[] }

export interface Ctx {
  pending: Pending | null;
  report: ReportState | null;
  lastSavedIds: string[];
  lastSaved: { sig: string; at: number } | null;
  lastUtterance: { norm: string; at: number } | null;
}
export const emptyCtx = (): Ctx => ({ pending: null, report: null, lastSavedIds: [], lastSaved: null, lastUtterance: null });

export interface Env {
  get: () => { s: State; derived: Derived };
  apply: (a: Action) => Result;
  /** Writes the workbook. Must throw / return ok:false on failure — never pretend. */
  makeFile: (r: Report, version: number) => { ok: true; filename: string; url?: string } | { ok: false; error: string };
  now: () => number;
}

export type Card =
  | { kind: 'review' }
  | { kind: 'report' }
  | { kind: 'confirm'; text: string }
  | { kind: 'records'; title: string; txnIds: string[] }
  | { kind: 'help' };

export interface Reply { intent: Intent; say: string; cards: Card[]; navigate?: Screen; ignored?: boolean }
export interface Outcome { ctx: Ctx; replies: Reply[] }

/* ---------------- intent recognition ---------------- */
type Feature = [RegExp, number];
const F: Record<Exclude<Intent, 'UNKNOWN'>, Feature[]> = {
  RECORD_TRANSACTION: [
    [/\b(sold|sell|bought|buy|purchased|spent|paid|received|gave|got|collected|udhaar|udhar|credit|becha|bechi|kharida|vithen|vitten|vaanginen|kuduthen|selavu|diya)\b/, 3],
    [/\b(record|note|add (an? )?entry|enter|write down|likh|log)\b/, 2], [/\d/, 1], [/\b(kg|kilo|kilos|litre|litres|packet|piece|rupees|rs|₹)\b/, 1],
  ],
  QUERY_BUSINESS_DATA: [
    [/^(how|what|whats|who|which|when|kitna|kitne|kya|kaun|evvalavu|evlo|yaar|enna)\b/, 4], [/\?$/, 2],
    [/\b(left|remaining|owe|owes|balance|profit|total|sold today|stock of)\b/, 1],
  ],
  GENERATE_REPORT: [[/\b(report|summary|statement)\b/, 3], [/\b(prepare|make|create|generate|give me|build|show me|send)\b/, 1]],
  GENERATE_EXCEL: [[/\b(excel|xlsx|spreadsheet|workbook|sheet)\b/, 4], [/\b(prepare|make|create|generate|give me|build|export|download)\b/, 1]],
  MODIFY_PENDING_REPORT: [
    [/\b(only|sort|sorted|order|highest|lowest|latest|oldest|column|columns|phone|phones|numbers?|separate sheet|each supplier|each customer|per supplier|filter|include the total|again|regenerate|re-generate|same report|add this to)\b/, 3],
    [/\b(add|remove|hide|show|include|exclude)\b/, 1],
  ],
  SEARCH_RECORDS: [[/\b(show|find|search|list|look up|display)\b/, 2], [/\b(records?|entries|transactions|history|bills?)\b/, 3]],
  NAVIGATE: [[/\b(open|go to|goto|take me to|switch to|navigate)\b/, 3], [/\b(screen|page|tab|stock|records|reports|khata|home|settings|ledger)\b/, 1]],
  CORRECT_PENDING_ACTION: [[/^(actually|no\b|not\b|sorry|change|make it|make that|i said|i meant|instead|correction|wrong)/, 4], [/\b(quantity|price|rate|customer|supplier|kilos?|kg)\b/, 1]],
  CANCEL_PENDING_ACTION: [[/^(cancel|stop|never ?mind|forget (it|that)|discard|abort|rehne do|chhodo|vendam|venaam|reset)\b/, 6]],
  CONFIRM_PENDING_ACTION: [[/^(yes|yeah|yep|confirm|confirmed|save|save it|save them|save all|ok|okay|haan|han|ha|sari|seri|correct|go ahead|do it|done|theek hai|thik hai|aamam)\b/, 6]],
  EDIT_SAVED_RECORD: [[/\b(that|the previous|the last|previous|last)\b.*\b(purchase|sale|transaction|entry|record|expense|payment)\b/, 3], [/\b(change|edit|update|delete|remove|correct|make)\b/, 2]],
  HELP: [[/\b(help|what can you do|how do i|how to use|madad|udavi|commands)\b/, 6]],
};

export function classify(seg: string, ctx: Ctx): { intent: Intent; scores: Partial<Record<Intent, number>> } {
  const t = seg.toLowerCase().trim();
  const scores: Partial<Record<Intent, number>> = {};
  for (const [intent, feats] of Object.entries(F) as [Exclude<Intent, 'UNKNOWN'>, Feature[]][]) {
    scores[intent] = feats.reduce((a, [re, w]) => a + (re.test(t) ? w : 0), 0);
  }
  const has = (i: Intent) => scores[i] ?? 0;
  const pendingReview = ctx.pending?.kind === 'review' || ctx.pending?.kind === 'duplicate';
  // context: what is open changes what words most likely mean
  // with nothing pending, "confirm" still routes to its handler, which says so plainly
  if (!ctx.pending) scores.CORRECT_PENDING_ACTION = 0;
  if (!pendingReview) scores.CORRECT_PENDING_ACTION = 0;
  if (!ctx.report) scores.MODIFY_PENDING_REPORT = Math.min(has('MODIFY_PENDING_REPORT'), 1);
  else if (has('MODIFY_PENDING_REPORT') && !has('RECORD_TRANSACTION')) scores.MODIFY_PENDING_REPORT = has('MODIFY_PENDING_REPORT') + 2;
  const bareCancel = /^(cancel|stop|never ?mind|forget (it|that)|discard|abort|reset|rehne do|vendam)( (it|that|this|them|all|everything|all of it))?( please)?$/.test(t);
  if (pendingReview && isCorrection(t) && !bareCancel) scores.CORRECT_PENDING_ACTION = Math.max(has('CORRECT_PENDING_ACTION'), 7);
  if (bareCancel) scores.CANCEL_PENDING_ACTION = 9;
  if (pendingReview && /^(cancel|remove|delete|drop)\b.*\b(item|last|first|second|third|\w+ (purchase|sale))\b/.test(t)) scores.CORRECT_PENDING_ACTION = 8;
  if (has('GENERATE_EXCEL') >= 4) scores.GENERATE_REPORT = 0;
  // questions and reports are not transactions
  if (has('QUERY_BUSINESS_DATA') >= 4 || has('GENERATE_EXCEL') >= 4 || has('GENERATE_REPORT') >= 3) scores.RECORD_TRANSACTION = Math.max(0, has('RECORD_TRANSACTION') - 4);
  if (has('GENERATE_EXCEL') >= 4 || has('GENERATE_REPORT') >= 3) scores.QUERY_BUSINESS_DATA = Math.max(0, has('QUERY_BUSINESS_DATA') - 3);
  if (!/\b(open|go to|goto|take me to|switch to|navigate)\b/.test(t)) scores.NAVIGATE = 0;
  if (!ctx.lastSavedIds.length && !/\b(previous|last)\b/.test(t)) scores.EDIT_SAVED_RECORD = 0;
  if (pendingReview) scores.EDIT_SAVED_RECORD = 0;
  if (has('EDIT_SAVED_RECORD') < 5) scores.EDIT_SAVED_RECORD = 0;
  if (has('SEARCH_RECORDS') < 5) scores.SEARCH_RECORDS = 0;
  // a modify command with a fresh report request is a new report
  if (ctx.report && (has('GENERATE_EXCEL') >= 5 || has('GENERATE_REPORT') >= 4) && kindFor(t) && kindFor(t) !== ctx.report.spec.kind) scores.MODIFY_PENDING_REPORT = 0;

  let best: Intent = 'UNKNOWN', top = 2;
  for (const [i, v] of Object.entries(scores) as [Intent, number][]) if (v > top) { best = i; top = v; }
  return { intent: best, scores };
}

/** Split "record that I bought … . Then prepare today's purchase report in Excel" into separate commands. */
export function splitCommands(text: string): string[] {
  const t = text.trim();
  const re = /(?:[.,;]\s*|\s+)(?:and\s+)?(?:then|after that|also|next|aur phir|apram)?\s*(?:please\s+)?(?=(?:prepare|make|create|generate|give me|export|download|build|send me)\b[^.]*?\b(?:report|excel|xlsx|sheet|workbook|summary|statement)\b)/i;
  const m = re.exec(t);
  if (!m || m.index === 0) return [t];
  return [t.slice(0, m.index).replace(/\s*(and|then)\s*$/i, '').trim(), t.slice(m.index + m[0].length).trim()].filter(Boolean);
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();

/* ---------------- entry point ---------------- */
export function handle(text: string, ctx0: Ctx, env: Env): Outcome {
  const now = env.now();
  const n = norm(text);
  if (!n) return { ctx: ctx0, replies: [{ intent: 'UNKNOWN', say: 'I did not hear anything. Please speak or type your request.', cards: [] }] };
  // accidental repeat (double tap / same speech delivered twice)
  if (ctx0.lastUtterance && ctx0.lastUtterance.norm === n && now - ctx0.lastUtterance.at < 5000) {
    return { ctx: ctx0, replies: [{ intent: 'UNKNOWN', say: 'I already handled that a moment ago, so I did not repeat it.', cards: [], ignored: true }] };
  }
  let ctx: Ctx = { ...ctx0, lastUtterance: { norm: n, at: now } };
  const replies: Reply[] = [];
  const queue = splitCommands(text);
  while (queue.length) {
    const seg = queue.shift()!;
    const p = ctx.pending;
    const cmd = p && (p.kind === 'review' || p.kind === 'duplicate') && p.sheet ? sheetCommand(seg) : null;
    if (cmd) { const o = runSheetCommand(cmd, ctx, env); ctx = o.ctx; replies.push(...o.replies); continue; }
    const { intent } = classify(seg, ctx);
    // typed / sent follow-ups to an open sheet ("it is 3 kilos", "90 rupees total") complete a row
    if (intent !== 'CORRECT_PENDING_ACTION' && intent !== 'CANCEL_PENDING_ACTION' && intent !== 'CONFIRM_PENDING_ACTION' && intent !== 'QUERY_BUSINESS_DATA') {
      const fu = followUpOutcome(seg, ctx, env);
      if (fu) { ctx = fu.ctx; replies.push(...fu.replies); continue; }
    }
    const out = run(intent, seg, ctx, env, queue);
    ctx = out.ctx;
    replies.push(...out.replies);
  }
  return { ctx, replies };
}

function run(intent: Intent, seg: string, ctx: Ctx, env: Env, queue: string[]): Outcome {
  const one = (r: Omit<Reply, 'intent'>, c = ctx): Outcome => ({ ctx: c, replies: [{ intent, ...r }] });
  switch (intent) {
    case 'RECORD_TRANSACTION': return record(seg, ctx, env, queue);
    case 'CONFIRM_PENDING_ACTION': return confirm(seg, ctx, env);
    case 'CANCEL_PENDING_ACTION': {
      if (!ctx.pending) return one({ say: 'There is nothing waiting to be cancelled.', cards: [] });
      const what = ctx.pending.kind === 'review' || ctx.pending.kind === 'duplicate' ? `${ctx.pending.drafts.length} unsaved item${ctx.pending.drafts.length > 1 ? 's' : ''}` : ctx.pending.kind === 'reportKind' ? 'the report request' : 'the change';
      return one({ say: `Cancelled ${what}. Nothing was saved.`, cards: [] }, { ...ctx, pending: null });
    }
    case 'CORRECT_PENDING_ACTION': {
      const p = ctx.pending;
      if (!p || (p.kind !== 'review' && p.kind !== 'duplicate')) return one({ say: 'There is nothing pending to correct.', cards: [] });
      const r = applyCorrection(seg, p.drafts, env.get().s);
      if (!r.ok) return one({ say: r.question, cards: [{ kind: 'review' }] });
      if (!r.drafts.length) return one({ say: `${r.message} Nothing is left to save.`, cards: [] }, { ...ctx, pending: null });
      // In a sheet the correction is kept as its RESOLVED effect (remove row r1 / set fields on r2),
      // not as words: "remove the last entry" must keep meaning the same row after more speech arrives.
      const sheet = p.sheet ? { ...p.sheet, changes: [...p.sheet.changes, ...diffChanges(p.drafts, r.drafts)], heard: [...p.sheet.heard, { text: seg, as: 'correction' as const }] } : undefined;
      const drafts = sheet ? computeRows(sheet, env.get().s, env.get().derived) : r.drafts;
      const prompt = reviewPrompt(drafts, env);
      // don't ask the same "per unit or total?" question twice in one reply
      const say = /or the total/.test(r.message) && /or the total/.test(prompt) ? r.message : `${r.message} ${prompt}`;
      return one({ say, cards: [{ kind: 'review' }] }, { ...ctx, pending: { ...p, kind: 'review', drafts, sheet } });
    }
    case 'QUERY_BUSINESS_DATA': {
      const { s, derived } = env.get();
      return one({ say: answerQuery(normalize(seg, s), s, derived, env.now()), cards: [] });
    }
    case 'GENERATE_REPORT':
    case 'GENERATE_EXCEL': return generate(seg, intent === 'GENERATE_EXCEL', ctx, env);
    case 'MODIFY_PENDING_REPORT': {
      if (!ctx.report) return one({ say: 'There is no report open yet. Say, for example, "prepare today\'s purchase report in Excel".', cards: [] });
      const r = modifySpec(seg, ctx.report.spec, env.get().s, env.now());
      if (!r.ok) return one({ say: r.question, cards: [{ kind: 'report' }] });
      return produce(r.spec, !!ctx.report.file, ctx, env, r.changes, intent);
    }
    case 'SEARCH_RECORDS': return search(seg, ctx, env);
    case 'NAVIGATE': {
      const t = seg.toLowerCase();
      const screen: Screen | undefined = /\bstock|inventory\b/.test(t) ? 'stock' : /\brecords?|ledger|entries\b/.test(t) ? 'records' : /\breports?\b/.test(t) ? 'reports' : /\bkhata|customers|suppliers\b/.test(t) ? 'khata' : /\bsettings|vocabulary\b/.test(t) ? 'settings' : /\bhome\b/.test(t) ? 'home' : undefined;
      if (!screen) return one({ say: 'Which screen? Home, Stock, Records, Reports, Khata or Settings.', cards: [] });
      if (ctx.pending) return one({ say: `You have unsaved work. Say "confirm" or "cancel" first, then ask me to open ${screen}.`, cards: ctx.pending.kind === 'review' ? [{ kind: 'review' }] : [] });
      return one({ say: `Opening ${screen}.`, cards: [], navigate: screen });
    }
    case 'EDIT_SAVED_RECORD': return editSaved(seg, ctx, env);
    case 'HELP': return one({ say: 'You can say what you bought, sold, spent or received — several in one sentence. Then say "confirm". Ask "how much did I sell today", or "prepare today\'s purchase report in Excel", and change it with "only unpaid" or "sort by highest amount".', cards: [{ kind: 'help' }] });
    default: {
      if (ctx.pending?.kind === 'reportKind') {
        const kind = kindFor(seg.toLowerCase());
        if (kind) return produce(defaultSpec(kind, ctx.pending.period), ctx.pending.excel, { ...ctx, pending: null }, env, [], 'GENERATE_REPORT');
      }
      return one({ say: 'I did not understand that. You can record a sale or purchase, ask a question, or ask for a report. Say "help" for examples.', cards: [] });
    }
  }
}

/* ---------------- handlers ---------------- */
function reviewPrompt(drafts: Draft[], env: Env) {
  const { s, derived } = env.get();
  const block = draftIssues(drafts, s, derived).filter(i => i.level === 'block');
  if (block.length) return `${block[0].msg}`;
  return 'Say "confirm" to save, or tell me what to change.';
}

function record(seg: string, ctx: Ctx, env: Env, queue: string[]): Outcome {
  const { s, derived } = env.get();
  const text = seg.replace(/^(please\s+)?(record|note|log|enter|write down|add)\s+(that\s+)?/i, '');
  const p = ctx.pending;
  if (p && (p.kind === 'review' || p.kind === 'duplicate')) {
    if (!p.sheet) return { ctx, replies: [{ intent: 'RECORD_TRANSACTION', say: `You still have ${p.drafts.length} unsaved item${p.drafts.length > 1 ? 's' : ''}. Say "confirm" to save them or "cancel" first, so nothing is lost.`, cards: [{ kind: 'review' }] }] };
    // a follow-up ("the price for the sugar is 90", "it is 3 kilos") completes an existing row — never a new one
    const fu = followUpOutcome(text, ctx, env);
    if (fu) return fu;
    // live sheet: new entries are added as rows; existing rows are never replaced
    // ' ¶ ' marks where a separately spoken chunk begins (see parseUtterance: a supplier is not carried across it)
    const sheet: Sheet = { ...p.sheet, entry: `${p.sheet.entry} ¶ ${text}`.trim(), heard: [...p.sheet.heard, { text, as: 'entry' }] };
    const drafts = computeRows(sheet, s, derived);
    const added = drafts.length - p.drafts.length;
    const tot = sheetTotals(drafts);
    queue.splice(0).forEach(q => sheet.excel = sheet.excel || /excel|report|sheet|workbook/i.test(q));
    return { ctx: { ...ctx, pending: { ...p, kind: 'review', drafts, sheet, transcript: `${p.transcript} ${text}`.trim() } },
      replies: [{ intent: 'RECORD_TRANSACTION', say: `${added > 0 ? `Added ${added} row${added > 1 ? 's' : ''}` : 'Updated the sheet'}. ${tot.count} item${tot.count === 1 ? '' : 's'}, total ${inr(tot.total)}.`, cards: [{ kind: 'review' }] }] };
  }
  const sheet: Sheet = { ...newSheet(env.now()), entry: text, heard: [{ text, as: 'entry' }] };
  const r0 = parseUtterance(text, s, derived, env.now());
  if (r0.kind !== 'drafts') return { ctx, replies: [{ intent: 'RECORD_TRANSACTION', say: r0.text, cards: [] }] };
  const r = { kind: 'drafts' as const, drafts: computeRows(sheet, s, derived) };
  // later commands in the same sentence (e.g. "then prepare the report") wait until the records are confirmed
  const after = queue.splice(0);
  const counts = new Map<string, number>();
  r.drafts.forEach(d => counts.set(d.type, (counts.get(d.type) ?? 0) + 1));
  const what = [...counts].map(([t, c]) => `${c === 1 ? 'one' : c === 2 ? 'two' : c === 3 ? 'three' : c} ${TYPE_META[t as Txn['type']].label.toLowerCase()}${c > 1 ? (t === 'purchase' ? 's' : t === 'sale' ? 's' : t === 'expense' ? 's' : '') : ''}`).join(', ');
  const later = after.length ? ' After you confirm, I will prepare the report.' : '';
  return {
    ctx: { ...ctx, pending: { kind: 'review', drafts: r.drafts, transcript: text, after, sheet } },
    replies: [{ intent: 'RECORD_TRANSACTION', say: `${cap(what)} detected. ${reviewPrompt(r.drafts, env)}${later}`, cards: [{ kind: 'review' }] }],
  };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function batchSignature(drafts: Draft[]) {
  return drafts.map(d => [d.type, d.productId ?? d.productGuess ?? '', d.qty ?? '', d.amount ?? '', d.partyId ?? d.partyName ?? '', d.paid].join(':')).sort().join('|');
}

function confirm(seg: string, ctx: Ctx, env: Env): Outcome {
  const p = ctx.pending;
  const out = (say: string, c: Ctx, cards: Card[] = []): Outcome => ({ ctx: c, replies: [{ intent: 'CONFIRM_PENDING_ACTION', say, cards }] });
  if (!p) return out('There is nothing waiting for confirmation.', ctx);
  if (p.kind === 'reportKind') return out('Which report — purchases, sales, expenses, khata or stock?', ctx);
  if (p.kind === 'edit' || p.kind === 'delete') {
    const r = p.kind === 'edit' ? env.apply({ t: 'updateTxn', txn: p.after }) : env.apply({ t: 'delTxn', id: p.txn.id });
    if (!r.ok) return out(`Nothing was changed. ${r.error}`, ctx);
    return out(p.kind === 'edit' ? 'Updated. Stock and totals have been recalculated.' : 'Deleted. Stock and totals have been recalculated.', { ...ctx, pending: null });
  }
  const { s, derived } = env.get();
  const sig = batchSignature(p.drafts);
  if (p.kind === 'review' && ctx.lastSaved && ctx.lastSaved.sig === sig && env.now() - ctx.lastSaved.at < 120000) {
    return out('These look exactly like what you saved a moment ago. Say "save again" to record them a second time, or "cancel".', { ...ctx, pending: { ...p, kind: 'duplicate' } }, [{ kind: 'review' }]);
  }
  if (p.kind === 'duplicate' && !/\b(again|twice|second time|both)\b/i.test(seg)) {
    return out('To avoid a double entry, I need you to say "save again". Or say "cancel".', ctx, [{ kind: 'review' }]);
  }
  const conv = draftsToTxns(p.drafts, s, derived, 'voice');
  if (!conv) {
    const first = draftIssues(p.drafts, s, derived).find(i => i.level === 'block');
    return out(`I can't save yet. ${first?.msg ?? 'Some details are missing.'}`, ctx, [{ kind: 'review' }]);
  }
  const r = env.apply({ t: 'addBatch', txns: conv.txns, newParties: conv.newParties, newProducts: conv.newProducts });
  if (!r.ok) return out(`Nothing was saved. ${r.error}`, ctx, [{ kind: 'review' }]);
  const n = conv.txns.length;
  const types = new Set(conv.txns.map(t => t.type));
  const noun = types.size === 1 ? `${TYPE_META[conv.txns[0].type].label.toLowerCase()} record${n > 1 ? 's' : ''}` : 'records';
  let next: Ctx = { ...ctx, pending: null, lastSavedIds: conv.txns.map(t => t.id), lastSaved: { sig, at: env.now() } };
  const replies: Reply[] = [{ intent: 'CONFIRM_PENDING_ACTION', say: `Your ${n} ${noun} ${n > 1 ? 'have' : 'has'} been saved.`, cards: [] }];
  // a finished live sheet becomes a workbook of exactly the rows just saved (read back from the store)
  if (p.sheet?.excel && !p.after.length) {
    const kind: ReportKind = types.size === 1 && types.has('purchase') ? 'purchases' : types.size === 1 && types.has('sale') ? 'sales' : types.size === 1 && types.has('expense') ? 'expenses' : 'all';
    const spec = defaultSpec(kind, { from: 0, to: Number.MAX_SAFE_INTEGER, label: 'This sheet' });
    spec.filters.batchId = conv.txns[0].batchId;
    const o = produce(spec, true, next, env, [], 'GENERATE_EXCEL');
    next = o.ctx; replies.push(...o.replies);
    return { ctx: next, replies };
  }
  // run the commands that were waiting for this confirmation ("… then prepare today's purchase report in Excel")
  for (const later of p.after) {
    const o = run(classify(later, next).intent, later, next, env, []);
    next = o.ctx; replies.push(...o.replies);
  }
  // an open report on screen is refreshed so it includes what was just saved
  if (!p.after.length && next.report) {
    const o = produce(next.report.spec, !!next.report.file, next, env, ['added the new records'], 'MODIFY_PENDING_REPORT');
    next = o.ctx; replies.push(...o.replies);
  }
  return { ctx: next, replies };
}

function generate(seg: string, excel: boolean, ctx: Ctx, env: Env): Outcome {
  const t = seg.toLowerCase();
  const period = periodFor(t, env.now());
  let kind: ReportKind | undefined = kindFor(t);
  if (!kind && ctx.report) kind = ctx.report.spec.kind;
  if (!kind && ctx.lastSavedIds.length) {
    const saved = env.get().s.txns.filter(x => ctx.lastSavedIds.includes(x.id));
    const types = new Set(saved.map(x => x.type));
    if (types.size === 1) kind = saved[0].type === 'purchase' ? 'purchases' : saved[0].type === 'sale' ? 'sales' : saved[0].type === 'expense' ? 'expenses' : undefined;
  }
  if (!kind) return { ctx: { ...ctx, pending: { kind: 'reportKind', excel, period } }, replies: [{ intent: excel ? 'GENERATE_EXCEL' : 'GENERATE_REPORT', say: 'Which report would you like — purchases, sales, expenses, khata or stock?', cards: [] }] };
  // keep follow-up settings when the user asks for the same report again (e.g. "now make it Excel")
  const same = ctx.report && ctx.report.spec.kind === kind && !/\b(today|yesterday|week|month|all time)\b/.test(t);
  const spec = same ? ctx.report!.spec : defaultSpec(kind, period);
  return produce(spec, excel || !!(same && ctx.report!.file), ctx, env, [], excel ? 'GENERATE_EXCEL' : 'GENERATE_REPORT');
}

function produce(spec: ReportSpec, excel: boolean, ctx: Ctx, env: Env, changes: string[], intent: Intent): Outcome {
  const { s, derived } = env.get();
  const report = buildReport(spec, s, derived);
  const version = (ctx.report?.spec.kind === spec.kind ? ctx.report.version : 0) + 1;
  const base: ReportState = { spec, report, version, changes };
  const changed = changes.length ? `I ${changes.join(', ')}. ` : '';
  if (report.count === 0) {
    const what = spec.kind === 'purchases' ? 'purchases' : spec.kind === 'sales' ? 'sales' : spec.kind === 'expenses' ? 'expenses' : 'records';
    return { ctx: { ...ctx, report: base }, replies: [{ intent, say: `${changed}No ${what} found for ${spec.period.label.toLowerCase()}${spec.filters.unpaidOnly ? ' that are unpaid' : ''}, so I did not create an empty file. Try another period, like "this week".`, cards: [{ kind: 'report' }] }] };
  }
  if (!excel) {
    return { ctx: { ...ctx, report: base }, replies: [{ intent, say: `${changed}${report.title}: ${describeTotal(report)}. Say "make it Excel" to download it.`, cards: [{ kind: 'report' }] }] };
  }
  let file: ReturnType<Env['makeFile']>;
  try { file = env.makeFile(report, version); } catch (e) { file = { ok: false, error: (e as Error).message }; }
  if (!file.ok) return { ctx: { ...ctx, report: base }, replies: [{ intent, say: `${changed}I could not create the Excel file: ${file.error}. Your records are safe — please try again.`, cards: [{ kind: 'report' }] }] };
  const st: ReportState = { ...base, file: { filename: file.filename, url: file.url } };
  return { ctx: { ...ctx, report: st }, replies: [{ intent, say: `${changed}Your Excel report is ready: ${describeTotal(report)}.`, cards: [{ kind: 'report' }] }] };
}

function search(seg: string, ctx: Ctx, env: Env): Outcome {
  const { s } = env.get();
  const t = normalize(seg, s);
  const party = s.parties.find(p => new RegExp(`\\b${p.name.toLowerCase()}\\b`).test(t));
  const prod = s.products.find(p => [p.name, ...p.aliases].some(n => new RegExp(`\\b${n.toLowerCase()}\\b`).test(t)));
  const kind = kindFor(t);
  const period = /\b(today|yesterday|week|month)\b/.test(t) ? periodFor(t, env.now()) : { from: 0, to: Infinity, label: 'all time' };
  const types: Txn['type'][] | null = kind === 'purchases' ? ['purchase'] : kind === 'sales' ? ['sale'] : kind === 'expenses' ? ['expense'] : null;
  const hits = s.txns.filter(x => (!party || x.partyId === party.id) && (!prod || x.productId === prod.id) && (!types || types.includes(x.type)) && x.at >= period.from && x.at < period.to)
    .sort((a, b) => b.at - a.at);
  const title = [party?.name, prod?.name, kind, period.label].filter(Boolean).join(' · ');
  if (!hits.length) return { ctx, replies: [{ intent: 'SEARCH_RECORDS', say: `No records found for ${title}.`, cards: [] }] };
  return { ctx, replies: [{ intent: 'SEARCH_RECORDS', say: `Found ${hits.length} record${hits.length > 1 ? 's' : ''} for ${title}. Total ${inr(hits.reduce((a, x) => a + x.amount, 0))}.`, cards: [{ kind: 'records', title, txnIds: hits.slice(0, 12).map(x => x.id) }] }] };
}

function editSaved(seg: string, ctx: Ctx, env: Env): Outcome {
  const { s } = env.get();
  const t = normalize(seg, s);
  const out = (say: string, c = ctx, cards: Card[] = []): Outcome => ({ ctx: c, replies: [{ intent: 'EDIT_SAVED_RECORD', say, cards }] });
  const typeWord = /\bpurchase\b/.test(t) ? 'purchase' : /\bsale\b/.test(t) ? 'sale' : /\bexpense\b/.test(t) ? 'expense' : /\bpayment\b/.test(t) ? 'payment' : null;
  const prod = s.products.find(p => [p.name, ...p.aliases].some(n => new RegExp(`\\b${n.toLowerCase()}\\b`).test(t)));
  const pool = (ctx.lastSavedIds.length ? s.txns.filter(x => ctx.lastSavedIds.includes(x.id)) : [...s.txns].sort((a, b) => b.at - a.at).slice(0, 1))
    .filter(x => !typeWord || x.type.startsWith(typeWord)).filter(x => !prod || x.productId === prod.id);
  if (!pool.length) return out('I could not find that record. Open Records to choose it.');
  if (pool.length > 1) return out(`Which one? ${pool.map(x => describeTxn(x, s)).join('; ')}. Name the product, for example "change the rice purchase quantity to 8".`);
  const txn = pool[0];
  if (/\b(delete|remove)\b/.test(t)) {
    const summary = `Delete ${describeTxn(txn, s)}?`;
    return out(`${summary} Say "confirm" to delete it, or "cancel".`, { ...ctx, pending: { kind: 'delete', txn, summary } }, [{ kind: 'confirm', text: summary }]);
  }
  const words = t.split(' ');
  const qIdx = words.findIndex((w, i) => /^\d/.test(w) && ['kg', 'g', 'litre', 'packet', 'piece', 'dozen', 'bag'].includes(words[i + 1]));
  const qty = qIdx >= 0 ? parseFloat(words[qIdx]) : /\bquantity\b/.test(t) ? parseFloat((/\b(?:to|is|as) (\d+(?:\.\d+)?)/.exec(t) ?? [])[1] ?? 'NaN') : NaN;
  const priceM = /\b(?:price|rate)\b.*?(\d+(?:\.\d+)?)/.exec(t);
  const totalM = /\b(?:total|amount)\b.*?(\d+(?:\.\d+)?)/.exec(t);
  const after: Txn = { ...txn };
  const d: Draft = { key: 'x', type: txn.type as Draft['type'], qty: txn.qty, rate: txn.rate, amount: txn.amount, paid: txn.paid ?? true, at: txn.at, note: '', source: '' };
  if (Number.isFinite(qty) && txn.qty) { d.qty = qty; d.amount = undefined; fillTotals(d); }
  else if (priceM && txn.qty) { d.rate = parseFloat(priceM[1]); d.amount = undefined; fillTotals(d); }
  else if (totalM) { d.amount = parseFloat(totalM[1]); d.rate = undefined; fillTotals(d); }
  else return out('What should I change — the quantity, the price or the total? For example "change that purchase quantity to 8 kg".');
  Object.assign(after, { qty: d.qty, rate: d.rate, amount: round2(d.amount ?? txn.amount) });
  const summary = `Change ${describeTxn(txn, s)} → ${describeTxn(after, s)}?`;
  return out(`${summary} Say "confirm" to update it, or "cancel".`, { ...ctx, pending: { kind: 'edit', before: txn, after, summary } }, [{ kind: 'confirm', text: summary }]);
}

export function describeTxn(t: Txn, s: State) {
  const p = s.products.find(x => x.id === t.productId);
  const party = s.parties.find(x => x.id === t.partyId)?.name;
  return `${TYPE_META[t.type].label.toLowerCase()}${p ? ` of ${qtyStr(t.qty ?? 0)} ${p.unit} ${p.name}` : ''} ${inr(t.amount)}${party ? ` (${party})` : ''}`;
}

/** If the text completes/corrects a row of the open sheet, apply it as a stable row change. Otherwise null. */
function followUpOutcome(text: string, ctx: Ctx, env: Env): Outcome | null {
  const p = ctx.pending;
  if (!p || (p.kind !== 'review' && p.kind !== 'duplicate') || !p.sheet) return null;
  const { s, derived } = env.get();
  const r = applyFollowUp(text, p.drafts, s);
  if (!r) return null;
  const intent: Intent = 'CORRECT_PENDING_ACTION';
  if (!r.ok) return { ctx, replies: [{ intent, say: r.question, cards: [{ kind: 'review' }] }] };
  const sheet: Sheet = { ...p.sheet, changes: [...p.sheet.changes, ...diffChanges(p.drafts, r.drafts)], heard: [...p.sheet.heard, { text, as: 'correction' }] };
  const drafts = computeRows(sheet, s, derived);
  const tot = sheetTotals(drafts);
  return { ctx: { ...ctx, pending: { ...p, kind: 'review', drafts, sheet } }, replies: [{ intent, say: `${r.message} ${tot.count} item${tot.count === 1 ? '' : 's'}, total ${inr(tot.total)}.`, cards: [{ kind: 'review' }] }] };
}

/* ---------------- live sheet: commands and live speech ---------------- */
function runSheetCommand(c: SheetCmd, ctx: Ctx, env: Env): Outcome {
  const p = ctx.pending;
  if (!p || (p.kind !== 'review' && p.kind !== 'duplicate') || !p.sheet) return { ctx, replies: [{ intent: 'UNKNOWN', say: 'There is no sheet open. Tell me what you bought or sold to start one.', cards: [] }] };
  const { s, derived } = env.get();
  const rows = p.drafts;
  const tot = sheetTotals(rows);
  const issues = draftIssues(rows, s, derived);
  const blocks = issues.filter(i => i.level === 'block');
  const nameOf = (key: string) => { const d = rows.find(x => x.key === key); return d ? (s.products.find(x => x.id === d.productId)?.name ?? d.productGuess ?? TYPE_META[d.type].label) : 'an item'; };
  const reply = (say: string, pending: Pending | null = p, intent: Intent = 'CORRECT_PENDING_ACTION'): Outcome => ({ ctx: { ...ctx, pending }, replies: [{ intent, say, cards: pending ? [{ kind: 'review' }] : [] }] });
  const counted = `${tot.count} item${tot.count === 1 ? '' : 's'}`;
  const heard = (text: string) => ({ ...p.sheet!, heard: [...p.sheet!.heard, { text, as: 'command' as const }] });
  switch (c.cmd) {
    case 'cancel': return reply(`Sheet cancelled. ${counted} discarded, nothing was saved.`, null, 'CANCEL_PENDING_ACTION');
    case 'total': return reply(`${counted}, total ${inr(tot.total)}.${blocks.length ? ` ${blocks.length} still need${blocks.length === 1 ? 's' : ''} attention.` : ''}`);
    case 'check': {
      const totalLine = `${counted}, total ${inr(tot.total)}.`;
      if (!issues.length) return reply(`No mistakes found. ${totalLine}`);
      const list = issues.slice(0, 4).map(i => `${nameOf(i.key)}: ${i.msg}`).join(' ');
      return reply(`${blocks.length ? `${blocks.length} problem${blocks.length > 1 ? 's' : ''} to fix` : 'No calculation mistakes'}${issues.length - blocks.length ? `, ${issues.length - blocks.length} note${issues.length - blocks.length > 1 ? 's' : ''}` : ''}. ${list} ${totalLine}`);
    }
    case 'col': {
      const cols = c.add ? [...new Set([...p.sheet.cols, c.col])] : p.sheet.cols.filter(x => x !== c.col);
      const label = c.col === 'status' ? 'Payment status' : c.col === 'date' ? 'Date' : 'Payment method';
      return reply(`${c.add ? 'Added' : 'Removed'} the ${label} column.`, { ...p, sheet: { ...heard(`${c.add ? 'add' : 'remove'} ${label} column`), cols } });
    }
    case 'finish':
    case 'excel': {
      const pending: Pending = { ...p, sheet: { ...p.sheet, excel: true } };
      const summary = `${counted}, total ${inr(tot.total)}.`;
      if (!rows.length) return reply('The sheet is empty. Tell me what you bought or sold first.');
      if (blocks.length) return reply(`${summary} Before I can save and make the Excel file: ${nameOf(blocks[0].key)} — ${blocks[0].msg}`, pending);
      // read back what is not known, so the shopkeeper confirms knowingly
      const noParty = rows.filter(d => (d.type === 'purchase' || d.type === 'sale') && !d.partyId && !d.partyName).map(d => nameOf(d.key));
      const assumed = rows.filter(d => d.partyFromContext).map(d => `${nameOf(d.key)} (${s.parties.find(x => x.id === d.partyId)?.name ?? d.partyName})`);
      const noPay = rows.filter(d => (d.type === 'purchase' || d.type === 'sale') && d.paid && !d.paidSaid).length;
      const notes = [
        noParty.length ? `Supplier not specified for ${noParty.join(', ')}.` : '',
        assumed.length ? `Supplier assumed from earlier for ${assumed.join(', ')} — correct me if wrong.` : '',
        noPay ? `Payment status not specified for ${noPay === tot.count ? 'all items' : `${noPay} item${noPay > 1 ? 's' : ''}`}.` : '',
      ].filter(Boolean).join(' ');
      return reply(`${summary}${notes ? ` ${notes}` : ''} Say "confirm" to save ${tot.count === 1 ? 'it' : 'them'} and create the Excel file, or tell me what to change.`, pending);
    }
  }
}

/**
 * Called while the user is still speaking, each time the speech engine finalises a new piece of text.
 * Builds the sheet progressively. Returns consumed=false when the text is not for the sheet
 * (e.g. a report request with no sheet open) so the caller can send it normally when the user finishes.
 */
export function liveIngest(delta: string, ctx: Ctx, env: Env): Outcome & { consumed: boolean } {
  const t = delta.trim();
  if (!t) return { ctx, replies: [], consumed: true };
  const p = ctx.pending;
  const open = p && (p.kind === 'review' || p.kind === 'duplicate') && p.sheet ? p : null;
  if (!open) {
    if (p) return { ctx, replies: [], consumed: false };
    if (classify(t, ctx).intent !== 'RECORD_TRANSACTION' || splitCommands(t).length > 1) return { ctx, replies: [], consumed: false };
    return { ...record(t, ctx, env, []), consumed: true };
  }
  const cmd = sheetCommand(t);
  if (cmd) return { ...runSheetCommand(cmd, ctx, env), consumed: true };
  if (isQuestion(t)) {
    const { s, derived } = env.get();
    return { ctx, replies: [{ intent: 'QUERY_BUSINESS_DATA', say: answerQuery(normalize(t, s), s, derived, env.now()), cards: [] }], consumed: true };
  }
  const { intent } = classify(t, ctx);
  if (intent === 'CORRECT_PENDING_ACTION' || intent === 'CANCEL_PENDING_ACTION' || intent === 'CONFIRM_PENDING_ACTION') return { ...run(intent, t, ctx, env, []), consumed: true };
  const fu = followUpOutcome(t, ctx, env);
  if (fu) return { ...fu, consumed: true };
  // anything else is more of the entry (sentences often arrive in pieces)
  return { ...record(t, ctx, env, []), consumed: true };
}

/** Rows for display while the user is still mid-sentence: confirmed rows + what the interim words would add. */
export function previewRows(ctx: Ctx, pendingText: string, env: Env): { rows: Draft[]; tentative: Set<string> } {
  const { s, derived } = env.get();
  const p = ctx.pending;
  const open = p && (p.kind === 'review' || p.kind === 'duplicate') && p.sheet ? p : null;
  const sheet = open?.sheet ?? null;
  const base: Draft[] = open ? open.drafts : [];
  const extra = pendingText.trim();
  if (!extra || sheetCommand(extra) || isQuestion(extra) || (sheet && isCorrection(extra))) return { rows: base, tentative: new Set() };
  if (!sheet && classify(extra, ctx).intent !== 'RECORD_TRANSACTION') return { rows: base, tentative: new Set() };
  const trial = computeRows({ ...(sheet ?? newSheet(env.now())), entry: sheet?.entry ? `${sheet.entry} ¶ ${extra}` : extra }, s, derived);
  const tentative = new Set<string>();
  trial.forEach(d => {
    const was = base.find(b => b.key === d.key);
    if (!was || JSON.stringify({ ...was, at: 0, source: '' }) !== JSON.stringify({ ...d, at: 0, source: '' })) tentative.add(d.key);
  });
  return { rows: trial, tentative };
}
