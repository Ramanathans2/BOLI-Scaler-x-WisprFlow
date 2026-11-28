import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Mic, Pause, Play } from 'lucide-react';
import { classify, emptyCtx, splitCommands } from './assistant';
import { parseUtterance, describeDraft, draftIssues } from './parser';
import { useStore, inr } from './store';

/* BOLI product showcase — editorial, factual. No invented statistics. */

const EXAMPLE = 'I bought 10 kilos of rice from Kumar for 500 rupees, 5 kilos of sugar for 250 rupees, and 2 litres of oil for 360 rupees. Then prepare today\'s purchase report in Excel.';

// Wispr Flow column: only what wisprflow.ai and its docs state (dictation across apps, personal dictionary, 100+ languages).
const COMPARE: [string, string, string, string][] = [
  ['What it is for', 'Recording by hand in a notebook or ledger', 'Turning speech into polished text in any app', 'Turning speech into shop transactions and reports'],
  ['Where it works', 'On paper', 'Across apps on desktop and mobile', 'Inside BOLI'],
  ['Personal vocabulary', '—', 'Personal dictionary that learns your corrections', 'Shop vocabulary for local product and people names'],
  ['Corrections', 'Strike out and rewrite', 'Cleans up and edits dictated text', '“Make the sugar 6 kilos” updates the right row'],
  ['Languages', 'Any', '100+ languages; Hinglish selectable', 'English, Hindi, Tamil recognition; mixed words understood'],
  ['Stock, khata, reports', 'Kept and totalled by hand', 'Not its purpose — the text goes where you dictate it', 'Updated automatically from what you say'],
  ['Checks before saving', 'Depends on the person', 'Not applicable', 'Flags missing or unclear prices, items and names; saves only on “confirm”'],
];

type Status = 'now' | 'partial' | 'planned';
const STATUS: Record<Status, string> = { now: 'Available in the prototype', partial: 'Partly available', planned: 'Planned' };

