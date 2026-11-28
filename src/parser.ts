/* ============================================================
 * BOLI parser — turns a transcript into reviewable DRAFTS (never saved directly).
 * Pipeline: vocabulary → normalise → split into clauses → extract each clause → link clauses.
 * Rules:  never invent data; flag anything missing or ambiguous for the review screen.
 * ============================================================ */
import {
  inr, partyBalance, qtyStr, round2, startOfDay, summarize, uid,
  type Derived, type ExpenseCategory, type Party, type PayMethod, type Product, type State, type Txn, type TxnType,
} from './store';

export type DraftType = Exclude<TxnType, 'adjustment'>;

export interface Draft {
  key: string;
  type: DraftType;
  productId?: string;
  /** Product named in speech that is not in the catalog. */
  productGuess?: string;
  /** Set in review when the user chooses to add productGuess as a new product. */
  newProductUnit?: string;
  qty?: number;
  rate?: number;
  amount?: number;
  /** A money value that could be either the unit rate or the total — must be resolved by the user. */
  ambiguousMoney?: number;
  rateFromCatalog?: boolean;
  /** Product not named in this clause; taken from the previous clause. */
  productFromContext?: boolean;
  /** How the money was said: as a per-unit rate or as a total. A later generic "price is N" replaces the same kind. */
  moneyGiven?: 'rate' | 'total';
  /** Customer/supplier not named in this clause; taken from the previous clause. */
  partyFromContext?: boolean;
  partyId?: string;
  /** Name heard in speech that is not in the khata yet (will be added on save). */
  partyName?: string;
  paid: boolean;
  /** Payment status was actually said (credit/cash/UPI…). When false, "paid" is an assumption. */
  paidSaid?: boolean;
  method?: PayMethod;
  category?: ExpenseCategory;
  at: number;
  dateNote?: string;
  note: string;
  source: string;
  /** User ticked "sell anyway" for a sale larger than stock. */
  oversellOk?: boolean;
}

export interface Issue { key: string; level: 'block' | 'warn'; field: string; msg: string }

export type ParseResult =
  | { kind: 'drafts'; drafts: Draft[] }
  | { kind: 'answer'; text: string }
  | { kind: 'empty'; text: string };

/* ---------------- normalisation ---------------- */
const UNIT_ALIASES: [RegExp, string][] = [
  [/\b(kilos?|kgs?|kilograms?|kilo grams?|किलो|கிலோ)\b/g, 'kg'],
  [/\b(grams?|gms?|gm)\b/g, 'g'],
  [/\b(litres?|liters?|ltrs?|ltr|लीटर|லிட்டர்)\b/g, 'litre'],
  [/\b(packets?|pkts?|packs?|पैकेट|பாக்கெட்)\b/g, 'packet'],
  [/\b(pieces?|pcs?|nos?|पीस)\b/g, 'piece'],
  [/\b(dozens?|darjan)\b/g, 'dozen'],
  [/\b(bags?|bori|sacks?|moottai|mootai)\b/g, 'bag'],
];
const UNITS = new Set(['kg', 'g', 'litre', 'packet', 'piece', 'dozen', 'bag', 'box']);

const SMALL: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  // Hindi (romanised + Devanagari)
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, che: 6, saat: 7, aath: 8, nau: 9, das: 10, bees: 20, tees: 30,
  chalis: 40, chaalis: 40, pachas: 50, pachaas: 50, sath: 60, saath: 60, sattar: 70, assi: 80, nabbe: 90,
  'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5, 'छह': 6, 'सात': 7, 'आठ': 8, 'नौ': 9, 'दस': 10, 'बीस': 20, 'पचास': 50,
  // Tamil (romanised + script)
  onnu: 1, ondru: 1, rendu: 2, irandu: 2, moonu: 3, moondru: 3, naalu: 4, nalu: 4, anju: 5, aindhu: 5, aaru: 6, ezhu: 7, ettu: 8,
  ombodhu: 9, onbadhu: 9, pathu: 10, irupathu: 20, muppathu: 30, narpathu: 40, aimbathu: 50,
  'ஒன்று': 1, 'இரண்டு': 2, 'மூன்று': 3, 'நான்கு': 4, 'ஐந்து': 5, 'பத்து': 10,
};
const FRACTIONS: Record<string, number> = { half: 0.5, aadha: 0.5, adha: 0.5, arai: 0.5, dedh: 1.5, dhai: 2.5, 'one and half': 1.5 };
const SCALES: Record<string, number> = { hundred: 100, sau: 100, nooru: 100, 'सौ': 100, thousand: 1000, hazaar: 1000, hazar: 1000, aayiram: 1000, 'हजार': 1000 };

/** Convert spelled-out numbers ("two hundred fifty", "do kilo", "moonu") into digits. */
function wordsToDigits(text: string): string {
  const toks = text.split(' ');
  const out: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    const w = toks[i];
    // Hindi "do" (=2) only when followed by a unit or number word, so English "do" is untouched
    const isDo = w === 'do' && (UNITS.has(toks[i + 1]) || toks[i + 1] in SCALES || toks[i + 1] === 'rs');
    if (!(w in SMALL) && !(w in SCALES) && !(w in FRACTIONS) && !isDo && !/^\d+(\.\d+)?$/.test(w)) { out.push(w); continue; }
    if (w in FRACTIONS) { out.push(String(FRACTIONS[w])); continue; }
    // accumulate a run of number words / digits: "2 hundred 50", "two hundred and fifty"
    let total = 0, cur = 0, j = i, used = false;
    while (j < toks.length) {
      const t = toks[j];
      const isDoT = t === 'do' && (UNITS.has(toks[j + 1]) || toks[j + 1] in SCALES || toks[j + 1] === 'rs');
      if (/^\d+(\.\d+)?$/.test(t)) { if (used && cur && !(toks[j - 1] in SCALES)) break; cur += parseFloat(t); used = true; }
      else if (t in SMALL || isDoT) { cur += isDoT ? 2 : SMALL[t]; used = true; }
      else if (t in SCALES && used) { const sc = SCALES[t]; if (sc >= 1000) { total += (cur || 1) * sc; cur = 0; } else cur = (cur || 1) * sc; }
      else if (t === 'and' && used && (toks[j + 1] in SMALL) && (toks[j - 1] in SCALES)) { /* "hundred and fifty" */ }
      else break;
      j++;
    }
    out.push(String(total + cur));
    i = j - 1;
  }
  return out.join(' ');
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Apply the shop vocabulary: replace what is heard with the canonical product / party name or phrase. */
export function applyVocabulary(text: string, s: Pick<State, 'vocab' | 'products' | 'parties'>): string {
  let t = text;
  const entries = [...s.vocab].sort((a, b) => b.heard.length - a.heard.length);
  for (const v of entries) {
    const target = v.kind === 'phrase' ? v.text
      : v.kind === 'product' ? s.products.find(p => p.id === v.targetId)?.name
        : s.parties.find(p => p.id === v.targetId)?.name;
    if (!target) continue;
    t = t.replace(new RegExp(`(^|[^\\p{L}])${esc(v.heard.toLowerCase())}(?=$|[^\\p{L}])`, 'giu'), `$1${target.toLowerCase()}`);
  }
  return t;
}

