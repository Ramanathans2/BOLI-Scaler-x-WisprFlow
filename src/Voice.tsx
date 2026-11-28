import { useEffect, useMemo, useRef, useState } from 'react';
import { Mic, Pause, Play, Send, X, Eraser, Volume2, VolumeX, MicOff, Download, RotateCcw, FileSpreadsheet, MessageSquare, Clock } from 'lucide-react';
import { computeRows, diffChanges, emptyCtx, handle, liveIngest, previewRows, type Ctx, type Env, type Reply, type Screen } from './assistant';
import { reportFilename, workbookBytes, type Report } from './reports';
import { useStore, type Lang } from './store';
import { fmtClock, speakAsync, useVoiceSession, type TtsStatus, type VoiceStatus } from './speech';
import { LiveSheet } from './LiveSheet';
import { TxnRow } from './ui';
import { inr } from './store';
import type { Draft } from './parser';

const LANGS: { id: Lang; label: string; name: string }[] = [{ id: 'en-IN', label: 'EN', name: 'English' }, { id: 'hi-IN', label: 'हिं', name: 'Hindi' }, { id: 'ta-IN', label: 'த', name: 'Tamil' }];
const STATUS_LABEL: Record<VoiceStatus | 'processing' | 'transcript', string> = {
  unsupported: 'Voice input not available — type instead', ready: 'Ready', listening: 'Listening', paused: 'Paused',
  processing: 'Working…', transcript: 'Transcript ready — tap Send', error: 'Something went wrong', denied: 'Microphone blocked',
};
type Tts = TtsStatus | 'queued';
const TTS_LABEL: Record<Tts, string> = {
  queued: 'Will speak when the mic stops', speaking: 'Speaking…', spoken: 'Spoken', unsupported: 'Voice reply not supported in this browser',
  blocked: 'Voice reply did not play (browser blocked audio or has no voice)', error: 'Voice reply failed', off: 'Voice replies off', skipped: 'Voice reply stopped (newer reply)',
};

interface Turn { id: number; role: 'user' | 'boli'; text: string; replies?: Reply[]; tts?: Tts; via?: 'voice' | 'typed' | 'tap' | 'live' }

