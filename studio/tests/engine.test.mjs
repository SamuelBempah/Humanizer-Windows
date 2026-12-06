import fs from 'node:fs';
import assert from 'node:assert/strict';
import * as E from '../renderer/engine/engine.js';
const dir = new URL('../renderer/engine/', import.meta.url);
E.init(JSON.parse(fs.readFileSync(new URL('data.json', dir))), JSON.parse(fs.readFileSync(new URL('profile.json', dir))));
const fx = JSON.parse(fs.readFileSync(new URL('./fixtures.json', import.meta.url)));
let bad = 0;
for (const [i, f] of fx.entries()) {
  const s = E.score(f.text); const d = Math.abs(s - f.score);
  console.log(`parity #${i}: python ${f.score.toFixed(3)}  js ${s.toFixed(3)}  ${d < 0.01 ? 'OK' : 'MISMATCH'}`);
  if (d >= 0.01) bad++;
}
assert.equal(bad, 0, 'JS engine scores diverge from Python');
const o = { localTarget: 0.25, candidates: 10, maxRounds: 4, minSim: 0.55, seed: 0 };
for (const i of [0, 1, 3]) {
  const r = E.humanizeParagraph(fx[i].text, fx[i].text, o);
  const keep = [...fx[i].text.matchAll(/\(Smith[^)]*\)|https?:\/\/\S+|\[3\]|"learning outcomes[^"]*"/g)].map(m => m[0]);
  for (const k of keep) assert.ok(r.text.includes(k.replace(/[.,;]$/, '')), `protected text lost: ${k}`);
  assert.ok(r.after <= r.before, 'score must not get worse');
  console.log(`rewrite #${i}: ${r.before} -> ${r.after}\n  ${r.text.slice(0, 230)}...`);
}
const ex = E.explain(fx[0].text); assert.ok(ex.phrases.includes('delve') && ex.reasons.length >= 3);
console.log('explain:', ex.reasons.map(r => r.label).join(' | '));
console.log('ALL ENGINE TESTS PASSED');
