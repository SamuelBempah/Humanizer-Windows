import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as E from '../renderer/engine/engine.js';
import * as L from '../renderer/engine/learner.js';
const dir = new URL('../renderer/engine/', import.meta.url);
E.init(JSON.parse(fs.readFileSync(new URL('data.json', dir))), JSON.parse(fs.readFileSync(new URL('profile.json', dir))));
const ai = ['It is crucial to note that robust frameworks foster holistic growth.', 'Leaders must navigate the complex landscape with robust strategies.', 'This pivotal approach fosters seamless collaboration across teams.'];
const hu = ['I walked to the shop and it was shut again, which annoyed me.', 'We argued about the budget until lunch, then gave up.', 'My brother said they reopen on Monday, probably.'];
assert.equal(L.score(ai[0]), null, 'must stay inactive until trained');
const items = []; for (let i = 0; i < 20; i++) { ai.forEach(t => items.push({ text: t, p: 0.9 })); hu.forEach(t => items.push({ text: t, p: 0.1 })); }
L.learn(items); assert.ok(L.ready());
const a = L.score('Robust frameworks foster a holistic landscape.'), h = L.score('We argued about the shop and then gave up.');
console.log('ai-like', a.toFixed(2), 'human-like', h.toFixed(2)); assert.ok(a > 0.6 && h < 0.4);
const st = JSON.parse(JSON.stringify(L.exportState())); L.reset(); assert.equal(L.score('x y z'), null); L.importState(st); assert.ok(Math.abs(L.score('Robust frameworks foster a holistic landscape.') - a) < 0.01);
console.log('LEARNER TESTS PASSED');
