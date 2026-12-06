// Runs the real checker against a mock Sapling-style server (no network / key needed).
const http = require('http'), assert = require('assert'), os = require('os'), fs = require('fs'), path = require('path');
const { Checker, PROVIDERS } = require('../checker.js');
let calls = 0, mode = 'ok';
const srv = http.createServer((q, r) => { let b = ''; q.on('data', d => b += d); q.on('end', () => {
  calls++; const j = JSON.parse(b);
  if (mode === '402') { r.writeHead(402); return r.end('{}'); }
  const sents = j.text.split(/(?<=[.!?])\s+/).filter(Boolean).map(s => ({ sentence: s, score: /Moreover|delve|pivotal/.test(s) ? 0.95 : 0.1 }));
  r.writeHead(200, { 'content-type': 'application/json' });
  r.end(JSON.stringify({ score: sents.reduce((a, s) => a + s.score, 0) / sents.length, sentence_scores: sents }));
}); });
srv.listen(0, async () => {
  process.env.HZ_SAPLING_URL = `http://localhost:${srv.address().port}/api/v1/aidetect`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hzc-')); const ck = new Checker(dir);
  const para = n => `Moreover, this is a pivotal sentence number ${n} that we use for testing. It is plain and short. `.repeat(3).trim();
  const paras = Array.from({ length: 9 }, (_, i) => ({ id: 'p' + i, text: i % 2 ? `I did this myself on day ${i} and it was fine, honestly. We laughed about it afterwards, which helped a lot.` : para(i) }));
  paras.push({ id: 'h', text: 'Title' });                                   // too short: must not be sent
  const plan = ck.plan('sapling', paras); console.log('plan', plan);
  assert.ok(plan.chunks >= 1 && plan.requests === plan.chunks && plan.sendChars > 0);
  const prog = [];
  const res = await ck.run('sapling', 'k', paras, p => prog.push(p));
  console.log('overall', res.overall.toFixed(3), 'calls', calls, 'chunks', res.chunks);
  assert.equal(calls, res.chunks); assert.ok(!('h' in res.perParagraph), 'short heading must not be scored');
  assert.ok(res.perParagraph.p0 > 0.6 && res.perParagraph.p1 < 0.4, 'AI-ish paragraph should outscore the human-ish one: ' + JSON.stringify([res.perParagraph.p0, res.perParagraph.p1]));
  const before = calls; const again = await ck.run('sapling', 'k', paras);
  assert.equal(calls, before, 'second run must be served entirely from cache'); assert.equal(again.sentChars, 0);
  assert.equal(ck.plan('sapling', paras).sendChars, 0);
  const edited = paras.map((p, i) => i === 0 ? { ...p, text: p.text + ' One more sentence appended here.' } : p);
  const p3 = ck.plan('sapling', edited); assert.ok(p3.sendChars > 0 && p3.sendChars < p3.chars * 1.01, 'edit should invalidate only the touched chunk'); console.log('edit plan', p3);
  mode = '402'; const ck2 = new Checker(fs.mkdtempSync(path.join(os.tmpdir(), 'hzc-')));
  await assert.rejects(() => ck2.run('sapling', 'k', paras), /quota used up/);
  await assert.rejects(() => ck2.run('sapling', '', paras), /API key/);
  console.log('CHECKER TESTS PASSED'); srv.close();
});