export function Speak({ onClose, onNavigate }: { onClose: () => void; onNavigate: (s: Screen) => void }) {
  const store = useStore();
  const { s } = store;
  const [ctx, setCtx] = useState<Ctx>(emptyCtx);
  const ctxRef = useRef(ctx);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const nextId = useRef(1);
  const urls = useRef<string[]>([]);
  const stopTts = useRef<() => void>(() => {});
  const thread = useRef<HTMLDivElement>(null);
  const deniedSpoken = useRef(false);
  const processed = useRef(0);          // characters of the transcript already turned into sheet rows
  const ttsQueue = useRef<number[]>([]); // replies waiting for the mic to stop

  const setContext = (c: Ctx) => { ctxRef.current = c; setCtx(c); };

  const env: Env = {
    get: store.snapshot,
    apply: store.apply,
    now: () => Date.now(),
    makeFile: (report: Report, version: number) => {
      try {
        const bytes = workbookBytes(report);
        const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = URL.createObjectURL(blob);
        urls.current.push(url);
        const filename = reportFilename(report, version);
        const a = document.createElement('a');
        a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
        return { ok: true, filename, url };
      } catch (e) { return { ok: false, error: (e as Error).message || 'unknown error' }; }
    },
  };

  const speakTurn = (id: number, text: string) => {
    if (!s.settings.speak) { setTurns(ts => ts.map(x => (x.id === id ? { ...x, tts: 'off' } : x))); return; }
    stopTts.current();
    stopTts.current = speakAsync(text, s.settings.lang, st => setTurns(ts => ts.map(x => (x.id === id ? { ...x, tts: st } : x))));
  };

  /** Add a user turn + BOLI's reply. While the mic is on, the reply is shown now and spoken later. */
  const addTurns = (userText: string, via: Turn['via'], replies: Reply[]) => {
    const say = replies.map(r => r.say).filter(Boolean).join(' ');
    const uid = nextId.current++, bid = nextId.current++;
    const live = v.status === 'listening';
    setTurns(ts => [...ts, { id: uid, role: 'user', text: userText, via }, ...(say ? [{ id: bid, role: 'boli' as const, text: say, replies, tts: (live ? 'queued' : undefined) as Tts | undefined }] : [])]);
    if (!say) return;
    if (live) ttsQueue.current.push(bid); else speakTurn(bid, say);
    const nav = replies.find(r => r.navigate)?.navigate;
    if (nav) setTimeout(() => onNavigate(nav), 600);
  };

  const respond = (text: string, via: Turn['via']) => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    const out = handle(t, ctxRef.current, env);
    setContext(out.ctx);
    setBusy(false);
    addTurns(t, via, out.replies);
  };

  const v = useVoiceSession(s.settings.lang, {
    onFinish: text => {
      // whatever was not already turned into rows while speaking is handled now
      const rest = text.slice(processed.current).trim();
      processed.current = 0;
      if (rest) {
        const live = liveIngest(rest, ctxRef.current, env);
        if (live.consumed) { setContext(live.ctx); addTurns(rest, 'voice', live.replies); }
        else respond(rest, 'voice');
      }
      v.cancel();
    },
  });
  const listening = v.status === 'listening';

  // LIVE: each time the speech engine finalises more words, fold them into the sheet right away
  useEffect(() => {
    if (!listening) return;
    const delta = v.text.slice(processed.current);
    if (!delta.trim()) return;
    const out = liveIngest(delta, ctxRef.current, env);
    if (!out.consumed) return; // not sheet material (e.g. a report request) — sent when the user finishes
    processed.current = v.text.length;
    setContext(out.ctx);
    // plain entries just become rows (logged under "What BOLI heard"); corrections, commands and questions get a reply
    if (out.replies.some(r => r.intent !== 'RECORD_TRANSACTION')) addTurns(delta.trim(), 'live', out.replies);
  }, [v.text, listening]); // eslint-disable-line react-hooks/exhaustive-deps

  // when the mic stops: drop text already used, then speak the replies that waited
  useEffect(() => {
    if (listening) return;
    if (processed.current > 0) { const rest = v.text.slice(processed.current); processed.current = 0; v.setText(rest.trim()); }
    const ids = ttsQueue.current.splice(0);
    if (ids.length) {
      setTurns(ts => {
        const last = ts.filter(x => ids.includes(x.id));
        const id = last[last.length - 1]?.id;
        const text = last.slice(-2).map(x => x.text).join(' ');
        if (id) setTimeout(() => speakTurn(id, text), 0);
        return ts.map(x => (ids.includes(x.id) && x.id !== id ? { ...x, tts: 'skipped' } : x));
      });
    }
  }, [listening]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = busy ? 'processing' : v.status === 'paused' && v.text && !v.notice ? 'transcript' : v.status;
  const pendingText = listening ? `${v.text.slice(processed.current)} ${v.interim}`.trim() : '';
  const preview = useMemo(() => previewRows(ctx, pendingText, env), [ctx, pendingText, s]); // eslint-disable-line react-hooks/exhaustive-deps

  // scroll to the newest reply / report — but not while rows are being dictated (the sheet scrolls to its newest row)
  useEffect(() => { if (!listening) thread.current?.scrollTo({ top: thread.current.scrollHeight, behavior: 'smooth' }); }, [turns.length, ctx.report?.version, !!ctx.pending]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { stopTts.current(); urls.current.forEach(u => URL.revokeObjectURL(u)); }, []);
  useEffect(() => {
    if (v.status === 'denied' && !deniedSpoken.current) {
      deniedSpoken.current = true;
      const msg = 'Your microphone permission is blocked. You can enable it in your browser settings, or type your request.';
      const id = nextId.current++;
      setTurns(ts => [...ts, { id, role: 'boli', text: msg }]);
      speakTurn(id, msg);
    }
  }, [v.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = ctx.pending;
  const sheetPending = pending && (pending.kind === 'review' || pending.kind === 'duplicate') ? pending : null;
  const showSheet = !!sheetPending || preview.rows.length > 0;

  const editRow = (key: string, next: Draft) => {
    const p = ctxRef.current.pending;
    if (!p || (p.kind !== 'review' && p.kind !== 'duplicate')) return;
    const cur = p.drafts.find(d => d.key === key);
    if (!cur) return;
    if (!p.sheet) { setContext({ ...ctxRef.current, pending: { ...p, drafts: p.drafts.map(d => (d.key === key ? next : d)) } }); return; }
    const sheet = { ...p.sheet, changes: [...p.sheet.changes, ...diffChanges([cur], [next])] };
    const { s: st, derived } = store.snapshot();
    setContext({ ...ctxRef.current, pending: { ...p, sheet, drafts: computeRows(sheet, st, derived) } });
  };
  const removeRow = (key: string) => {
    const p = ctxRef.current.pending;
    if (!p || (p.kind !== 'review' && p.kind !== 'duplicate')) return;
    if (!p.sheet) { setContext({ ...ctxRef.current, pending: { ...p, drafts: p.drafts.filter(d => d.key !== key) } }); return; }
    const sheet = { ...p.sheet, changes: [...p.sheet.changes, { t: 'remove' as const, key }] };
    const { s: st, derived } = store.snapshot();
    const drafts = computeRows(sheet, st, derived);
    setContext({ ...ctxRef.current, pending: drafts.length ? { ...p, sheet, drafts } : null });
  };

  const reset = () => {
    if (pending && !confirm('Discard the unsaved sheet and start a new conversation?')) return;
    stopTts.current(); v.cancel(); processed.current = 0; setContext(emptyCtx()); setTurns([]);
  };
  const close = () => {
    if (pending && !confirm('You have an unsaved sheet. Close and discard it?')) return;
    stopTts.current(); v.cancel(); onClose();
  };

  return (
    <div className="speak" role="dialog" aria-label="Talk to BOLI">
      <div className="speak-top">
        <div className="langs" role="radiogroup" aria-label="Speech language">
          {LANGS.map(l => (
            <button key={l.id} role="radio" aria-label={l.name} title={l.name} aria-checked={s.settings.lang === l.id} className={s.settings.lang === l.id ? 'on' : ''} disabled={listening}
              onClick={() => store.apply({ t: 'settings', s: { lang: l.id } })}>{l.label}</button>
          ))}
        </div>
        <div className="top-icons">
          <button className="icon-btn" onClick={() => store.apply({ t: 'settings', s: { speak: !s.settings.speak } })} aria-label={s.settings.speak ? 'Turn voice replies off' : 'Turn voice replies on'} aria-pressed={s.settings.speak}>
            {s.settings.speak ? <Volume2 size={18} /> : <VolumeX size={18} />}
          </button>
          <button className="icon-btn" onClick={reset} aria-label="New conversation" disabled={!turns.length && !ctx.report}><RotateCcw size={18} /></button>
          <button className="icon-btn" onClick={close} aria-label="Close"><X size={20} /></button>
        </div>
      </div>

      <div className="thread" ref={thread} aria-live="polite" data-testid="thread">
        {turns.length === 0 && !showSheet && <Intro onPick={t => respond(t, 'tap')} />}
        {turns.map(t => t.role === 'user' ? (
          <div key={t.id} className={`turn user ${t.via === 'live' ? 'live' : ''}`} data-testid="turn-user"><p>{t.text}</p><small>{t.via === 'voice' || t.via === 'live' ? 'You said' : t.via === 'tap' ? 'You chose' : 'You typed'}</small></div>
        ) : (
          <div key={t.id} className="turn boli" data-testid="turn-boli">
            <p>{t.text}</p>
            {t.replies?.flatMap(r => r.cards).filter(c => c.kind === 'records').map((c, i) => c.kind === 'records' && (
              <div key={i} className="card mini">{c.txnIds.map(id => { const tx = s.txns.find(x => x.id === id); return tx ? <TxnRow key={id} t={tx} /> : null; })}</div>
            ))}
            <small className={`tts ${t.tts ?? ''}`} data-testid="tts">{t.tts ? <>{t.tts === 'queued' ? <Clock size={12} /> : t.tts === 'spoken' || t.tts === 'speaking' ? <Volume2 size={12} /> : <VolumeX size={12} />} {TTS_LABEL[t.tts]}</> : s.settings.speak ? 'Preparing voice reply…' : ''}</small>
          </div>
        ))}

        {showSheet && (
          <LiveSheet rows={sheetPending && !preview.rows.length ? sheetPending.drafts : preview.rows} tentative={preview.tentative}
            sheet={sheetPending?.sheet ?? null} listening={listening} duplicate={sheetPending?.kind === 'duplicate'}
            onEdit={editRow} onRemove={removeRow} onSay={t => respond(t, 'tap')} />
        )}
        {(pending?.kind === 'edit' || pending?.kind === 'delete') && (
          <div className="confirm-card" data-testid="confirm-card">
            <p className="eyebrow">Waiting for your confirmation</p>
            <p>{pending.summary}</p>
            <div className="row2"><button className="btn ghost" onClick={() => respond('cancel', 'tap')}>Cancel</button><button className="btn primary" onClick={() => respond('confirm', 'tap')}>Confirm</button></div>
          </div>
        )}
        {ctx.report && <ReportCard rs={ctx.report} onSay={t => respond(t, 'tap')} />}
      </div>

      <div className="dock">
        <div className="speak-status" data-testid="voice-status" data-status={shown}>
          <span className={`status-dot ${listening ? 'live' : ''} ${v.status === 'denied' || v.status === 'error' ? 'bad' : ''}`} />
          <span>{STATUS_LABEL[shown]}</span>
          {(listening || v.elapsedMs > 0) && <span className="timer">{fmtClock(v.elapsedMs)}</span>}
        </div>
        {v.error && <div className="msg error" role="alert"><MicOff size={16} /><span>{v.error}</span></div>}
        {v.notice && !v.error && <div className="msg warn" role="status">{v.notice}</div>}
        {listening ? (
          <p className="transcript live" data-testid="transcript">{v.text.slice(processed.current)}{v.text.slice(processed.current) && v.interim ? ' ' : ''}<span className="interim">{v.interim}</span>
            {!v.text.slice(processed.current) && !v.interim && <span className="placeholder">{showSheet ? 'Keep speaking — rows appear above' : 'Listening… speak naturally'}</span>}</p>
        ) : (
          <textarea className="transcript edit" data-testid="transcript-input" value={v.text} rows={2} onChange={e => v.setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (v.text.trim()) { respond(v.text, 'typed'); v.cancel(); } } }}
            placeholder={pending ? 'Speak or type: more items, a correction, “finish the sheet”, “confirm”…' : 'Tap the mic and speak — or type here'} aria-label="Your request — speak or type" />
        )}
        <div className="controls">
          <button className="ctl" onClick={() => { v.cancel(); processed.current = 0; }} disabled={!v.text && !listening} aria-label="Discard what I said"><X size={20} /><span>Discard</span></button>
          {listening
            ? <button className="ctl" onClick={v.pause} aria-label="Pause"><Pause size={20} /><span>Pause</span></button>
            : <button className="ctl" onClick={() => { v.clearError(); v.resume(); }} disabled={!v.supported || v.status === 'denied' || !v.text} aria-label="Resume"><Play size={20} /><span>Resume</span></button>}
          {listening ? (
            <button className="mic live" data-testid="mic" onClick={v.finish} aria-label="Done — send"><Send size={28} /></button>
          ) : (
            <button className="mic" data-testid="mic" onClick={() => { stopTts.current(); v.clearError(); v.text ? v.resume() : v.start(); }} disabled={!v.supported || v.status === 'denied'} aria-label={v.text ? 'Continue speaking' : 'Start speaking'}><Mic size={30} /></button>
          )}
          <button className="ctl primary" onClick={() => { if (listening) v.finish(); else if (v.text.trim()) { respond(v.text, 'typed'); v.cancel(); } }} disabled={busy || (!v.text && !listening)} aria-label="Send"><Send size={20} /><span>Send</span></button>
          <button className="ctl" onClick={() => v.setText('')} disabled={listening || !v.text} aria-label="Clear text"><Eraser size={20} /><span>Clear</span></button>
        </div>
        <p className="hint">{listening ? (showSheet ? 'Rows are added as you speak. Tap the big button when done.' : 'Tap the big button when you finish speaking.') : 'Tap the mic, speak, then tap again to send.'}</p>
      </div>
    </div>
  );
}

