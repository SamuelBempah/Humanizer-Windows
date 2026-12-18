// Humanizer engine - deterministic, non-AI. Port of the tested Python engine; data tables are exported from it
// (tools/export_data.py) so both stay in sync. Works in a Web Worker, the renderer, or Node.
import * as Adv from './advanced.js';
import * as X from './extra.js';
import * as L from './learner.js';
const rank = t => { const s = score(t), l = L.score(t); return l == null ? s : 0.5 * s + 0.5 * l; };
let ADV = true; export const setAdvanced = v => { ADV = !!v; };
let D = null, P = null, SWAPPABLE = new Set(), VERB_RES = [], PHRASE_RES = [], CONTRACT_RES = [];
let LEAD_ALT = '', SPLIT_RE = /,\s+(which|and|but|so|because)\s+(?=(\w+))/gi;

const SENT_RE = /(?<=[.!?])\s+(?=[A-Z"“(\[§])/;
export const words = t => (t.toLowerCase().match(/[a-z']+/g) || []);
export const sentences = t => t.trim().split(SENT_RE).filter(Boolean);
const cap1 = x => x ? x[0].toUpperCase() + x.slice(1) : x;
const capWord = x => x ? x[0].toUpperCase() + x.slice(1).toLowerCase() : x;
const isUpper = c => c && c !== c.toLowerCase();
const _case = (old, nw) => (isUpper(old[0]) && nw) ? cap1(nw) : nw;
const count = (s, sub) => s.split(sub).length - 1;
const mean = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const pstdev = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };

export function init(data, profile) {
  D = { ...data }; P = profile;
  D.PHRASES = data.PHRASES.concat(X.PHRASES); D.VERBS = data.VERBS.concat(X.VERBS); D.WORD_SWAPS = { ...X.WORD_SWAPS, ...data.WORD_SWAPS };
  D._conn = new Set(D.STRICT_CONN); D._lead = new Set(D.SAFE_LEAD); D._subj = new Set(D.SUBJ);
  D._abbr = new Set(D.ABBR); D._stop = new Set(D.STOPW);
  VERB_RES = [];
  for (const [formal, alts] of D.VERBS) formal.split('|').forEach((f, i) =>
    VERB_RES.push([new RegExp(`\\b${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), i, alts.map(a => a.split('|'))]));
  PHRASE_RES = D.PHRASES.map(([p, o]) => [new RegExp(p, 'gi'), o]);
  CONTRACT_RES = D.CONTRACT.map(([p, r]) => [new RegExp(p, r === "I'm" ? 'g' : 'gi'), r]);
  LEAD_ALT = D.SAFE_LEAD.join('|');
  SWAPPABLE = new Set(Object.keys(D.WORD_SWAPS));
  for (const [formal, alts] of D.VERBS) for (const f of [formal, ...alts]) f.replace(/\|/g, ' ').split(' ').forEach(w => SWAPPABLE.add(w));
  D.AI_PHRASES.forEach(p => words(p).forEach(w => SWAPPABLE.add(w)));
  D.PHRASES.forEach(([, o]) => o.forEach(x => words(x).forEach(w => SWAPPABLE.add(w))));
}

// ---------------------------------------------------------------- detector
function logPpl(toks) {
  const { uni, bi, n: N } = P; const V = Object.keys(uni).length + 1; let lp = 0;
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i], b = toks[i + 1];
    const pu = ((uni[b] || 0) + 0.5) / (N + 0.5 * V), ca = uni[a] || 0;
    const pb = ca ? (bi[a + ' ' + b] || 0) / ca : 0;
    lp += Math.log(0.7 * pb + 0.3 * pu);
  }
  return -lp / Math.max(toks.length - 1, 1);
}

export function features(text) {
  const ss = sentences(text), ws = words(text), low = text.toLowerCase();
  const lens = ss.map(s => words(s).length); if (!lens.length) lens.push(ws.length);
  const m = mean(lens), cv = m ? pstdev(lens) / m : 0, f = {};
  f.burst = ss.length > 2 ? Math.max(0, 1 - Math.min(cv / 0.6, 1)) : 0.35;
  f.phrase = Math.min(D.AI_PHRASES.reduce((a, p) => a + count(low, p), 0) / Math.max(ws.length / 20, 1), 1);
  f.conn = Math.min(ss.filter(s => { const w = words(s)[0]; return w && D._conn.has(w); }).length / Math.max(ss.length, 1) / 0.3, 1);
  const ttr = new Set(ws).size / ws.length;
  f.ttr = ws.length > 60 ? Math.max(0, Math.min((ttr - 0.45) / 0.3, 1)) : 0.5;
  f.long = m > 24 ? 1 : m > 14 ? (m - 14) / 10 : 0;
  f.nocontr = /\b\w+'(t|s|re|ve|ll|d|m)\b/.test(text) ? 0 : 1;
  f.nofp = /\b(I|my|we|our|me)\b/.test(text) ? 0 : 1;
  const tri = (text.match(/\b\w+, \w+(?: \w+)?,? (?:and|or) \w+/g) || []).length;
  f.habit = Math.min((count(text, '—') * 2 + count(text, ' – ') * 2 + tri + count(low, 'not only')
    + (low.match(/\bnot (?:just|only) .{3,60}?\bbut\b/g) || []).length) / Math.max(ss.length, 1) / 0.5, 1);
  f.pred = 0.5;
  if (P.lp_mean && ws.length >= 25) f.pred = Math.min(Math.max((P.lp_mean - logPpl(ws)) / P.lp_sd / 3, 0), 1);
  return f;
}

export function score(text) {
  if (words(text).length < 12) return 0;
  const f = features(text);
  const s = 0.24 * f.burst + 0.24 * f.phrase + 0.12 * f.conn + 0.06 * f.ttr + 0.07 * f.long
    + 0.05 * f.nocontr + 0.04 * f.nofp + 0.06 * f.habit + 0.12 * f.pred;
  return Math.round(Math.min(Math.max(s, 0), 1) * 1000) / 1000;
}

/** Why a paragraph scores high: the exact phrases found + the rhythm/voice habits, for the UI. */
export function explain(text) {
  const low = text.toLowerCase(), f = features(text), found = [];
  for (const p of D.AI_PHRASES) if (low.includes(p)) found.push(p);
  const reasons = [];
  if (found.length) reasons.push({ k: 'phrases', label: 'Stock AI phrasing', detail: found.slice(0, 6).join(', ') });
  if (f.burst > 0.55) reasons.push({ k: 'rhythm', label: 'Even sentence rhythm', detail: 'sentences are all about the same length' });
  if (f.conn > 0.4) reasons.push({ k: 'connectors', label: 'Connector openers', detail: 'many sentences start with Moreover / Furthermore / However' });
  if (f.habit > 0.4) reasons.push({ k: 'habits', label: 'Dash & list habits', detail: 'em-dashes, "not only … but", tidy lists of three' });
  if (f.nocontr && f.nofp) reasons.push({ k: 'voice', label: 'No personal voice', detail: 'no contractions or first person' });
  if (f.long > 0.5) reasons.push({ k: 'long', label: 'Long sentences', detail: 'average sentence is very long' });
  if (f.pred > 0.5) reasons.push({ k: 'pred', label: 'Very predictable wording', detail: 'word choices are more predictable than typical human text' });
  return { phrases: found, reasons };
}

// ----------------------------------------------------------------- rewrite
export function rng(seed) {                 // mulberry32
  let a = seed >>> 0;
  const r = () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  r.choice = arr => arr[Math.floor(r() * arr.length)];
  return r;
}
const crc = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };

function sub(text, re, fn) {                 // like Python re.sub with fn(match, offset, whole)
  const whole = text; re.lastIndex = 0;
  return whole.replace(re, (...a) => { const i = a.findIndex(x => typeof x === 'number'); return fn(a[0], a[i], whole, a.slice(1, i)); });
}

function swap(text, r, strength) {
  for (const [re, opts] of PHRASE_RES) {
    text = sub(text, re, (m, off, whole) => {
      if (r() > strength) return m;
      const o = r.choice(opts); if (!o) return '';
      const before = whole.slice(0, off).trimEnd();
      if (before && !'.!?:\n'.includes(before[before.length - 1]) && !o.startsWith('I ')) return o[0].toLowerCase() + o.slice(1);
      return _case(m, o);
    });
  }
  const AUX = /\b(?:was|were|been|be|is|are|am|being|has|have|had|get|gets|got|getting)\s+(?:\w+ly\s+)?$/i, PP = { showed: 'shown', began: 'begun', chose: 'chosen', got: 'gotten', 'found out': 'found out' };
  for (const [re, idx, alts] of VERB_RES) text = sub(text, re, (m, off, whole) => {
    if (r() > strength) return m;
    let o = r.choice(alts)[idx];
    if (idx === 2 && AUX.test(whole.slice(Math.max(0, off - 24), off))) o = PP[o] || o;   // "was demonstrated" -> "was shown", not "was showed"
    return _case(m, o);
  });
  return text.replace(/\b[A-Za-z][A-Za-z-]+\b/g, w => {
    const o = D.WORD_SWAPS[w.toLowerCase()];
    return (o && r() <= strength) ? _case(w, r.choice(o)) : w;
  });
}
const dashes = t => t.replace(/\s*—\s*|\s+–\s+|\s+-\s+/g, ', ');

function reorder(s, r) {
  const SUBS = 'Because|Although|Though|While|Since|Whereas|Unless|When';
  let m = s.match(new RegExp(`^(${SUBS}) ([^,;]{12,}), (${LEAD_ALT}) ([^,;]*?)([.!?])$`, 'i'));
  if (m && r() < 0.6) return `${capWord(m[3])} ${m[4]} ${m[1].toLowerCase()} ${m[2]}${m[5]}`;
  m = s.match(new RegExp(`^(${LEAD_ALT}) ([^,;]*?), (${SUBS.toLowerCase()}) ([^,;]{12,})([.!?])$`, 'i'));
  if (m && r() < 0.6) return `${capWord(m[3])} ${m[4]}, ${m[1].toLowerCase()} ${m[2]}${m[5]}`;
  return s;
}

function vary(ss, r, strength) {
  const out = []; let i = 0;
  while (i < ss.length) {
    const s = ss[i], n = words(s).length;
    if (n > 24 && r() < strength) {
      let done = false; const re = new RegExp(SPLIT_RE.source, 'gi'); let m;
      while ((m = re.exec(s))) {
        const conj = m[1].toLowerCase(), nxt = m[2].toLowerCase();
        if (conj !== 'which' && !D._subj.has(nxt)) continue;
        const head = s.slice(0, m.index).replace(/,+$/, '') + '.';
        let tail = s.slice(m.index + m[0].length);
        const lead = { which: 'This ', and: '', but: 'But ', so: 'So ', because: "That's because " }[conj];
        tail = lead + (lead ? tail : cap1(tail));
        if (words(head).length >= 6 && words(tail).length >= 5) { out.push(head, tail); done = true; break; }
      }
      if (!done) out.push(s);
      i++; continue;
    }
    if (s.includes(';') && n > 16 && r() < 0.7) {
      const k = s.indexOf(';'), a = s.slice(0, k), b = s.slice(k + 1).trim();
      if (b && words(b).length > 4) { out.push(a.trim() + '.', cap1(b)); i++; continue; }
    }
    if (n < 9 && i + 1 < ss.length && words(ss[i + 1]).length < 13 && r() < 0.45) {
      const nxt = ss[i + 1], w0 = words(nxt)[0];
      if (w0 && D._lead.has(w0) && !/[?!]$/.test(s)) {
        out.push(s.replace(/\.+$/, '') + (r() < 0.5 ? ', and ' : '; ') + nxt[0].toLowerCase() + nxt.slice(1)); i += 2; continue;
      }
    }
    out.push(s); i++;
  }
  return out;
}

function tidy(text) {
  text = text.replace(/(\b(?:Also|Plus|Still|And|But|So),)(\s+[^.!?]*[.!?]\s+)\1/g, (m, a, b) => a + b);
  text = text.replace(/\s{2,}/g, ' ').replace(/\s+([,.;:!?])/g, '$1').replace(/,\s*,/g, ',').replace(/([.!?])\s*\./g, '$1');
  const t = text;
  text = sub(t, /(^|[.!?]\s+)([a-z])/g, (m, off, whole, g) => {
    const start = off + g[0].length;
    const prev = whole.slice(0, start).match(/(\w+(?:\.\w+)*)\.\s*$/);
    if (prev && D._abbr.has(prev[1].toLowerCase())) return m;
    return g[0] + g[1].toUpperCase();
  });
  return text.trim();
}

export function rulesRewrite(text, r, strength = 0.8) {
  text = dashes(swap(text, r, strength));
  for (const [re, rep] of CONTRACT_RES) text = sub(text, re, m => r() < 0.6 * strength + 0.2 ? _case(m, rep) : m);
  let ss = sentences(tidy(text)).map(s => reorder(s, r));
  if (ADV) ss = ss.map(s => Adv.sentencePass(s, r, strength));
  const out = tidy(vary(ss, r, strength).join(' '));
  return ADV ? Adv.fixArticles(out) : out;
}


const PROT = /https?:\/\/\S+|\b[\w.+-]+@[\w-]+\.[\w.]+|\([^()]*\b(?:19|20)\d{2}[a-z]?\)|\[\d+(?:\s*[,–-]\s*\d+)*\]|"[^"]{3,}"|“[^”]{3,}”/g;
export function mask(t) { const items = []; return [t.replace(PROT, m => { items.push(m); return `§${items.length - 1}§`; }), items]; }
export const unmask = (t, items) => items.reduce((a, s, i) => a.split(`§${i}§`).join(s), t);
export const intact = (t, items) => items.every((_, i) => count(t, `§${i}§`) === 1);
const content = t => new Set(words(t).filter(w => w.length > 3 && !D._stop.has(w) && !SWAPPABLE.has(w)));
export function similarity(a, b) {
  const A = content(a), B = content(b); const U = new Set([...A, ...B]); if (!U.size) return 1;
  let i = 0; for (const x of A) if (B.has(x)) i++; return i / U.size;
}

/** Best-of-N rewrite of one paragraph. opts: {target, candidates, maxRounds, minSim, seed}. */
export function humanizeParagraph(orig, cur, o) {
  const before = score(cur); if (before <= o.localTarget) return { text: cur, before, after: before };
  let best = cur, bestS = before;
  for (let rnd = 0; rnd < o.maxRounds; rnd++) {
    const [masked, items] = mask(best); const cands = [];
    for (let k = 0; k < o.candidates; k++) {
      const r = rng((o.seed || 0) * 100003 + (crc(orig) % 99991) + rnd * 131 + k);
      let c = rulesRewrite(masked, r, 0.55 + 0.45 * (k / Math.max(o.candidates - 1, 1)));
      if (!intact(c, items)) continue;
      c = unmask(c, items);
      if (similarity(orig, c) < o.minSim || !sane(orig, c)) continue;
      const ratio = c.length / Math.max(orig.length, 1); if (ratio < 0.6 || ratio > 1.3) continue;
      cands.push([score(c), c, rank(c)]);
    }
    if (!cands.length) break;
    cands.sort((a, b) => a[2] - b[2]);
    const top = cands.find(x => x[0] <= bestS + 0.02) || cands[0];
    if (top[1] !== best && top[0] <= bestS + 0.01) { bestS = Math.min(bestS, top[0]); best = top[1]; }
    if (bestS <= o.localTarget) break;
  }
  return { text: best, before, after: bestS };
}

/** Up to o.k distinct, safe rewrite candidates of `cur` (for scoring against a real checker). */
export function candidatesFor(orig, cur, o) {
  const [masked, items] = mask(cur), seen = new Set([cur]), out = [];
  for (let k = 0; k < o.tries && out.length < o.k; k++) {
    const r = rng((o.seed || 0) * 100003 + (crc(orig) % 99991) + k * 977);
    let c = rulesRewrite(masked, r, 0.6 + 0.4 * (k / Math.max(o.tries - 1, 1)));
    if (!intact(c, items)) continue;
    c = unmask(c, items);
    if (seen.has(c) || similarity(orig, c) < o.minSim || !sane(orig, c)) continue;
    const ratio = c.length / Math.max(orig.length, 1); if (ratio < 0.6 || ratio > 1.3) continue;
    seen.add(c); out.push(c);
  }
  return out.sort((a, b) => rank(a) - rank(b));
}

/** Is an AI rewrite safe to use? Same facts: numbers, URLs, quotes, citations kept; length and wording sane. */
export function vet(orig, text) {
  if (!text || text === orig || !sane(orig, text)) return false;
  const nums = t => (t.match(/\d[\d.,]*/g) || []).map(x => x.replace(/[.,]$/, '')).sort().join('|');
  if (nums(orig) !== nums(text)) return false;
  const [, items] = mask(orig); if (!items.every(s => text.includes(s))) return false;
  const ratio = text.length / Math.max(orig.length, 1); if (ratio < 0.55 || ratio > 1.5) return false;
  return similarity(orig, text) >= 0.3;
}

/** Quality gate for any rewrite: nothing it adds may look broken (doubled punctuation, repeated words, lost brackets...). */
export function sane(orig, t) {
  const n = (re, s) => (s.match(re) || []).length;
  const RULES = [/[,;:!?]\s*[,;:]/g, /\.\s*,/g, /,{2,}|;{2,}|:{2,}/g, /\s[,.;:!?]/g, /[—–]\s*[—–]/g, /\b(?!had\b|that\b)(\w{2,}) \1\b/gi, /\bto to\b|\bof of\b|\bthe a\b|\ba the\b/gi];
  for (const re of RULES) if (n(re, t) > n(re, orig)) return false;
  for (const [a, b] of [['(', ')'], ['[', ']'], ['“', '”']]) if (n(new RegExp('\\' + a, 'g'), t) !== n(new RegExp('\\' + a, 'g'), orig) || n(new RegExp('\\' + b, 'g'), t) !== n(new RegExp('\\' + b, 'g'), orig)) return false;
  if ((t.match(/"/g) || []).length % 2 !== (orig.match(/"/g) || []).length % 2) return false;
  if (/^[A-Z]/.test(orig.trim()) && !/^[A-Z0-9"“(\[§]/.test(t.trim())) return false;
  if (!/[.!?”")\]:]$/.test(t.trim()) && /[.!?”")\]]$/.test(orig.trim())) return false;
  return true;
}
