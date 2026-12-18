import assert from 'node:assert/strict';
import * as A from '../renderer/engine/advanced.js';
import * as E from '../renderer/engine/engine.js';
import fs from 'node:fs';
const dir = new URL('../renderer/engine/', import.meta.url);
E.init(JSON.parse(fs.readFileSync(new URL('data.json', dir))), JSON.parse(fs.readFileSync(new URL('profile.json', dir))));
const r0 = () => 0.1, r1 = () => 0.9;
const eq = (a, b) => { assert.equal(a, b); console.log('ok:', b); };
eq(A.participialSplit('The Taxpayer 360 platform was demonstrated, showing how internal and external data are brought together to give a single view.', r0),
   'The Taxpayer 360 platform was demonstrated. This shows how internal and external data are brought together to give a single view.');
eq(A.participialSplit('Teams now meet every week to review the data, enabling managers to act on problems quickly.', r1),
   'Teams now meet every week to review the data. That lets managers act on problems quickly.');
eq(A.participialSplit('Short one, showing x.', r0), 'Short one, showing x.');                       // too short: untouched
eq(A.moveClause('The unit will keep its manual tracking because the new system is not ready yet.', r0),
   'Because the new system is not ready yet, the unit will keep its manual tracking.');
eq(A.moveClause('If the data are incomplete, the analysts will flag every gap in the monthly report.', r0),
   'The analysts will flag every gap in the monthly report if the data are incomplete.');
eq(A.gerunds('Progress depends on the implementation of the plan and the use of data, but the creation of reports is separate.', r0, 1),
   'Progress depends on implementing the plan and the use of data, but the creation of reports is separate.');
eq(A.serialComma('We track cost, risk, and delivery.', r0), 'We track cost, risk and delivery.');
eq(A.fixArticles('It is a optimal result and an best guess, in a hour, a unit, an honest try, a user.'), 'It is an optimal result and a best guess, in an hour, a unit, an honest try, a user.');
// whole-pipeline: protected text survives, no empty output, article agreement holds
const o = { localTarget: 0.1, candidates: 12, maxRounds: 3, minSim: 0.5, seed: 3 };
const sample = 'The Taxpayer 360 platform was demonstrated, showing how internal and external data are brought together to give a single view of a taxpayer (see https://example.org/a). The current state of the unit is such that the implementation of the new tracking system is able to proceed only in accordance with the approved plan, because the budget has not yet been released.';
const res = E.humanizeParagraph(sample, sample, o);
assert.ok(res.text.includes('https://example.org/a'), 'URL lost');
assert.ok(!/\ba [aeiou]/i.test(res.text.replace(/\ba (?:one|use|user|unit|union)/gi, '')), 'article agreement broken: ' + res.text);
console.log('pipeline:', res.text);
const ok = (o, x) => E.sane(o, x);
assert.ok(ok('The plan works (see Smith, 2020).', 'The plan does work (see Smith, 2020).'));
assert.ok(!ok('The plan works.', 'The the plan works.'), 'repeated word');
assert.ok(!ok('The plan works (Smith, 2020).', 'The plan works Smith, 2020.'), 'lost bracket');
assert.ok(!ok('The plan works well.', 'The plan works ,, well.'), 'doubled comma');
assert.ok(!ok('The plan works well.', 'the plan works well.'), 'lost capital');
assert.ok(!ok('The plan works well.', 'The plan works well'), 'lost full stop');
console.log('ADVANCED TESTS PASSED');
