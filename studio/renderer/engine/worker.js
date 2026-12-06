import * as E from './engine.js';
const ready = Promise.all([fetch('./data.json').then(r => r.json()), fetch('./profile.json').then(r => r.json())]).then(([d, p]) => E.init(d, p));
onmessage = async ({ data: { id, op, payload } }) => {
  await ready; let result;
  if (op === 'scoreAll') result = payload.texts.map(t => ({ score: E.score(t), ...E.explain(t) }));
  else if (op === 'humanize') { const r = E.humanizeParagraph(payload.orig, payload.cur, payload.opts); result = { ...r, ...E.explain(r.text) }; }
  else if (op === 'candidates') result = E.candidatesFor(payload.orig, payload.cur, payload.opts);
  else if (op === 'vet') result = payload.texts.map(t => E.vet(payload.orig, t));
  else if (op === 'explain') result = { score: E.score(payload.text), ...E.explain(payload.text) };
  postMessage({ id, result });
};
