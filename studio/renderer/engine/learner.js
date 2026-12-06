// A small naive-Bayes model trained on the checker's own verdicts. Every passage (and every rewrite candidate)
// the checker scores teaches it which words and word pairs the checker reads as AI-written. It is stored on this
// computer, grows with use, and is used to pick the best rewrite candidates before spending any checker quota.
import { words } from './engine.js';
const MIN_PASSAGES = 40, MAX_TOKENS = 30000;
let tok = new Map(), n = 0, aiTot = 0, huTot = 0;
const grams = t => { const w = words(t), out = w.slice(); for (let i = 0; i + 1 < w.length; i++) out.push(w[i] + ' ' + w[i + 1]); return out; };

export function learn(items) {                      // items: [{ text, p }] with p = checker's AI probability 0..1
  for (const { text, p } of items) {
    if (typeof p !== 'number' || !text) continue;
    for (const g of new Set(grams(text))) { const v = tok.get(g) || [0, 0]; v[0] += p; v[1] += 1 - p; tok.set(g, v); aiTot += p; huTot += 1 - p; }
    n++;
  }
  if (tok.size > MAX_TOKENS) {                       // forget the rarest tokens
    const keep = [...tok].sort((a, b) => (b[1][0] + b[1][1]) - (a[1][0] + a[1][1])).slice(0, MAX_TOKENS * 0.8);
    tok = new Map(keep);
  }
  return n;
}
export const ready = () => n >= MIN_PASSAGES;
export const count = () => n;
/** 0..1: how AI-like the checker has tended to find this wording (null until enough has been learned). */
export function score(text) {
  if (!ready()) return null;
  const V = tok.size + 1, gs = grams(text); let sum = 0, seen = 0;
  for (const g of gs) {
    const v = tok.get(g); if (!v) continue;
    sum += Math.log((v[0] + 0.5) / (aiTot + 0.5 * V)) - Math.log((v[1] + 0.5) / (huTot + 0.5 * V)); seen++;
  }
  if (!seen) return 0.5;
  const trust = Math.min(1, seen / Math.max(gs.length * 0.5, 1));        // few known tokens -> stay near 0.5
  return 0.5 + (1 / (1 + Math.exp(-(sum / seen) * 1.2)) - 0.5) * trust;
}
export const exportState = () => ({ n, aiTot, huTot, tok: [...tok].map(([k, v]) => [k, +v[0].toFixed(3), +v[1].toFixed(3)]) });
export function importState(s) { if (!s || !s.tok) return 0; tok = new Map(s.tok.map(([k, a, b]) => [k, [a, b]])); n = s.n || 0; aiTot = s.aiTot || 0; huTot = s.huTot || 0; return n; }
export function reset() { tok = new Map(); n = aiTot = huTot = 0; }