export function normalize(raw: string, s: Pick<State, 'vocab' | 'products' | 'parties'>): string {
  let t = ' ' + raw.toLowerCase() + ' ';
  t = t.replace(/[०-९]/g, c => String('०१२३४५६७८९'.indexOf(c))).replace(/[௦-௯]/g, c => String('௦௧௨௩௪௫௬௭௮௯'.indexOf(c)));
  t = t.replace(/(\d),(\d{3})\b/g, '$1$2');
  t = t.replace(/₹\s*/g, ' rs ');
  t = t.replace(/(\d)\s*\/\s*-/g, '$1');
  t = t.replace(/(\d)\s*\/\s*([a-z]+)/g, '$1 per $2');
  t = t.replace(/(\d)([a-zऀ-෿]+)/gi, '$1 $2');
  t = t.replace(/\b(rupees?|rs\.?|inr|rupaye|rupaiye|rupay|rupai|rooba|ruba|rubai|roobai|bucks)\b|रुपये|रुपए|रुपया|ரூபாய்|ரூ/g, ' rs ');
  for (const [re, u] of UNIT_ALIASES) t = t.replace(re, u);
  t = t.replace(/[!?"“”]/g, ' ');
  t = applyVocabulary(t, s);
  t = t.replace(/\s+/g, ' ').trim();
  t = wordsToDigits(t);
  // "a kg" / "one kg" after money means per-unit: "40 rs a kg" → "40 rs per kg"
  t = t.replace(/\brs (a|an|ek|oru|one) (kg|g|litre|packet|piece|dozen|bag)\b/g, 'rs per $2');
  t = t.replace(/\b(\d+(?:\.\d+)?) (a|an|each) (kg|g|litre|packet|piece|dozen|bag)\b/g, '$1 per $3');
  t = t.replace(/\b(kg|litre|packet|piece|dozen|bag) (ku|kku|ke hisaab se|ka rate)\b/g, 'per $1');
  // "45 rupaye kilo" / "60 rs kg" — money directly followed by a unit is a per-unit rate
  t = t.replace(/\brs (kg|g|litre|packet|piece|dozen|bag)\b/g, 'rs per $1');
  t = t.replace(/\b(a|an|oru) (kg|litre|packet|piece|dozen|bag)\b/g, '1 $2');
  return t.replace(/\s+/g, ' ').trim();
}

/* ---------------- vocab for intents ---------------- */
const RE = {
  purchase: /\b(bought|buy|buying|purchased?|kharid[aie]?|kharidi|vaanginen|vanginen|vaangi|vaangunen|restock(ed)?|stock (aaya|came|arrived)|maal aaya|got stock)\b|வாங்கினேன்|खरीदा/,
  sale: /\b(sold|sell|selling|sale|bech[aie]?|bikri|biki|vithen|vitten|vitthen|vithu|vikkiren|vikka)\b|விற்றேன்|बेचा/,
  expense: /\b(spent|spend|expense|expenses|kharch[a]?|selavu|selavaachu)\b|செலவு|खर्च/,
  received: /\b(received|receive|got|collected|jama|vasool|vasul|returned|cleared)\b/,
  paidWord: /\b(paid|pay|payed|gave|given|kuduthen|kuduthaan|kuduthaar|kuduthanga|diya|diye|de diya|chukaya|settled)\b/,
  credit: /\b(udhaar|udhar|udaar|credit|on account|baaki|baki|kadan|kadana|later|not paid|unpaid|pending|khata)\b|उधार|கடன்/,
  method: /\b(cash|upi|gpay|google pay|phonepe|phone pe|paytm|card|bank|neft|online)\b/,
  question: /^(how|what|whats|who|whom|which|when|show|tell|list|give me|kitna|kitne|kitni|kaun|kya|evvalavu|evlo|yaar|enna|ethana)\b/,
};

const CATEGORY_WORDS: [RegExp, ExpenseCategory][] = [
  [/\b(transport|transportation|auto|lorry|truck|tempo|bhada|bhaada|travel|petrol|diesel|vandi|delivery|freight|courier|bus|cab)\b/, 'Transport'],
  [/\b(rent|kiraya|kiraaya|vaadagai|vadagai)\b|किराया/, 'Rent'],
  [/\b(electricity|current bill|eb bill|eb|light bill|bijli|power bill|current)\b|बिजली/, 'Electricity'],
  [/\b(wages?|salary|salaries|coolie|cooli|labour|labor|helper|staff|sambalam|majdoori|mazdoori)\b/, 'Wages'],
  [/\b(packaging|packing|bags|covers?|polythene|carry bags?|boxes)\b/, 'Packaging'],
  [/\b(repair|repairs|maintenance|fix|fixing|service|servicing)\b/, 'Maintenance'],
];

const NAME_STOP = new Set(['rs', 'kg', 'g', 'litre', 'packet', 'piece', 'dozen', 'bag', 'the', 'a', 'an', 'my', 'me', 'him', 'her', 'them', 'shop', 'market',
  'today', 'yesterday', 'cash', 'upi', 'credit', 'udhaar', 'per', 'each', 'for', 'at', 'of', 'and', 'it', 'is', 'was', 'customer', 'supplier', 'total', 'rate',
  'price', 'paid', 'sold', 'bought', 'with', 'from', 'to', 'by', 'in', 'on', 'kal', 'aaj', 'transport', 'rent', 'electricity', 'wages', 'labour', 'repair']);

const cap = (w: string) => w.replace(/\b\p{L}/gu, c => c.toUpperCase());

/* ---------------- clause splitting ---------------- */
const SPLIT = /\s*(?:,|;|(?<!\d)\.(?!\d)|\band then\b|\bthen\b|\band also\b|\balso\b|\band\b|\baur\b|\bphir\b|\bmatrum\b|\bapram\b|\bappuram\b|\badhuku apram\b)\s*/;

function productMentions(t: string, products: Product[]) {
  const found: { p: Product; idx: number; len: number }[] = [];
  for (const p of products) {
    for (const n of [p.name, ...p.aliases]) {
      const re = new RegExp(`(^|[^\\p{L}])(${esc(n.toLowerCase())})s?(?=$|[^\\p{L}])`, 'gu');
      let m: RegExpExecArray | null;
      while ((m = re.exec(t))) found.push({ p, idx: m.index + m[1].length, len: m[2].length });
    }
  }
  // keep longest non-overlapping matches
  found.sort((a, b) => a.idx - b.idx || b.len - a.len);
  const out: typeof found = [];
  for (const f of found) if (!out.length || f.idx >= out[out.length - 1].idx + out[out.length - 1].len) out.push(f);
  return out;
}

const VERB = /^(sold|sell|bought|buy|purchased|paid|pay|spent|received|got|gave|collected|becha|bechi|beche|kharida|kharidi|vithen|vitten|vitthen|vaanginen|vanginen|kuduthen|kuduthaar|selavu)$/;

/** Speech has no punctuation: "…at 30 per kilo sold 3 kilos to Ravi paid 200 for transport".
 *  Start a new clause at a transaction verb once the current clause already contains a number.
 *  A name right before the verb ("… 150 Lakshmi paid 200") moves into the new clause. */
function splitOnVerbs(clause: string): string[] {
  const w = clause.split(' ');
  const parts: string[] = [];
  let start = 0;
  for (let i = 1; i < w.length; i++) {
    if (!VERB.test(w[i])) continue;
    const before = w.slice(start, i);
    // only cut when the earlier part is already a complete clause (its own verb + a number);
    // Hindi/Tamil put the verb last ("do kilo cheeni becha"), which must not be split
    if (!before.some(x => /^\d/.test(x)) || !before.some(x => VERB.test(x))) continue;
    let cut = i;
    const prev = w[i - 1], prev2 = w[i - 2] ?? '';
    if (/^\p{L}+$/u.test(prev) && !NAME_STOP.has(prev) && !UNITS.has(prev) && (/^\d/.test(prev2) || UNITS.has(prev2) || prev2 === 'rs')) cut = i - 1;
    if (cut <= start) continue;
    parts.push(w.slice(start, cut).join(' '));
    start = cut;
  }
  parts.push(w.slice(start).join(' '));
  return parts.filter(Boolean);
}

/** Split "2 kg rice 1 kg dal" (no separator) into one clause per product. */
function splitMultiProduct(clause: string, products: Product[]): string[] {
  const ms = productMentions(clause, products);
  if (ms.length < 2) return [clause];
  const cuts: number[] = [];
  for (let k = 1; k < ms.length; k++) {
    const before = clause.slice(0, ms[k].idx);
    const m = /(\d+(?:\.\d+)?)\s*(?:kg|g|litre|packet|piece|dozen|bag)?\s*(?:of\s*)?$/.exec(before);
    if (m && m.index > ms[k - 1].idx) cuts.push(m.index);
  }
  if (!cuts.length) return [clause];
  const parts: string[] = [];
  let last = 0;
  for (const c of cuts) { parts.push(clause.slice(last, c).trim()); last = c; }
  parts.push(clause.slice(last).trim());
  return parts.filter(Boolean);
}

/* ---------------- clause extraction ---------------- */
interface Num { v: number; i: number }

function detectIntent(c: string, parties: Party[]): DraftType | undefined {
  if (RE.purchase.test(c)) return 'purchase';
  if (RE.sale.test(c)) return 'sale';
  const cat = CATEGORY_WORDS.some(([re]) => re.test(c));
  if (RE.expense.test(c)) return 'expense';
  if (RE.paidWord.test(c) || RE.received.test(c)) {
    const known = parties.find(p => new RegExp(`\\b${esc(p.name.toLowerCase())}\\b`).test(c));
    // "<name> paid / gave / ne diya"  → money in from customer
    const nameFirst = /^(\p{L}+)\s+(ne\s+)?(paid|pay|gave|kuduthaar|kuduthanga|kuduthaan|diya|diye|cleared|returned|settled)\b/u.exec(c);
    if (RE.received.test(c) && !/\b(paid|gave)\b/.test(c)) return known?.kind === 'supplier' ? 'payment_out' : 'payment_in';
    if (nameFirst && !['i', 'we', 'maine', 'naan', 'nan', 'main'].includes(nameFirst[1])) return 'payment_in';
    // Hindi: "<name> ne 150 diya" (someone else gave us money)
    const ne = /^(\p{L}+) ne\b/u.exec(c);
    if (ne && !['maine', 'humne'].includes(ne[1])) return known?.kind === 'supplier' ? 'payment_out' : 'payment_in';
    if (known?.kind === 'customer' && /\bfrom\b/.test(c)) return 'payment_in';
    if (cat && !known) return 'expense';
    if (/\bfor\b/.test(c) && !known && !/\b(to|ko|kku|ku)\b/.test(c)) return 'expense';
    return 'payment_out';
  }
  if (cat && /\brs\b|\d/.test(c)) return 'expense';
  // "Ravi ko 200 udhaar" — goods given on credit
  if (RE.credit.test(c) && /\d/.test(c)) return 'sale';
  return undefined;
}

function findParty(c: string, type: DraftType, parties: Party[]): { partyId?: string; partyName?: string } {
  const want = type === 'sale' || type === 'payment_in' ? 'customer' : type === 'expense' ? undefined : 'supplier';
  if (!want) return {};
  const hits = parties.filter(p => new RegExp(`(^|[^\\p{L}])${esc(p.name.toLowerCase())}(?=$|[^\\p{L}])`, 'u').test(c));
  const right = hits.find(p => p.kind === want) ?? hits[0];
  if (right) return { partyId: right.id };
  const words = c.split(' ');
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    let cand: string | undefined;
    if (/^(to|from|by)$/.test(w)) cand = words[i + 1];
    else if (/^(ko|se|ne|kitta|kitte|kku|ku|idam|ji)$/.test(w) && i > 0) cand = words[i - 1];
    else if (i === 0 && (type === 'payment_in') && /^(paid|gave|ne|kuduthaar|diya)$/.test(words[1] ?? '')) cand = w;
    if (cand && !NAME_STOP.has(cand) && /^\p{L}{2,}$/u.test(cand)) {
      // two-word names: "Selvam Traders", "Kumar anna"
      const next = words[words.indexOf(cand, i) + 1];
      const full = next && /^(traders|stores|anna|bhai|sir|akka|uncle|aunty)$/.test(next) ? `${cand} ${next}` : cand;
      return { partyName: cap(full) };
    }
  }
  return {};
}

function guessUnknownProduct(c: string): string | undefined {
  const m = /\b\d+(?:\.\d+)? (?:kg|g|litre|packet|piece|dozen|bag)(?: of)? ([\p{L} ]+)/u.exec(c)
    ?? /\b(?:sold|bought|purchased|sell|buy) (?:\d+(?:\.\d+)? )?(?:of )?([\p{L} ]+)/u.exec(c);
  if (!m) return;
  const out: string[] = [];
  for (const w of m[1].trim().split(' ')) { if (NAME_STOP.has(w) || out.length === 2) break; out.push(w); }
  return out.length ? out.join(' ') : undefined;
}

function extract(clause: string, s: State, now: number, prev?: Draft): Draft | null {
  const c = clause.trim();
  if (!c) return null;
  let ownType = detectIntent(c, s.parties);
  // "…, 5 kilos of sugar for 250 rupees on credit" inside a purchase list: the credit word is not a new verb
  if (ownType === 'sale' && prev && (prev.type === 'purchase' || prev.type === 'sale') && !RE.sale.test(c) && RE.credit.test(c)) ownType = prev.type;
  const nums: Num[] = [];
  c.split(' ').forEach((w, i) => { if (/^\d+(\.\d+)?$/.test(w)) nums.push({ v: parseFloat(w), i }); });
  const mentions = productMentions(c, s.products);
  // A clause with no intent of its own inherits the previous one ("sold 2 kg rice and 3 kg dal")
  const type = ownType ?? (prev && (nums.length || mentions.length) ? prev.type : undefined);
  if (!type) return null;
  const words = c.split(' ');

  const d: Draft = { key: uid(), type, paid: true, at: now, note: '', source: c };

  // date
  if (/\b(day before yesterday|parso|parson|munthanaal)\b/.test(c)) { d.at = now - 2 * 86400000; d.dateNote = 'Day before yesterday'; }
  else if (/\b(yesterday|nethu|nethiku|neththu)\b/.test(c)) { d.at = now - 86400000; d.dateNote = 'Yesterday'; }
  else if (/\bkal\b/.test(c)) { d.at = now - 86400000; d.dateNote = '"kal" read as yesterday — change the date if you meant something else'; }
  else if (!ownType && prev) d.at = prev.at;

  // payment status / method
  if (RE.credit.test(c)) d.paid = false;
  const mm = RE.method.exec(c);
  if (mm) { const m = mm[1]; d.method = /upi|gpay|google|phone|paytm|online/.test(m) ? 'upi' : m === 'card' ? 'card' : /bank|neft/.test(m) ? 'bank' : 'cash'; d.paid = true; }

  // product
  if (type === 'sale' || type === 'purchase') {
    const m = mentions[0];
    if (m) d.productId = m.p.id;
    else d.productGuess = guessUnknownProduct(c);
    // "bought 4 kg rice …, sold 3 kg to Ravi" — the second clause refers back to the same product
    if (!d.productId && !d.productGuess && prev?.productId && (prev.type === 'sale' || prev.type === 'purchase')) {
      d.productId = prev.productId;
      d.productFromContext = true;
    }
  }

  // quantity: number followed by a unit, else number right before the product name
  const unitIdx = words.findIndex((w, i) => UNITS.has(w) && /^\d+(\.\d+)?$/.test(words[i - 1] ?? '') && words[i - 2] !== 'rs' && words[i - 2] !== 'per');
  let qtyNum: Num | undefined;
  if (unitIdx > 0) qtyNum = nums.find(n => n.i === unitIdx - 1);
  else if (mentions[0]) {
    const pIdx = c.slice(0, mentions[0].idx).trim().split(' ').filter(Boolean).length;
    qtyNum = nums.find(n => (n.i === pIdx - 1 || (n.i === pIdx - 2 && words[pIdx - 1] === 'of')) && words[n.i + 1] !== 'rs');
  }
  if (qtyNum && (type === 'sale' || type === 'purchase')) d.qty = qtyNum.v;

  // money
  const money = nums.filter(n => n !== qtyNum);
  let rate: number | undefined, total: number | undefined, ambiguous: number | undefined;
  for (const n of money) {
    const before = words.slice(Math.max(0, n.i - 3), n.i).join(' ');
    const after = words.slice(n.i + 1, n.i + 4).join(' ');
    const isRate = /^(rs )?(per|each|a piece|har)\b/.test(after) || /\b(rate|price|@|rate of|per)( is| of)?( rs)?$/.test(before) || /^rs (per|each)\b/.test(after);
    const isTotal = /\b(for|total|worth|altogether|bill|mottam|kul|amount)( of| is)?( rs)?$/.test(before) || /^(rs )?(total|in total|altogether|mottam)\b/.test(after);
    if (isRate) rate = n.v;
    else if (isTotal) total = n.v;
    else if (/^rs\b/.test(after) || /\brs$/.test(before) || /\bat( rs)?$/.test(before) || money.length === 1) {
      if (total === undefined && ambiguous === undefined) ambiguous = n.v; else total = n.v;
    }
  }

  if (type === 'sale' || type === 'purchase') {
    if (rate !== undefined) d.rate = rate;
    if (total !== undefined) d.amount = total;
    if (ambiguous !== undefined) {
      // A single money value is only unambiguous when there is no quantity, or the quantity is 1
      if (d.qty === undefined || d.qty === 1) { d.amount ??= ambiguous; }
      else if (d.rate === undefined && d.amount === undefined) d.ambiguousMoney = ambiguous;
    }
    if (d.rate === undefined && d.amount === undefined && d.ambiguousMoney === undefined && type === 'sale' && d.productId && d.qty) {
      d.rate = s.products.find(p => p.id === d.productId)!.price;
      d.rateFromCatalog = true;
    }
    fillTotals(d);
    d.moneyGiven = rate !== undefined && !d.rateFromCatalog ? 'rate' : d.amount !== undefined && !d.rateFromCatalog ? 'total' : undefined;
    d.note = d.productId ? '' : d.productGuess ? '' : c;
  } else {
    d.amount = total ?? ambiguous ?? rate;
  }

  if (type === 'expense') {
    d.category = CATEGORY_WORDS.find(([re]) => re.test(c))?.[1] ?? 'Other';
    const reason = c.replace(/\b\d+(\.\d+)?\b/g, '').replace(/\b(rs|i|we|spent|spend|paid|pay|gave|expense|expenses|kharcha|kharch|selavu|on|for|ka|ki|ke|of|the|a|to|today|yesterday|kal|cash|upi)\b/g, '').replace(/\s+/g, ' ').trim();
    d.note = reason ? cap(reason) : d.category;
  }
  if (type !== 'expense') Object.assign(d, findParty(c, type, s.parties));
  // "bought rice from Kumar on credit, 5 kg sugar …" — a continuation clause keeps the earlier payment
  // status only when it does not name its own supplier/customer or say how it was paid
  // Payment status is only what was said for THIS clause; an unsaid status is shown as uncertain.
  // ("sold 2 kg sugar and 1 kg dal to Lakshmi on udhaar" is handled by the sentence-level pass in parseUtterance.)
  d.paidSaid = RE.credit.test(c) || !!mm;
  return d;
}

export function fillTotals(d: Draft) {
  if (d.qty && d.rate !== undefined && d.amount === undefined) d.amount = round2(d.qty * d.rate);
  else if (d.qty && d.amount !== undefined && d.rate === undefined) d.rate = round2(d.amount / d.qty);
}

/* ---------------- public: parse ---------------- */
export function isQuestion(raw: string) {
  const t = raw.trim().toLowerCase();
  return RE.question.test(t) || /\?\s*$/.test(t) || /\b(kitna|kitne|evvalavu|evlo|ethana)\b/.test(t);
}

export function parseUtterance(raw: string, s: State, d: Derived, now = Date.now()): ParseResult {
  if (!raw.trim()) return { kind: 'empty', text: 'Nothing was said yet.' };
  const t = normalize(raw, s);
  if (isQuestion(raw)) return { kind: 'answer', text: answerQuery(t, s, d, now) };

  const rawClauses = t.split(SPLIT).flatMap(splitOnVerbs).flatMap(c => splitMultiProduct(c, s.products)).map(c => c.trim()).filter(Boolean);
  // '¶' marks the start of a separately spoken chunk (live sheet). At a clause edge it is a boundary;
  // inside a clause it is just a pause in the middle of one sentence and is dropped.
  const clauses: string[] = [], chunkStart: boolean[] = [];
  let pendingBoundary = false;
  for (const raw of rawClauses) {
    let c = raw;
    let starts: boolean = pendingBoundary;
    pendingBoundary = false;
    if (/^¶(\s|$)/.test(c)) { starts = true; c = c.replace(/^¶\s*/, ''); }
    if (/(^|\s)¶$/.test(c)) { pendingBoundary = true; c = c.replace(/\s*¶$/, ''); }
    c = c.replace(/\s*¶\s*/g, ' ').trim();
    if (!c) { pendingBoundary = pendingBoundary || starts; continue; }
    clauses.push(c); chunkStart.push(starts);
  }
  const drafts: Draft[] = [];
  const inherited: boolean[] = [];
  const newChunk: boolean[] = [];
  for (const [ci, c] of clauses.entries()) {
    const prev = drafts[drafts.length - 1];
    const dr = extract(c, s, now, prev);
    if (!dr) {
      // words with no intent and no numbers (e.g. "to Ravi") attach to the previous clause
      if (prev && !/\d/.test(c)) { const extra = extract(`${prev.source} ${c}`, s, now, drafts[drafts.length - 2]); if (extra) { extra.key = prev.key; drafts[drafts.length - 1] = extra; } }
      continue;
    }
    // "inherited" = the clause has no verb of its own (credit words like "udhaar" are not verbs)
    inherited.push(!(RE.purchase.test(c) || RE.sale.test(c) || RE.expense.test(c) || RE.paidWord.test(c) || RE.received.test(c)));
    newChunk.push(chunkStart[ci]);
    drafts.push(dr);
  }
  // Share a customer/supplier across a run of clauses with the same intent ("sold 2 kg rice and 1 kg dal to Ravi")
  // backward: "sold 2 kg rice and 1 kg dal to Ravi" — the name at the end applies to earlier items
  for (let i = drafts.length - 1; i > 0; i--) {
    const a = drafts[i - 1], b = drafts[i];
    if (inherited[i] && !newChunk[i] && a.type === b.type && !a.partyId && !a.partyName && (b.partyId || b.partyName)) {
      a.partyId = b.partyId; a.partyName = b.partyName; if (!b.paid) { a.paid = false; a.paidSaid = true; }
    }
  }
  // forward: "bought 10 kg rice from Kumar, 5 kg sugar …, and 2 litres oil …" — the whole run is from Kumar
  for (let i = 1; i < drafts.length; i++) {
    const a = drafts[i - 1], b = drafts[i];
    // never across separately spoken chunks: "add 2 litres of oil for 360" said later has NO supplier until one is said
    if (inherited[i] && !newChunk[i] && a.type === b.type && !b.partyId && !b.partyName && (a.partyId || a.partyName)) {
      b.partyId = a.partyId; b.partyName = a.partyName; b.partyFromContext = true;
    }
  }
  if (!drafts.length) return { kind: 'empty', text: 'I could not find a sale, purchase, expense or payment in that. Try: "Sold 2 kg sugar at 45 rupees per kg".' };
  return { kind: 'drafts', drafts };
}

/* ---------------- corrections ---------------- */
export function isCorrection(raw: string) {
  const t = raw.trim().toLowerCase();
  return /^(actually|no\b|nahi|illa|sorry|change|replace|make it|make that|make the|i said|i meant|cancel|remove|delete|wrong|correction|not\b|instead)/.test(t)
    || /^(the |its |it'?s )?(supplier|customer|price|rate|total|amount|quantity|qty)\b.*\b(is|was|should be)\b/.test(t)
    || /\b\w+,? not \w+/.test(t);
}

export type CorrectionResult = { ok: true; drafts: Draft[]; message: string } | { ok: false; question: string };

export function applyCorrection(raw: string, drafts: Draft[], s: State): CorrectionResult {
  // trailing punctuation ("…was Ravi.") must not stop a name or number from being read
  const t = normalize(raw, s).replace(/\s*[.,;:!?]+\s*$/, '').replace(/\s+[.,;:]\s+/g, ' ');
  const ds = drafts.map(d => ({ ...d }));
  if (!ds.length) return { ok: false, question: 'There is nothing pending to correct.' };
  const mentions = productMentions(t, s.products);
  const nameOf = (d: Draft) => (d.productId ? s.products.find(p => p.id === d.productId)!.name : d.productGuess ?? d.type);
  const goods = ds.filter(d => d.type === 'sale' || d.type === 'purchase');

  // 1. cancel / remove
  if (/^(cancel|remove|delete|drop)\b/.test(t)) {
    if (/\b(all|everything|batch)\b/.test(t)) return { ok: true, drafts: [], message: 'Removed all pending items.' };
    const target = mentions[0] ? ds.filter(d => d.productId === mentions[0].p.id).pop() : /\b(last|previous|that)\b/.test(t) || ds.length === 1 ? ds[ds.length - 1] : undefined;
    if (!target) return { ok: false, question: 'Which item should I remove? Say "cancel the last item" or name the product.' };
    return { ok: true, drafts: ds.filter(d => d !== target), message: `Removed ${nameOf(target)}.` };
  }

  // 2. "I said X, not Y" / "X not Y" / "not Y, X"  — product or party swap
  const swap = /(?:i said |i meant )?(\p{L}[\p{L} ]*?),? not (\p{L}[\p{L} ]*)$/u.exec(t) ?? /not (\p{L}[\p{L} ]*?),? (?:it'?s |it is |but )?(\p{L}[\p{L} ]*)$/u.exec(t);
  if (swap) {
    const [want, wrong] = /^not /.test(t) ? [swap[2], swap[1]] : [swap[1], swap[2]];
    const pWant = productMentions(want, s.products)[0]?.p, pWrong = productMentions(wrong, s.products)[0]?.p;
    if (pWant && pWrong) {
      const hit = ds.filter(d => d.productId === pWrong.id);
      if (!hit.length) return { ok: false, question: `There is no ${pWrong.name} in the pending items.` };
      for (const d of hit) { d.productId = pWant.id; if (d.rateFromCatalog) { d.rate = pWant.price; d.amount = undefined; fillTotals(d); } }
      return { ok: true, drafts: ds, message: `Changed ${pWrong.name} to ${pWant.name}.` };
    }
    const wrongParty = s.parties.find(p => p.name.toLowerCase() === wrong.trim()) ?? undefined;
    const hit = ds.filter(d => (wrongParty && d.partyId === wrongParty.id) || d.partyName?.toLowerCase() === wrong.trim());
    if (hit.length) {
      for (const d of hit) setParty(d, want, s);
      return { ok: true, drafts: ds, message: `Changed ${cap(wrong.trim())} to ${cap(want.trim())}.` };
    }
  }

  // 2b. "change sugar to jaggery" — product swap, including a product not in the stock list yet
  const chg = /^(?:change|replace|switch) (?:the )?(\p{L}[\p{L} ]*?) (?:to|with|into) (\p{L}[\p{L} ]*)$/u.exec(t);
  if (chg && !/\b(customer|supplier|party|quantity|price|rate|total|amount|date)\b/.test(chg[1])) {
    const pWrong = productMentions(chg[1], s.products)[0]?.p;
    if (pWrong) {
      const hit = ds.filter(d => d.productId === pWrong.id);
      if (!hit.length) return { ok: false, question: `There is no ${pWrong.name} in this sheet.` };
      if (hit.length > 1) return { ok: false, question: `There are ${hit.length} ${pWrong.name} rows. Which one — say the quantity, for example "change the 5 kg ${pWrong.name.toLowerCase()} to …"?` };
      const pWant = productMentions(chg[2], s.products)[0]?.p;
      const d = hit[0];
      if (pWant) { d.productId = pWant.id; d.productGuess = undefined; }
      else { d.productId = undefined; d.productGuess = chg[2].trim(); d.newProductUnit = s.products.find(p => p.id === pWrong.id)?.unit; }
      d.productFromContext = false;
      if (d.rateFromCatalog) { d.rate = pWant?.price; d.amount = undefined; d.rateFromCatalog = !!pWant; fillTotals(d); }
      return { ok: true, drafts: ds, message: `Changed ${pWrong.name} to ${pWant?.name ?? cap(chg[2].trim())}${pWant ? '' : ' (new product — it will be added to your stock list)'}.` };
    }
  }

  // 3. "change the customer/supplier to X", "the supplier was Ravi"
  const pcRaw = /\b(customer|supplier|party|name)\b.*?\b(to|is|was|as|should be)\s+(\p{L}[\p{L} ]*)$/u.exec(t);
  // "the supplier is Selvam Traders for the oil" → name "selvam traders"; "for the oil" picks the row (via mentions)
  const pc = pcRaw ? [pcRaw[0], pcRaw[1], pcRaw[2], pcRaw[3].replace(/\s+(for|of|on|in)\s+.*$/, '')] as const : null;
  if (pc) {
    const kindTypes: DraftType[] = pc[1] === 'supplier' ? ['purchase', 'payment_out'] : pc[1] === 'customer' ? ['sale', 'payment_in'] : ['sale', 'payment_in', 'purchase', 'payment_out'];
    const candidates = ds.filter(d => kindTypes.includes(d.type));
    if (!candidates.length) return { ok: false, question: `There is no item with a ${pc[1]} to change.` };
    // which row? the named product → the only row missing one → the only row → ask
    const named = mentions[0] ? candidates.filter(d => d.productId === mentions[0].p.id) : [];
    const missing = candidates.filter(d => !d.partyId && !d.partyName);
    const target = named.length === 1 ? named[0] : candidates.length === 1 ? candidates[0] : missing.length === 1 ? missing[0] : undefined;
    if (!target) return { ok: false, question: `Which item should have ${cap(pc[3].trim())} as ${pc[1]}? ${candidates.map(nameOf).join(', ')} — or say "for all".` };
    if (/\b(all|every|everything)\b/.test(t)) { candidates.forEach(d => setParty(d, pc[3].replace(/\b(for )?(all|every|everything)\b/g, ''), s)); return { ok: true, drafts: ds, message: `${cap(pc[1])} set for all items.` }; }
    setParty(target, pc[3], s);
    const wrongRole = s.parties.find(x => x.name.toLowerCase() === pc[3].trim().toLowerCase() && !kindTypes.includes(x.kind === 'customer' ? 'sale' : 'purchase'));
    return { ok: true, drafts: ds, message: `${cap(pc[1])} for ${nameOf(target)} set to ${cap(pc[3].trim())}.${wrongRole ? ` ${wrongRole.name} is saved as a ${wrongRole.kind}, so a new ${pc[1]} of that name will be added.` : ''}` };
  }

  // 3b. "the price is 300 rupees, not 250" — find the row that had 250
  const swapNum = /(\d+(?:\.\d+)?)(?: rs)?\s*,?\s*(?:not|instead of) (\d+(?:\.\d+)?)/.exec(t) ?? /not (\d+(?:\.\d+)?)(?: rs)?\s*,?\s*(?:but |it'?s |it is )?(\d+(?:\.\d+)?)/.exec(t);
  if (swapNum) {
    const [nv, ov] = /^not/.test(swapNum[0]) ? [parseFloat(swapNum[2]), parseFloat(swapNum[1])] : [parseFloat(swapNum[1]), parseFloat(swapNum[2])];
    const byAmt = ds.filter(d => d.amount === ov), byRate = ds.filter(d => d.rate === ov), byQty = ds.filter(d => d.qty === ov);
    const pool = byAmt.length ? byAmt : byRate.length ? byRate : byQty;
    const scoped = mentions[0] ? pool.filter(d => d.productId === mentions[0].p.id) : pool;
    if (scoped.length !== 1) return { ok: false, question: scoped.length ? `More than one item has ${ov}. Which product?` : `No item has ${ov}. Which item should change?` };
    const d = scoped[0];
    d.ambiguousMoney = undefined; d.rateFromCatalog = false;
    if (byAmt.includes(d)) { d.amount = nv; d.rate = undefined; fillTotals(d); return { ok: true, drafts: ds, message: `${nameOf(d)} total changed from ${inr(ov)} to ${inr(nv)}.` }; }
    if (byRate.includes(d)) { d.rate = nv; d.amount = undefined; fillTotals(d); return { ok: true, drafts: ds, message: `${nameOf(d)} rate changed from ${inr(ov)} to ${inr(nv)}.` }; }
    const keep = d.rate !== undefined; d.qty = nv; if (keep) { d.amount = undefined; fillTotals(d); }
    return { ok: true, drafts: ds, message: `${nameOf(d)} quantity changed from ${qtyStr(ov)} to ${qtyStr(nv)}.` };
  }

  // Target for quantity / price changes: named product, else the only goods item, else ask
  const pickTarget = (): Draft | string => {
    if (mentions[0]) {
      const same = ds.filter(d => d.productId === mentions[0].p.id);
      if (!same.length) return `There is no ${mentions[0].p.name} in the pending items.`;
      // several rows of the same product: never guess which one
      if (same.length > 1) return `There are ${same.length} ${mentions[0].p.name} rows — ${same.map(d => `${d.qty !== undefined ? `${qtyStr(d.qty)} ${unitOf(d, s)}` : 'no quantity'}${d.amount !== undefined ? ` for ${inr(d.amount)}` : ''}`).join(' and ')}. Which one do you mean?`;
      return same[0];
    }
    if (goods.length === 1) return goods[0];
    if (/\b(last|that)\b/.test(t) && goods.length) return goods[goods.length - 1];
    return goods.length ? `Which item? ${goods.map(nameOf).join(' or ')}?` : 'There is no item with a quantity or price to change.';
  };

  const words = t.split(' ');
  const num = (re: RegExp) => { const m = re.exec(t); return m ? parseFloat(m[1]) : undefined; };

  // 4. price / rate / total
  const m4 = moneyIn(t);
  if (m4) {
    const target = ds.length === 1 && !goods.length ? ds[0] : pickTarget();
    if (typeof target === 'string') return { ok: false, question: target };
    if (target.type !== 'sale' && target.type !== 'purchase') { target.amount = m4.value; return { ok: true, drafts: ds, message: `Amount set to ${inr(m4.value)}.` }; }
    return { ok: true, drafts: ds, message: setMoney(target, m4, s, nameOf(target)) };
  }

  // 5. quantity
  const qi = words.findIndex((w, i) => UNITS.has(w) && /^\d+(\.\d+)?$/.test(words[i - 1] ?? ''));
  const q = qi > 0 ? parseFloat(words[qi - 1]) : num(/\b(?:make it|make that|quantity|qty)(?: is| to)? (\d+(?:\.\d+)?)/);
  if (q !== undefined) {
    const target = pickTarget();
    if (typeof target === 'string') return { ok: false, question: target };
    const keepRate = target.rate !== undefined;
    target.qty = q;
    if (keepRate) { target.amount = undefined; fillTotals(target); }
    else if (target.amount !== undefined) { target.rate = undefined; fillTotals(target); }
    return { ok: true, drafts: ds, message: `${nameOf(target)} quantity set to ${qtyStr(q)} ${unitOf(target, s)}.` };
  }

  return { ok: false, question: 'I could not tell what to change. You can say "make it 3 kg", "the price is 45", "change the customer to Ravi", or edit the item directly.' };
}

/** Money in a follow-up or correction, and what kind it is: an explicit rate, an explicit total, or a generic "price" / bare amount. */
function moneyIn(t: string): { value: number; kind: 'rate' | 'total' | 'generic' } | null {
  const n = (re: RegExp) => { const m = re.exec(t); return m ? parseFloat(m[1]) : undefined; };
  const rate = n(/\brate\b.*?(\d+(?:\.\d+)?)/) ?? n(/(\d+(?:\.\d+)?) (?:rs )?per\b/) ?? n(/\bper (?:kg|g|litre|packet|piece|dozen|bag)\b.*?(\d+(?:\.\d+)?)/);
  if (rate !== undefined) return { value: rate, kind: 'rate' };
  const total = n(/\b(?:total|amount|bill)\b.*?(\d+(?:\.\d+)?)/) ?? n(/(\d+(?:\.\d+)?) (?:rs )?(?:total|in total|altogether|for all|for everything)\b/) ?? n(/\b(?:paid|cost|costs|came to)\b.*?(\d+(?:\.\d+)?)/);
  if (total !== undefined) return { value: total, kind: 'total' };
  const price = n(/\b(?:price|cost)\b.*?(\d+(?:\.\d+)?)/) ?? n(/(\d+(?:\.\d+)?) rs\b/) ?? n(/^(?:it'?s |its |it is |for |at )(\d+(?:\.\d+)?)$/);
  if (price !== undefined) return { value: price, kind: 'generic' };
  return null;
}

/** Put money on a row. A generic "price" replaces whatever kind was said before (rate or total);
 *  if nothing was said before and the quantity is more than 1, ask whether it is per unit or total. */
function setMoney(d: Draft, m: { value: number; kind: 'rate' | 'total' | 'generic' }, s: State, name: string): string {
  // a generic "price" means the same kind of price the row is showing: its list price is per unit
  const kind = m.kind !== 'generic' ? m.kind : d.moneyGiven ?? (d.rateFromCatalog ? 'rate' : !d.qty || d.qty === 1 ? 'total' : undefined);
  d.rateFromCatalog = false;
  d.ambiguousMoney = undefined;
  if (kind === 'rate') { d.rate = m.value; d.amount = undefined; d.moneyGiven = 'rate'; fillTotals(d); return `${name} rate set to ${inr(m.value)} per ${unitOf(d, s)}${d.amount !== undefined ? ` (total ${inr(d.amount)})` : ''}.`; }
  if (kind === 'total') { d.amount = m.value; d.rate = undefined; d.moneyGiven = 'total'; fillTotals(d); return `${name} total set to ${inr(m.value)}.`; }
  d.ambiguousMoney = m.value; d.rate = undefined; d.amount = undefined;
  return `Is ₹${m.value} the price per ${unitOf(d, s)} or the total for ${name}? Say "per ${unitOf(d, s)}" or "total".`;
}

/**
 * A follow-up that completes or corrects a pending row without a new transaction verb:
 *   "The price for the sugar is 90" · "It is 3 kilos" · "90 rupees total" · "per kg"
 * Returns null when the text is not a follow-up (e.g. "I also bought 5 kg rice" — a new item).
 */
export function applyFollowUp(raw: string, drafts: Draft[], s: State): CorrectionResult | null {
  const t = normalize(raw, s).replace(/\s*[.,;:!?]+\s*$/, '').replace(/\s+[.,;:]\s+/g, ' ').replace(/^(and|so|ok|okay|also)\s+/, '');
  const goods = drafts.filter(d => d.type === 'sale' || d.type === 'purchase');
  if (!goods.length) return null;
  // a new transaction verb means a new item, not a follow-up
  if (/\b(bought|buy|purchased|sold|sell|spent|received|gave|add|added|another|also|becha|kharida|vithen|vaanginen)\b/.test(t)) return null;
  const mentions = productMentions(t, s.products);
  const words = t.split(' ');
  const qi = words.findIndex((w, i) => UNITS.has(w) && /^\d+(\.\d+)?$/.test(words[i - 1] ?? ''));
  const qty = qi > 0 ? parseFloat(words[qi - 1]) : undefined;
  const money = moneyIn(qi > 0 ? words.filter((_, i) => i !== qi - 1 && i !== qi).join(' ') : t);
  // answering "per kg or total?" for a row that is waiting
  const waiting = drafts.filter(d => d.ambiguousMoney !== undefined);
  if (!qty && !money && waiting.length === 1 && /\b(per|each|rate|total|altogether|in total)\b/.test(t)) {
    const d = { ...waiting[0] };
    const out = drafts.map(x => (x.key === d.key ? d : x));
    const name = s.products.find(p => p.id === d.productId)?.name ?? 'item';
    return { ok: true, drafts: out, message: setMoney(d, { value: waiting[0].ambiguousMoney!, kind: /\btotal|altogether\b/.test(t) ? 'total' : 'rate' }, s, name) };
  }
  if (qty === undefined && !money) return null;
  // just an amount, and exactly one row is waiting for its money → it answers that row
  if (!mentions[0] && qty === undefined && money && waiting.length === 1) {
    const d = { ...waiting[0] };
    const name = s.products.find(p => p.id === d.productId)?.name ?? 'item';
    const msg = setMoney(d, money.kind === 'generic' && money.value === waiting[0].ambiguousMoney ? { ...money, kind: 'total' } : money, s, name);
    return { ok: true, drafts: drafts.map(x => (x.key === d.key ? d : x)), message: msg };
  }
  const refersBack = /^(the |its |it'?s |it is |that |this |price|rate|cost|quantity|qty|total)/.test(t) || /\bfor (the|that) \p{L}+/u.test(t);
  // which row? named product → rows of it; otherwise rows missing what is being supplied
  let pool = mentions[0] ? goods.filter(d => d.productId === mentions[0].p.id) : goods;
  if (mentions[0] && !pool.length) return null; // a product not in the sheet: that's a new item
  if (!mentions[0] && !refersBack) return null;
  const missing = pool.filter(d => (qty !== undefined && d.qty === undefined) || (money && d.amount === undefined && d.ambiguousMoney === undefined));
  // a fully specified new item ("5 kg rice for 250") is not a follow-up even if it names a product already in the sheet
  if (mentions[0] && !refersBack && !missing.length) return null;
  const candidates = missing.length ? missing : pool;
  const nameOf = (d: Draft) => s.products.find(p => p.id === d.productId)?.name ?? d.productGuess ?? 'item';
  if (candidates.length > 1) {
    return { ok: false, question: `Which ${mentions[0]?.p.name ?? 'item'} do you mean — ${candidates.map(d => `${nameOf(d)}${d.qty !== undefined ? ` ${qtyStr(d.qty)} ${unitOf(d, s)}` : ''}${d.amount !== undefined ? ` for ${inr(d.amount)}` : ''}`).join(' or ')}?` };
  }
  const target = { ...candidates[0] };
  const msgs: string[] = [];
  if (qty !== undefined) {
    const keepRate = target.rate !== undefined && target.moneyGiven === 'rate';
    target.qty = qty;
    if (keepRate) { target.amount = undefined; fillTotals(target); }
    else if (target.amount !== undefined) { target.rate = undefined; fillTotals(target); }
    msgs.push(`${nameOf(target)} quantity set to ${qtyStr(qty)} ${unitOf(target, s)}.`);
  }
  if (money) msgs.push(setMoney(target, money, s, nameOf(target)));
  return { ok: true, drafts: drafts.map(d => (d.key === target.key ? target : d)), message: msgs.join(' ') };
}

function setParty(d: Draft, name: string, s: State) {
  const n = name.trim().toLowerCase();
  const want = d.type === 'sale' || d.type === 'payment_in' ? 'customer' : 'supplier';
  // only link to someone saved with the right role; otherwise a new supplier/customer of that name is proposed
  const p = s.parties.find(x => x.name.toLowerCase() === n && x.kind === want);
  if (p) { d.partyId = p.id; d.partyName = undefined; } else { d.partyId = undefined; d.partyName = cap(name.trim()); }
  d.partyFromContext = false;
}

export const unitOf = (d: Draft, s: State) => s.products.find(p => p.id === d.productId)?.unit ?? d.newProductUnit ?? 'unit';

/* ---------------- review validation ---------------- */
export function draftIssues(drafts: Draft[], s: State, derived: Derived): Issue[] {
  const issues: Issue[] = [];
  const pending = new Map<string, number>();
  for (const d of drafts) {
    const add = (level: Issue['level'], field: string, msg: string) => issues.push({ key: d.key, level, field, msg });
    const prod = s.products.find(p => p.id === d.productId);
    const party = s.parties.find(p => p.id === d.partyId);
    const wantKind = d.type === 'sale' || d.type === 'payment_in' ? 'customer' : d.type === 'expense' ? undefined : 'supplier';
    if (d.type === 'sale' || d.type === 'purchase') {
      if (!prod && d.productGuess && !d.newProductUnit) add('block', 'product', `"${d.productGuess}" is not in your stock list. Pick a product, or add it as new.`);
      if ((prod || d.newProductUnit) && !(d.qty && d.qty > 0)) add('block', 'qty', 'Quantity is missing.');
      if (d.ambiguousMoney !== undefined) add('block', 'rate', `Is ₹${d.ambiguousMoney} the price per ${unitOf(d, s)} or the total?`);
      else if (!(d.amount && d.amount > 0)) add('block', 'amount', d.type === 'purchase' ? 'Purchase price is missing — say or type the rate or total.' : 'Price is missing.');
      if (d.productFromContext && prod) add('warn', 'product', `Product not named here — using ${prod.name} from earlier in the sentence.`);
      if (d.rateFromCatalog) add('warn', 'rate', `Price not said — using your list price ${inr(d.rate ?? 0)}/${unitOf(d, s)}.`);
      if (!d.paid && !party && !d.partyName) add('block', 'party', d.type === 'sale' ? 'Udhaar sale — whose khata?' : 'Purchase on credit — which supplier?');
      if (d.qty && d.rate !== undefined && d.amount !== undefined && Math.abs(d.qty * d.rate - d.amount) > 0.5) add('warn', 'amount', `${qtyStr(d.qty)} × ${inr(d.rate)} = ${inr(d.qty * d.rate)}, but total says ${inr(d.amount)}.`);
      if (prod && d.qty) {
        const before = (derived.stock.get(prod.id)?.stock ?? 0) + (pending.get(prod.id) ?? 0);
        const delta = d.type === 'purchase' ? d.qty : -d.qty;
        if (d.type === 'sale' && d.qty > before && !d.oversellOk) add('block', 'oversell', `Only ${qtyStr(before)} ${prod.unit} of ${prod.name} in stock. Tick "Sell anyway" to record it as oversold.`);
        pending.set(prod.id, (pending.get(prod.id) ?? 0) + delta);
      }
    } else if (!(d.amount && d.amount > 0)) add('block', 'amount', 'Amount is missing.');
    if ((d.type === 'payment_in' || d.type === 'payment_out') && !party && !d.partyName) add('block', 'party', d.type === 'payment_in' ? 'Who paid you?' : 'Which supplier did you pay?');
    if (party && wantKind && party.kind !== wantKind) add('block', 'party', `${party.name} is saved as a ${party.kind}, but this is a ${wantKind === 'customer' ? 'sale/payment from a customer' : 'purchase/payment to a supplier'}.`);
    if (d.partyName && !party && wantKind) add('warn', 'party', `New ${wantKind} "${d.partyName}" will be added.`);
    if (d.type === 'purchase' && !party && !d.partyName && d.paid) add('warn', 'party', 'Supplier not said.');
    if (d.partyFromContext && (party || d.partyName)) add('warn', 'party', `${wantKind === 'customer' ? 'Customer' : 'Supplier'} not named here — using ${party?.name ?? d.partyName} from earlier in the sentence.`);
    if (d.type === 'expense' && d.category === 'Other') add('warn', 'category', 'Expense type not recognised — saved as Other.');
    if (d.dateNote) add('warn', 'date', d.dateNote);
  }
  return issues;
}

/** Convert reviewed drafts into transactions (+ any new products/parties). Returns null if anything still blocks. */
export function draftsToTxns(drafts: Draft[], s: State, derived: Derived, via: Txn['via'] = 'voice') {
  if (draftIssues(drafts, s, derived).some(i => i.level === 'block')) return null;
  const batchId = uid();
  const newParties: Party[] = [];
  const newProducts: Product[] = [];
  const txns: Txn[] = drafts.map((d, i) => {
    let partyId = d.partyId;
    const wantKind = d.type === 'sale' || d.type === 'payment_in' ? 'customer' : 'supplier';
    if (!partyId && d.partyName && d.type !== 'expense') {
      const existing = newParties.find(p => p.name.toLowerCase() === d.partyName!.toLowerCase() && p.kind === wantKind);
      if (existing) partyId = existing.id;
      else { const p: Party = { id: uid(), name: d.partyName, phone: '', kind: wantKind }; newParties.push(p); partyId = p.id; }
    }
    let productId = d.productId;
    if (!productId && d.productGuess && d.newProductUnit) {
      const existing = newProducts.find(p => p.name.toLowerCase() === d.productGuess!.toLowerCase());
      if (existing) productId = existing.id;
      else {
        const rate = d.rate ?? (d.qty ? (d.amount ?? 0) / d.qty : 0);
        const p: Product = { id: uid(), name: cap(d.productGuess), unit: d.newProductUnit, price: d.type === 'sale' ? rate : round2(rate * 1.2), openingStock: 0, openingCost: d.type === 'purchase' ? rate : 0, low: 0, aliases: [] };
        newProducts.push(p); productId = p.id;
      }
    }
    const isGoods = d.type === 'sale' || d.type === 'purchase';
    return {
      id: uid(), type: d.type, amount: round2(d.amount ?? 0), via, batchId,
      at: d.at + i, // keep spoken order stable
      note: d.note,
      ...(isGoods ? { productId, qty: productId ? d.qty : undefined, rate: d.rate, paid: d.paid, paymentStated: !!d.paidSaid || !d.paid } : {}),
      ...(d.type !== 'expense' ? { partyId } : { category: d.category }),
      ...(d.method ? { method: d.method } : {}),
    } as Txn;
  });
  return { txns, newParties, newProducts };
}

export function describeDraft(d: Draft, s: State) {
  const prod = s.products.find(p => p.id === d.productId);
  const name = prod?.name ?? (d.productGuess ? cap(d.productGuess) : '');
  const party = s.parties.find(p => p.id === d.partyId)?.name ?? d.partyName;
  const u = prod?.unit ?? d.newProductUnit ?? '';
  const qty = d.qty ? `${qtyStr(d.qty)} ${u} ` : '';
  const at = d.rate !== undefined && d.qty ? ` at ${inr(d.rate)}/${u}` : '';
  const total = d.amount !== undefined ? ` = ${inr(d.amount)}` : '';
  switch (d.type) {
    case 'sale': return `Sold ${qty}${name}${at}${total}${party ? ` to ${party}` : ''}${d.paid ? '' : ' (udhaar)'}`;
    case 'purchase': return `Bought ${qty}${name}${at}${total}${party ? ` from ${party}` : ''}${d.paid ? '' : ' (on credit)'}`;
    case 'expense': return `Expense ${d.category}: ${d.amount !== undefined ? inr(d.amount) : '?'}`;
    case 'payment_in': return `${party ?? 'Customer'} paid you ${d.amount !== undefined ? inr(d.amount) : '?'}`;
    case 'payment_out': return `You paid ${party ?? 'supplier'} ${d.amount !== undefined ? inr(d.amount) : '?'}`;
  }
}

/* ---------------- queries (never create transactions) ---------------- */
function period(t: string, now: number): { from: number; to: number; label: string } {
  const today = startOfDay(now);
  if (/\b(yesterday|nethu|kal)\b/.test(t)) return { from: today - 86400000, to: today, label: 'yesterday' };
  if (/\b(this week|week|hafta|vaaram)\b/.test(t)) return { from: today - 6 * 86400000, to: today + 86400000, label: 'in the last 7 days' };
  if (/\b(this month|month|mahina|maasam)\b/.test(t)) { const d = new Date(now); return { from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(), to: today + 86400000, label: 'this month' }; }
  return { from: today, to: today + 86400000, label: 'today' };
}

export function answerQuery(t: string, s: State, d: Derived, now = Date.now()): string {
  const prod = productMentions(t, s.products)[0]?.p;
  const party = s.parties.find(p => new RegExp(`\\b${esc(p.name.toLowerCase())}\\b`).test(t));
  if (party) {
    const b = partyBalance(s.txns, party);
    if (party.kind === 'customer') return b > 0 ? `${party.name} owes you ${inr(b)}.` : b < 0 ? `You hold an advance of ${inr(-b)} from ${party.name}.` : `${party.name} has no pending dues.`;
    return b > 0 ? `You owe ${party.name} ${inr(b)}.` : b < 0 ? `${party.name} holds an advance of ${inr(-b)} from you.` : `Nothing is due to ${party.name}.`;
  }
  if (prod && /\b(left|stock|remaining|balance|have|how much|kitna|irukku|evvalavu)\b/.test(t) && !/\b(sell|sold|sale|bikri)\b/.test(t)) {
    const st = d.stock.get(prod.id)!;
    return st.stock < 0 ? `${prod.name} is oversold by ${qtyStr(-st.stock)} ${prod.unit}. Record a purchase to correct it.` : `${qtyStr(st.stock)} ${prod.unit} of ${prod.name} left.`;
  }
  if (/\b(low|running out|khatam|kam|reorder)\b/.test(t)) {
    const low = s.products.filter(p => (d.stock.get(p.id)?.stock ?? 0) <= p.low);
    return low.length ? `Running low: ${low.map(p => `${p.name} (${qtyStr(d.stock.get(p.id)!.stock)} ${p.unit})`).join(', ')}.` : 'Nothing is running low.';
  }
  if (/\b(owes? me|owe me|receivable|udhaar|udhar|baaki|who owes|kadan)\b/.test(t)) {
    const list = s.parties.filter(p => p.kind === 'customer').map(p => ({ p, b: partyBalance(s.txns, p) })).filter(x => x.b > 0).sort((a, b) => b.b - a.b);
    return list.length ? `${list.length} customer${list.length > 1 ? 's' : ''} owe you ${inr(list.reduce((a, x) => a + x.b, 0))}: ${list.map(x => `${x.p.name} ${inr(x.b)}`).join(', ')}.` : 'No customer owes you money.';
  }
  if (/\b(i owe|do i owe|payable|supplier dues|suppliers)\b/.test(t)) {
    const list = s.parties.filter(p => p.kind === 'supplier').map(p => ({ p, b: partyBalance(s.txns, p) })).filter(x => x.b > 0);
    return list.length ? `You owe ${inr(list.reduce((a, x) => a + x.b, 0))}: ${list.map(x => `${x.p.name} ${inr(x.b)}`).join(', ')}.` : 'You do not owe any supplier.';
  }
  const per = period(t, now);
  const sum = summarize(s.txns, d, per.from, per.to);
  if (/\b(purchase|purchased|bought|buy|kharid)\b/.test(t)) return `You purchased stock worth ${inr(sum.purchases)} ${per.label}.`;
  if (/\b(expense|expenses|spent|spend|kharcha|selavu)\b/.test(t)) {
    const by = new Map<string, number>();
    s.txns.filter(x => x.type === 'expense' && x.at >= per.from && x.at < per.to).forEach(x => by.set(x.category ?? 'Other', (by.get(x.category ?? 'Other') ?? 0) + x.amount));
    return sum.expenses ? `Expenses ${per.label}: ${inr(sum.expenses)} (${[...by].map(([k, v]) => `${k} ${inr(v)}`).join(', ')}).` : `No expenses ${per.label}.`;
  }
  if (/\b(profit|munafa|labh|laabam|margin)\b/.test(t)) return `Gross profit ${per.label} is ${inr(sum.gross)} (sales ${inr(sum.sales)} minus cost of goods ${inr(sum.cogs)}). After expenses of ${inr(sum.expenses)}, net operating profit is ${inr(sum.net)}.`;
  if (prod) {
    const sold = s.txns.filter(x => x.type === 'sale' && x.productId === prod.id && x.at >= per.from && x.at < per.to);
    return `You sold ${qtyStr(sold.reduce((a, x) => a + (x.qty ?? 0), 0))} ${prod.unit} of ${prod.name} ${per.label}, worth ${inr(sold.reduce((a, x) => a + x.amount, 0))}.`;
  }
  return `Sales ${per.label}: ${inr(sum.sales)}${sum.creditSales ? ` (${inr(sum.creditSales)} on udhaar)` : ''}. Expenses ${inr(sum.expenses)}. Payments received ${inr(sum.paymentsIn)}.`;
}

export const EXAMPLES = [
  'I bought 4 kg rice from Kumar at 30 rupees per kg, sold 3 kg to Ravi at 40 rupees per kg, and paid 200 rupees for transport',
  'Sold 2 kg sugar and 1 kg dal to Lakshmi on udhaar',
  'Ramesh paid 150',
  'Paid Kumar 500',
  'How much did I sell today?',
  'Who owes me money?',
  'How much rice is left?',
];
