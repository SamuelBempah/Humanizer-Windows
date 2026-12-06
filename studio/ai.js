// Optional AI rewriting through OpenRouter. Runs in the main process so the key never reaches the page.
const BASE = () => process.env.HZ_OPENROUTER_URL || 'https://openrouter.ai/api/v1';
const SYSTEM = `You are a careful human editor rewriting someone's draft in their own voice. Rewrite the passage so it reads like natural human writing.
- Vary sentence length and structure; use plain, specific words; allow the occasional short sentence.
- Avoid stock AI phrasing (moreover, furthermore, delve, pivotal, crucial, in conclusion, it is important to note), em-dashes, and tidy lists of three.
- Keep the meaning and EVERY fact, number, name, date, citation, quotation and URL exactly as written.
- Be uneven the way people are: one longer sentence after two short ones, an occasional plain contraction where the register allows, concrete wording over abstract, no neat symmetry, no summarising closer.
- Keep about the same length and the same register (formal stays formal). Do not add new claims.
Return only the rewritten passage, with no preface, notes or quotation marks.`;
const STYLES = ['Lean toward shorter, direct sentences.', 'Mix one long sentence with short ones.', 'Reorder clauses where it reads naturally.', 'Write as a practical person explaining it to a colleague.'];

async function listModels() {
  const r = await fetch(BASE() + '/models', { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('Could not load the OpenRouter model list.');
  const j = await r.json();
  return (j.data || []).map(m => ({ id: m.id, name: m.name || m.id, created: m.created || 0, free: m.pricing && +m.pricing.prompt === 0 && +m.pricing.completion === 0 })).sort((a, b) => b.created - a.created);
}
async function one(key, model, text, k, sample) {
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch(BASE() + '/chat/completions', { method: 'POST', signal: AbortSignal.timeout(90000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'X-Title': 'Humanizer' },
        body: JSON.stringify({ model, temperature: 1, messages: [{ role: 'system', content: SYSTEM + '\n' + STYLES[k % STYLES.length] + (sample ? '\n\nMatch the voice, rhythm and word choice of this sample of the author\'s own writing (do not copy its content):\n"""\n' + sample + '\n"""' : '') }, { role: 'user', content: text }] }) });
    } catch { if (attempt < 1) continue; throw new Error("Couldn't reach OpenRouter. Check your connection."); }
    if (r.ok) { const j = await r.json(); const t = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      if (!t) throw new Error('The model returned nothing. Try another model.'); return t.trim().replace(/^["“]|["”]$/g, ''); }
    if (r.status === 401 || r.status === 403) throw new Error('OpenRouter rejected the API key.');
    if (r.status === 402) throw new Error('OpenRouter credits are used up. Add credit, or pick a free model.');
    if (r.status === 404) throw new Error('That model is not available. Pick another in Settings.');
    if (r.status === 429 && attempt < 2) { await new Promise(x => setTimeout(x, 2500 * (attempt + 1))); continue; }
    if (r.status >= 500 && attempt < 1) continue;
    throw new Error(`OpenRouter error ${r.status}.`);
  }
}
const rewrite = (key, model, text, n = 1, sample = '') => Promise.all(Array.from({ length: n }, (_, k) => one(key, model, text, k, sample)));
// The configured id may be spelled differently on OpenRouter (dot vs dash) or retired; resolve it against the live list.
const DEFAULT_MODEL = 'anthropic/claude-haiku-5.5';
let cache = null;
async function resolveModel(id) {
  id = id || DEFAULT_MODEL;
  try {
    if (!cache || Date.now() - cache.at > 3600e3) cache = { at: Date.now(), list: await listModels() };
    const ids = cache.list.map(m => m.id), norm = s => s.toLowerCase().replace(/[.\-_]/g, '');
    if (ids.includes(id)) return id;
    const same = ids.find(x => norm(x) === norm(id)); if (same) return same;
    const fam = id.split('/')[0] + '/', kind = (id.match(/haiku|sonnet|opus|flash|mini|nano/i) || [''])[0].toLowerCase();
    const near = cache.list.filter(m => m.id.startsWith(fam) && kind && m.id.toLowerCase().includes(kind)); // list is newest-first
    if (near.length) return near[0].id;
  } catch { /* offline or list unavailable: use the id as given */ }
  return id;
}
module.exports = { listModels, rewrite, resolveModel, DEFAULT_MODEL };
