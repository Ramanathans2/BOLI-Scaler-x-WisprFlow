/* ============================================================
 * Voice session engine (speech capture only — no parsing, no saving).
 * Wraps the browser Web Speech API with an explicit lifecycle:
 *   ready → listening ⇄ paused → (finish) → caller processes the text
 * - Final results are accumulated across recognition events and sessions.
 * - Interim words are kept separate and never overwrite accepted text.
 * - Cumulative / repeated fragments (seen on some Android Chrome builds) are de-duplicated.
 * - If the browser stops recognition on its own, the transcript is kept and the
 *   user can Resume or Finish. There is NO automatic restart.
 * ============================================================ */
import { useCallback, useEffect, useRef, useState } from 'react';

export type VoiceStatus = 'unsupported' | 'ready' | 'listening' | 'paused' | 'error' | 'denied';

export interface VoiceState {
  status: VoiceStatus;
  /** Accepted transcript (final results + any edits). */
  text: string;
  /** Words the engine is still unsure about — shown separately. */
  interim: string;
  elapsedMs: number;
  /** Short message about what just happened (e.g. "Microphone stopped by the browser"). */
  notice: string | null;
  error: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
export const getRecognitionCtor = (): Any =>
  typeof window === 'undefined' ? undefined : (window as Any).SpeechRecognition || (window as Any).webkitSpeechRecognition;

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();

/** Merge recognition fragments without duplicating words.
 *  - "i bought" then "i bought 4 kg rice" → keeps only the longer (cumulative result)
 *  - a fragment already contained at the end of the previous one is dropped
 *  - a fragment that overlaps the tail of the previous one is joined at the overlap */
export function mergeFragments(fragments: string[]): string {
  const out: string[] = [];
  for (const raw of fragments) {
    const f = raw.trim();
    if (!f) continue;
    const prev = out[out.length - 1];
    if (prev !== undefined) {
      const np = norm(prev), nf = norm(f);
      if (nf === np || np.endsWith(nf)) continue;
      if (nf.startsWith(np)) { out[out.length - 1] = f; continue; }
      // word overlap: "… 4 kg rice" + "rice from Kumar" → "… 4 kg rice from Kumar"
      const pw = prev.split(/\s+/), fw = f.split(/\s+/);
      let overlap = 0;
      for (let k = Math.min(pw.length, fw.length, 6); k >= 2; k--) {
        if (norm(pw.slice(-k).join(' ')) === norm(fw.slice(0, k).join(' '))) { overlap = k; break; }
      }
      if (overlap) { out[out.length - 1] = [...pw, ...fw.slice(overlap)].join(' '); continue; }
    }
    out.push(f);
  }
  return out.join(' ');
}

const joinText = (a: string, b: string) => mergeFragments([a, b].filter(Boolean));

const ERRORS: Record<string, { status: VoiceStatus; msg: string }> = {
  'not-allowed': { status: 'denied', msg: 'Microphone permission was denied. Allow the microphone for this site in your browser settings, or type below.' },
  'service-not-allowed': { status: 'denied', msg: 'This browser does not allow speech recognition here. Type below instead.' },
  'audio-capture': { status: 'error', msg: 'No microphone was found. Check that one is connected, or type below.' },
  network: { status: 'error', msg: 'Speech recognition needs an internet connection in this browser. Check your connection and try again, or type below.' },
  'language-not-supported': { status: 'error', msg: 'This language is not supported by your browser\'s speech engine. Switch language or type below.' },
};

export function useVoiceSession(lang: string, opts: { onFinish?: (text: string) => void } = {}) {
  const Ctor = getRecognitionCtor();
  const [st, setSt] = useState<VoiceState>({ status: Ctor ? 'ready' : 'unsupported', text: '', interim: '', elapsedMs: 0, notice: null, error: Ctor ? null : 'Speech recognition is not available in this browser. Use Chrome or Edge, or type your entry below.' });
  const rec = useRef<Any>(null);
  const base = useRef('');          // text accepted before the current recognition session
  const finals = useRef<string[]>([]); // final results of the current session, by result index
  const intent = useRef<'pause' | 'finish' | 'cancel' | null>(null);
  const startedAt = useRef<number | null>(null);
  const banked = useRef(0);         // listening time from earlier sessions
  const onFinish = useRef(opts.onFinish);
  onFinish.current = opts.onFinish;
  const textRef = useRef('');

  const sessionText = () => joinText(base.current, mergeFragments(finals.current.filter(Boolean)));

  // timer
  useEffect(() => {
    if (st.status !== 'listening') return;
    const id = window.setInterval(() => setSt(s => ({ ...s, elapsedMs: banked.current + (startedAt.current ? Date.now() - startedAt.current : 0) })), 250);
    return () => clearInterval(id);
  }, [st.status]);

  const stopClock = () => { if (startedAt.current) banked.current += Date.now() - startedAt.current; startedAt.current = null; };

  const begin = useCallback(() => {
    if (!Ctor) return;
    if (rec.current) return; // never run two sessions at once
    window.speechSynthesis?.cancel();
    const r = new Ctor();
    r.lang = lang;
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;
    base.current = textRef.current;
    finals.current = [];
    intent.current = null;
    let lastInterim = '';
    let errored: string | null = null;

    r.onresult = (e: Any) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) finals.current[i] = res[0].transcript;
        else interim += ' ' + res[0].transcript;
      }
      const text = sessionText();
      textRef.current = text;
      // don't show interim words that are already part of the accepted text
      let shown = interim.trim();
      if (shown && norm(text).endsWith(norm(shown))) shown = '';
      lastInterim = shown;
      setSt(s => ({ ...s, text, interim: shown }));
    };
    r.onerror = (e: Any) => {
      if (e.error === 'aborted') return;
      if (e.error === 'no-speech') { setSt(s => ({ ...s, notice: 'No speech was heard. Tap Resume and speak, or type below.' })); return; }
      errored = e.error;
      const known = ERRORS[e.error] ?? { status: 'error' as VoiceStatus, msg: `Speech recognition failed (${e.error}). Try again or type below.` };
      setSt(s => ({ ...s, error: known.msg, status: known.status }));
    };
    r.onend = () => {
      rec.current = null;
      stopClock();
      const how = intent.current;
      intent.current = null;
      if (how === 'cancel') return;
      // Keep everything: unconfirmed interim words are appended rather than lost
      let text = sessionText();
      let notice: string | null = null;
      if (lastInterim && !norm(text).endsWith(norm(lastInterim))) {
        text = joinText(text, lastInterim);
        notice = 'The last few words were not confirmed by the speech engine — please check them.';
      }
      textRef.current = text;
      finals.current = [];
      base.current = text;
      if (how === 'finish') {
        setSt(s => ({ ...s, status: errored && ERRORS[errored]?.status === 'denied' ? 'denied' : 'ready', text, interim: '', notice }));
        onFinish.current?.(text);
        return;
      }
      setSt(s => {
        if (s.status === 'denied' || s.status === 'error') return { ...s, text, interim: '' };
        const unexpected = how !== 'pause';
        return {
          ...s, text, interim: '',
          status: text ? 'paused' : 'ready',
          notice: notice ?? (unexpected && text ? 'The microphone stopped. Your words are kept — tap Resume to continue or Finish to review.' : s.notice),
        };
      });
    };