export function Showcase({ back }: { back: () => void }) {
  useEffect(() => { window.scrollTo({ top: 0 }); }, []);
  return (
    <article className="sc" data-testid="showcase">
      <nav className="sc-top">
        <button className="btn ghost sm" onClick={back}><ArrowLeft size={16} /> Back to BOLI</button>
        <span className="sc-mark">BOLI</span>
      </nav>

      {/* 1 — Hero */}
      <header className="sc-hero">
        <div className="sc-hero-text">
          <p className="sc-kicker">Voice-first business assistant</p>
          <h1>Your shop. Your voice. Everything handled.</h1>
          <p className="sc-lede">BOLI is a voice-first business assistant designed to help India’s small retailers manage everyday shop operations through natural conversation.</p>
        </div>
        <HeroArt />
      </header>

      {/* 2 — Problem */}
      <section className="sc-sec">
        <SecHead n="01" title="The problem" lead="A kirana shop runs on dozens of small transactions a day. Keeping track of them is a second job." />
        <ol className="sc-list">
          <li><b>Manual transaction entry.</b> Every sale, purchase and expense has to be written or typed, usually while serving the next customer.</li>
          <li><b>Paper-based bookkeeping.</b> Notebooks are quick to write in but hard to total, search or correct.</li>
          <li><b>Inventory is hard to track.</b> Stock levels live in the shopkeeper’s memory until something runs out.</li>
          <li><b>Customer credit (udhaar).</b> Who owes what is spread across pages and conversations.</li>
          <li><b>Reports take time.</b> Adding up a day or a week — or making a sheet for a supplier — means rereading everything.</li>
          <li><b>Software assumes a desk.</b> Most tools expect someone to navigate several screens and fill forms with both hands free.</li>
        </ol>
      </section>

      {/* 3 — Solution */}
      <section className="sc-sec">
        <SecHead n="02" title="Our solution" lead="The shopkeeper speaks the way they already talk about the business. BOLI does the rest — and checks before it saves." />
        <div className="sc-steps">
          {[['Speak', 'Several purchases, sales and expenses in one sentence, in English, Hindi or Tamil-English.'],
            ['Understand', 'BOLI works out what happened: items, quantities, prices, supplier or customer, payment.'],
            ['Check', 'Missing or unclear details are flagged. Nothing is saved until the shopkeeper says “confirm”.'],
            ['Act and reply', 'Records, stock and khata are updated, reports are made, and BOLI answers out loud.']].map(([t, d], i) => (
            <div key={t} className="sc-step"><span>{i + 1}</span><h3>{t}</h3><p>{d}</p></div>
          ))}
        </div>
      </section>

      {/* 4 — How it works */}
      <section className="sc-sec">
        <SecHead n="03" title="How BOLI works" lead="Tap a stage, or press play. The outputs below are produced live by the BOLI engine running on this page, from the example sentence." />
        <Pipeline />
      </section>

      {/* 5 — Capabilities */}
      <section className="sc-sec">
        <SecHead n="04" title="Core capabilities" lead="What works in this prototype today, and what is still ahead." />
        <ul className="sc-caps">
          {([
            ['Voice bookkeeping', 'Purchases, sales, expenses and payments recorded by speaking.', 'now'],
            ['Many transactions in one sentence', 'Split, understood and reviewed separately; unpunctuated speech handled.', 'now'],
            ['Live spreadsheet while speaking', 'Rows appear and update as you talk; corrections by voice.', 'now'],
            ['Inventory', 'Stock recalculated from every purchase, sale and adjustment.', 'now'],
            ['Customer and supplier khata', 'Udhaar, supplier dues, payments and balances.', 'now'],
            ['Business questions', '“How much did I sell today?”, “Who owes me money?”', 'now'],
            ['Excel reports by voice', 'Generated from saved records; changed with follow-up commands.', 'now'],
            ['Voice navigation', '“Open the stock screen.”', 'now'],
            ['Multilingual conversation', 'English, Hindi and Tamil speech recognition through the browser; mixed Hinglish/Tamil-English words understood. Full Hindi and Tamil grammar is not yet.', 'partial'],
            ['Offline voice', 'Recognition currently needs the browser’s online speech service.', 'planned'],
            ['Multi-device sync', 'Data currently stays in one browser on one device.', 'planned'],
          ] as [string, string, Status][]).map(([t, d, st]) => (
            <li key={t}><span className={`sc-pill ${st}`}>{STATUS[st]}</span><div><h3>{t}</h3><p>{d}</p></div></li>
          ))}
        </ul>
      </section>

      {/* 6 — Comparison */}
      <section className="sc-sec">
        <SecHead n="05" title="How BOLI compares" lead="Different tools for different jobs. Wispr Flow is a general-purpose voice dictation tool; BOLI is a voice tool for running a shop." />
        <div className="sc-table-wrap">
          <table className="sc-table">
            <thead><tr><th /><th>Manual bookkeeping</th><th>General voice dictation (e.g. Wispr Flow)</th><th className="boli">BOLI</th></tr></thead>
            <tbody>
              {COMPARE.map(([q, manual, flow, boli]) => (
                <tr key={q}><th>{q}</th><td data-label="Manual bookkeeping">{manual}</td><td data-label="Wispr Flow (dictation)">{flow}</td><td data-label="BOLI" className="boli">{boli}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="sc-note">Wispr Flow details are from its official site and documentation (wisprflow.ai). BOLI’s difference is not better dictation — it is executing business actions from what was said.</p>
      </section>

      {/* 7 — Roadmap */}
      <section className="sc-sec">
        <SecHead n="06" title="Roadmap" lead="Where BOLI is, and where it is going." />
        <ol className="sc-road">
          {([
            ['Voice bookkeeping and transaction understanding', 'now'],
            ['Inventory and customer / supplier khata', 'now'],
            ['Voice-generated Excel reports and business intelligence', 'partial'],
            ['Reliable multilingual conversations', 'partial'],
            ['Multi-device access, cloud sync and retail integrations', 'planned'],
          ] as [string, Status][]).map(([t, st], i) => (
            <li key={t} className={st}><span className="sc-road-dot" /><p className="sc-road-n">Stage {i + 1}</p><h3>{t}</h3><span className={`sc-pill ${st}`}>{st === 'now' ? 'Current' : st === 'partial' ? 'In progress' : 'Future'}</span></li>
          ))}
        </ol>
        <p className="sc-note">Stage 3: Excel reports and voice changes work today; deeper business insights are still to come. Stage 4: recognition works in three languages; natural Hindi and Tamil sentences are not yet fully understood.</p>
      </section>

      {/* 8 — Impact */}
      <section className="sc-sec">
        <SecHead n="07" title="Expected impact" lead="What BOLI aims to change. These are goals to be measured with shopkeepers, not results already proven." />
        <ul className="sc-aims">
          <li><b>Less manual entry.</b> One spoken sentence instead of several forms.</li>
          <li><b>Bookkeeping that is easier to start.</b> No screens to learn — speaking is the interface.</li>
          <li><b>Fewer forgotten details.</b> BOLI asks about missing prices, suppliers and amounts at the moment they are said.</li>
          <li><b>More time for customers.</b> Totals, dues and reports are a question away.</li>
        </ul>
      </section>

      {/* 9 — Go to market */}
      <section className="sc-sec">
        <SecHead n="08" title="Go-to-market vision" lead="Start small, learn from real shops, then widen." />
        <ol className="sc-gtm">
          <li><span>1</span>Start with small independent kirana shops.</li>
          <li><span>2</span>Validate the experience with shopkeepers in their own shops.</li>
          <li><span>3</span>Improve local-language recognition from what is learned.</li>
          <li><span>4</span>Expand to small retail stores and other neighbourhood businesses.</li>
          <li><span>5</span>Explore integrations with billing, inventory and payment systems.</li>
        </ol>
      </section>

      {/* 10 — Vision */}
      <section className="sc-final">
        <blockquote>“A shopkeeper should not need to learn complicated software to manage a shop. They should simply speak, and BOLI should get the work done.”</blockquote>
        <button className="btn primary" onClick={back}><Mic size={18} /> Return to BOLI</button>
      </section>
    </article>
  );
}

function SecHead({ n, title, lead }: { n: string; title: string; lead: string }) {
  return <div className="sc-head"><span className="sc-n">{n}</span><h2>{title}</h2><p>{lead}</p></div>;
}

/* ---------- interactive pipeline, driven by the real engine ---------- */
const STAGES = [
  ['Voice input', 'The shopkeeper taps the mic and speaks naturally — no special phrasing.'],
  ['Speech recognition', 'The browser’s speech service turns audio into text. BOLI keeps confirmed and still-uncertain words apart and never duplicates a phrase.'],
  ['Intent and entities', 'The sentence is split into commands, each command is classified, and each transaction is broken into product, quantity, unit, price, supplier and payment.'],
  ['Conversation context', 'BOLI remembers what is pending, the open report and the last saved records — so “that purchase” or “make it 6 kilos” has a meaning.'],
  ['Business action engine', 'Each understood intent maps to a real action: record, correct, confirm, ask, report, export.'],
  ['Validation and confirmation', 'Missing or unclear values are flagged. Nothing financial is saved until the shopkeeper confirms.'],
  ['Business data', 'Records, stock, khata balances and reports are updated from one store on the device.'],
  ['Spoken response', 'BOLI answers out loud and shows the same answer on screen.'],
] as const;

function Pipeline() {
  const { s, derived } = useStore();
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => setI(x => { if (x >= STAGES.length - 1) { setPlaying(false); return x; } return x + 1; }), 2200);
    return () => clearInterval(id);
  }, [playing]);

  // real engine output for the example
  const live = useMemo(() => {
    const parts = splitCommands(EXAMPLE);
    const intents = parts.map(p => classify(p, emptyCtx()).intent);
    const r = parseUtterance(parts[0].replace(/^i\s+/i, 'I '), s, derived);
    const drafts = r.kind === 'drafts' ? r.drafts : [];
    const issues = draftIssues(drafts, s, derived);
    const total = drafts.reduce((a, d) => a + (d.amount ?? 0), 0);
    return { parts, intents, drafts, issues, total };
  }, [s, derived]);

  const out: React.ReactNode[] = [
    <p key={0} className="sc-quote">“{EXAMPLE}”</p>,
    <p key={1} className="sc-mono">{EXAMPLE.toLowerCase().replace(/[.,]/g, '')}</p>,
    <div key={2}>{live.parts.map((p, k) => <p key={k} className="sc-mono"><b>{live.intents[k]}</b> · {p}</p>)}<ul className="sc-mini">{live.drafts.map(d => <li key={d.key}>{describeDraft(d, s)}</li>)}</ul></div>,
    <p key={3}>Pending: <b>{live.drafts.length} unsaved purchases</b> · waiting: <b>purchase report in Excel</b> (runs after confirmation)</p>,
    <p key={4}>Actions queued: <b>record {live.drafts.length} purchases</b> → <b>build today’s purchase report</b> → <b>write .xlsx</b></p>,
    <div key={5}><p>{live.issues.filter(x => x.level === 'block').length ? `${live.issues.filter(x => x.level === 'block').length} problems to fix` : 'No blocking problems.'} {live.issues.filter(x => x.level === 'warn').length} note(s):</p><ul className="sc-mini">{live.issues.slice(0, 3).map((x, k) => <li key={k}>{x.msg}</li>)}</ul><p>BOLI waits for “confirm”.</p></div>,
    <p key={6}>On confirmation: {live.drafts.length} purchase records saved, stock updated, Excel built from those records — total <b>{inr(live.total)}</b>.</p>,
    <p key={7} className="sc-quote">“Three purchases detected. Say ‘confirm’ to save… Your Excel report is ready.”</p>,
  ];

  return (
    <div className="sc-pipe">
      <ol className="sc-nodes" role="tablist" aria-label="BOLI pipeline stages">
        {STAGES.map(([t], k) => (
          <li key={t}><button role="tab" aria-selected={i === k} className={`${i === k ? 'on' : ''} ${k < i ? 'done' : ''}`} onClick={() => { setPlaying(false); setI(k); }}>
            <span className="sc-node-n">{k + 1}</span>{t}</button>{k < STAGES.length - 1 && <ArrowRight size={14} className="sc-arrow" aria-hidden />}</li>
        ))}
      </ol>
      <div className="sc-stage" role="tabpanel" aria-live="polite">
        <div className="sc-stage-head">
          <h3>{i + 1}. {STAGES[i][0]}</h3>
          <button className="btn ghost sm" onClick={() => { if (i >= STAGES.length - 1) setI(0); setPlaying(p => !p); }}>{playing ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Play the flow</>}</button>
        </div>
        <p>{STAGES[i][1]}</p>
        <div className="sc-out"><p className="sc-out-label">Output for the example</p>{out[i]}</div>
      </div>
    </div>
  );
}