function Intro({ onPick }: { onPick: (t: string) => void }) {
  const ex = [
    "Record that I bought 10 kilos of rice from Kumar for 500 rupees, 5 kilos of sugar for 250 rupees, and 2 litres of oil for 360 rupees. Then prepare today's purchase report in Excel.",
    'Sold 3 kg rice to Ravi at 60 per kg on udhaar',
    'How much did I sell today?',
    'Who owes me money?',
  ];
  return (
    <div className="intro">
      <p className="eyebrow"><MessageSquare size={13} /> Talk to BOLI</p>
      <h2>Say what happened in your shop.</h2>
      <p className="muted">Speak your purchases and sales — a spreadsheet builds while you talk. Correct it by voice, say “finish the sheet”, then “confirm” to save it and get the Excel file.</p>
      <div className="examples">{ex.map(e => <button key={e} onClick={() => onPick(e)}>{e}</button>)}</div>
    </div>
  );
}

function ReportCard({ rs, onSay }: { rs: NonNullable<Ctx['report']>; onSay: (t: string) => void }) {
  const r = rs.report;
  const preview = r.rows.slice(0, 6);
  const suggestions = r.spec.kind === 'purchases'
    ? ['Show only unpaid purchases', 'Sort by highest amount', 'Add supplier phone numbers', 'Add a separate sheet for each supplier', 'Remove the last column', 'Generate the report again']
    : ['Sort by highest amount', 'Show only unpaid', 'Add phone numbers', 'Generate the report again'];
  return (
    <section className="report-card" data-testid="report-card">
      <div className="report-head">
        <FileSpreadsheet size={20} />
        <div>
          <p className="eyebrow">{rs.file ? `Excel · version ${rs.version}` : 'Report preview'}</p>
          <h3>{r.title}</h3>
        </div>
      </div>
      {rs.changes.length > 0 && <p className="small muted">Changed: {rs.changes.join(', ')}</p>}
      <div className="report-stats">
        <span><b>{r.count}</b> {r.spec.kind === 'khata' ? 'people' : r.spec.kind === 'stock' ? 'products' : 'transactions'}</span>
        {r.spec.options.includeTotal && <span>Total <b>{inr(r.total)}</b></span>}
      </div>
      {r.count > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr>{r.columns.map(c => <th key={c.key}>{c.label.replace(' (₹)', '')}</th>)}</tr></thead>
            <tbody>{preview.map((row, i) => <tr key={i}>{r.columns.map(c => <td key={c.key}>{c.money && typeof row[c.key] === 'number' ? inr(row[c.key] as number) : String(row[c.key] ?? '')}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
      {r.count > preview.length && <p className="small muted">+{r.count - preview.length} more rows in the file</p>}
      {rs.file?.url ? (
        <a className="btn primary block" href={rs.file.url} download={rs.file.filename} data-testid="download"><Download size={18} /> Download {rs.file.filename}</a>
      ) : r.count > 0 ? (
        <button className="btn primary block" onClick={() => onSay('make it Excel')}><FileSpreadsheet size={18} /> Make it Excel</button>
      ) : null}
      <p className="small muted">Change it by voice:</p>
      <div className="chips wrap">{suggestions.map(x => <button key={x} onClick={() => onSay(x)}>{x}</button>)}</div>
    </section>
  );
}