    rec.current = r;
    try {
      r.start();
      startedAt.current = Date.now();
      setSt(s => ({ ...s, status: 'listening', interim: '', notice: null, error: null }));
    } catch (err) {
      rec.current = null;
      setSt(s => ({ ...s, status: 'error', error: `Could not start the microphone: ${(err as Error).message}` }));
    }
  }, [Ctor, lang]);

  const start = useCallback(() => { banked.current = 0; textRef.current = ''; setSt(s => ({ ...s, text: '', elapsedMs: 0 })); begin(); }, [begin]);
  const resume = useCallback(() => begin(), [begin]);
  const pause = useCallback(() => { if (rec.current) { intent.current = 'pause'; rec.current.stop(); } }, []);
  const finish = useCallback(() => {
    if (rec.current) { intent.current = 'finish'; rec.current.stop(); return; }
    onFinish.current?.(textRef.current);
  }, []);
  const cancel = useCallback(() => {
    if (rec.current) { intent.current = 'cancel'; rec.current.abort(); rec.current = null; }
    stopClock(); banked.current = 0; textRef.current = ''; base.current = ''; finals.current = [];
    setSt(s => ({ ...s, status: Ctor ? (s.status === 'denied' ? 'denied' : 'ready') : 'unsupported', text: '', interim: '', elapsedMs: 0, notice: null }));
  }, [Ctor]);
  /** Replace the transcript (typed edits / example). Only while not listening. */
  const setText = useCallback((t: string) => { if (rec.current) return; textRef.current = t; base.current = t; setSt(s => ({ ...s, text: t, status: s.status === 'listening' ? s.status : t ? (s.status === 'unsupported' || s.status === 'denied' ? s.status : 'paused') : (s.status === 'paused' ? 'ready' : s.status) })); }, []);
  const clearError = useCallback(() => setSt(s => ({ ...s, error: null, notice: null, status: s.status === 'error' ? (s.text ? 'paused' : 'ready') : s.status })), []);

  useEffect(() => () => { if (rec.current) { intent.current = 'cancel'; rec.current.abort(); } }, []);
  // language change while idle takes effect on next start; while listening, stop safely
  useEffect(() => { if (rec.current) pause(); }, [lang, pause]);

  return { ...st, supported: !!Ctor, start, pause, resume, finish, cancel, setText, clearError };
}

export type TtsStatus = 'speaking' | 'spoken' | 'unsupported' | 'blocked' | 'error' | 'off' | 'skipped';

/** Speak and report what really happened. 'spoken' only after the browser fired start AND end. */
export function speakAsync(text: string, lang: string, onChange: (s: TtsStatus) => void): () => void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') { onChange('unsupported'); return () => {}; }
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  // prefer an installed voice for the language when the browser lists one
  const voice = synth.getVoices().find(v => v.lang === lang) ?? synth.getVoices().find(v => v.lang.startsWith(lang.slice(0, 2)));
  if (voice) u.voice = voice;
  let started = false, done = false;
  const finish = (s: TtsStatus) => { if (!done) { done = true; clearTimeout(timer); onChange(s); } };
  u.onstart = () => { started = true; onChange('speaking'); };
  u.onend = () => finish(started ? 'spoken' : 'blocked');
  u.onerror = e => finish(e.error === 'not-allowed' ? 'blocked' : e.error === 'interrupted' || e.error === 'canceled' ? 'off' : 'error');
  // if playback never starts (autoplay policy, no voices), say so instead of pretending
  const timer = window.setTimeout(() => { if (!started) { synth.cancel(); finish('blocked'); } }, 5000);
  synth.speak(u);
  // stopped by a newer reply or by the user: report it as skipped, never as spoken
  return () => { clearTimeout(timer); if (!done) { done = true; synth.cancel(); onChange('skipped'); } };
}

export function speak(text: string, lang: string) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.rate = 1;
  window.speechSynthesis.speak(u);
}

export const fmtClock = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