/* ---------- hero illustration (original, geometric) ---------- */
function HeroArt() {
  return (
    <svg className="sc-art" viewBox="0 0 420 320" role="img" aria-label="A shopkeeper at the counter speaks; BOLI turns the words into spreadsheet rows">
      <rect x="0" y="0" width="420" height="320" rx="20" fill="var(--surface)" stroke="var(--line)" />
      {/* shelves */}
      {[48, 92, 136].map(y => <line key={y} x1="24" x2="196" y1={y} y2={y} stroke="var(--line-strong)" strokeWidth="2" />)}
      {[[34, 28, 'var(--orange)'], [58, 24, 'var(--cobalt)'], [86, 30, 'var(--ink-2)'], [120, 26, 'var(--green)'], [150, 22, 'var(--orange)'],
        [38, 72, 'var(--green)'], [70, 68, 'var(--ink-2)'], [104, 74, 'var(--cobalt)'], [140, 70, 'var(--orange)'],
        [40, 116, 'var(--cobalt)'], [78, 112, 'var(--orange)'], [118, 118, 'var(--green)'], [156, 114, 'var(--ink-2)']].map(([x, y, c], k) =>
        <rect key={k} x={x as number} y={(y as number) - 2} width="18" height="20" rx="3" fill={c as string} opacity=".85" />)}
      {/* shopkeeper */}
      <circle cx="110" cy="182" r="22" fill="var(--ink)" />
      <path d="M70 262 q40 -58 80 0 z" fill="var(--ink)" />
      {/* counter */}
      <rect x="20" y="250" width="200" height="46" rx="6" fill="var(--surface-2)" stroke="var(--line-strong)" />
      {/* voice waves */}
      {[0, 1, 2].map(k => <path key={k} d={`M${146 + k * 14} ${170 - k * 8} q${10 + k * 4} ${12 + k * 8} 0 ${24 + k * 16}`} fill="none" stroke="var(--cobalt)" strokeWidth="3" strokeLinecap="round" opacity={1 - k * 0.25} />)}
      {/* phone with sheet */}
      <rect x="240" y="40" width="156" height="244" rx="18" fill="var(--bg)" stroke="var(--ink)" strokeWidth="3" />
      <rect x="254" y="58" width="128" height="34" rx="8" fill="var(--surface)" stroke="var(--line)" />
      <circle cx="270" cy="75" r="8" fill="var(--cobalt)" />
      <rect x="284" y="70" width="84" height="10" rx="5" fill="var(--line-strong)" />
      {[0, 1, 2].map(k => (
        <g key={k} transform={`translate(254 ${106 + k * 40})`}>
          <rect width="128" height="32" rx="7" fill={k === 2 ? 'var(--green-soft)' : 'var(--surface)'} stroke="var(--line)" />
          <rect x="10" y="11" width={[46, 40, 34][k]} height="10" rx="5" fill="var(--ink-2)" />
          <rect x="88" y="11" width="30" height="10" rx="5" fill="var(--cobalt)" />
        </g>
      ))}
      <rect x="254" y="232" width="128" height="34" rx="10" fill="var(--cobalt)" />
      <rect x="290" y="244" width="56" height="10" rx="5" fill="#fff" opacity=".9" />
    </svg>
  );
}
