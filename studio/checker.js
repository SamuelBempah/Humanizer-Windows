// Sends a document to an external AI-writing checker IN PARTS and returns per-paragraph scores + an overall score.
// Runs in the main process so the API key never reaches the renderer. Results are cached by content hash, so
// text that hasn't changed is never sent (or billed) twice.
const crypto = require('crypto'), fs = require('fs'), path = require('path');

const splitSentences = t => t.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
const PROVIDERS = {
  openrouter: {
    name: 'AI judge (OpenRouter)', host: 'openrouter.ai', chunk: 3000, min: 0,
    url: () => (process.env.HZ_OPENROUTER_URL || 'https://openrouter.ai/api/v1') + '/chat/completions',
    quota: 'Uses OpenRouter credit. This is an AI model’s opinion of the text, rougher than a dedicated detector.',
    keyUrl: 'https://openrouter.ai/keys',
    request: (key, text, o = {}) => ({ headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'X-Title': 'Humanizer' },
      body: { model: o.model, temperature: 0, messages: [
        { role: 'system', content: 'You judge whether text was written by an AI. For each numbered sentence give an integer 0-100: how likely it is AI-generated (stock phrasing, uniform rhythm, vague generalities, tidy triplets, no concrete detail = high; specific, idiosyncratic, varied, personal = low). Reply with ONLY a JSON array of integers, one per sentence, in order.' },
        { role: 'user', content: splitSentences(text).map((s, i) => `${i + 1}. ${s}`).join('\n') }] } }),
    parse: (j, text) => {
      const ss = splitSentences(text), raw = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
      const m = raw.match(/\[[\s\S]*?\]/); let arr; try { arr = JSON.parse(m && m[0]); } catch { arr = null; }
      if (!Array.isArray(arr) || arr.length !== ss.length || arr.some(x => typeof x !== 'number')) return { score: undefined, sentences: [] };
      const sc = arr.map(x => Math.min(Math.max(x, 0), 100) / 100), tot = ss.reduce((a, s) => a + s.length, 0) || 1;
      return { score: ss.reduce((a, s, i) => a + sc[i] * s.length, 0) / tot, sentences: ss.map((s, i) => ({ text: s, score: sc[i] })) };
    },
  },
  sapling: {
    name: 'Sapling', host: 'sapling.ai', chunk: 4000, min: 0,
    url: () => process.env.HZ_SAPLING_URL || 'https://api.sapling.ai/api/v1/aidetect',
    quota: 'Free trial: about 50,000 characters per day and 250,000 per month (check your plan).',
    keyUrl: 'https://sapling.ai/user_settings',
    request: (key, text) => ({ headers: { 'Content-Type': 'application/json' }, body: { key, text, sent_scores: true } }),
    parse: j => ({ score: j.score, sentences: (j.sentence_scores || []).map(s => ({ text: s.sentence, score: s.score })) }),
  },
  gptzero: {
    name: 'GPTZero', host: 'gptzero.me', chunk: 6000, min: 250,
    url: () => process.env.HZ_GPTZERO_URL || 'https://api.gptzero.me/v2/predict/text',
    quota: 'API access is a paid plan (the free plan covers the website only).',
    keyUrl: 'https://gptzero.me/developers',
    request: (key, text) => ({ headers: { 'Content-Type': 'application/json', 'x-api-key': key }, body: { document: text, multilingual: false } }),
    parse: j => { const d = (j.documents || [])[0] || {};
      return { score: d.average_generated_prob ?? d.completely_generated_prob, sentences: (d.sentences || []).map(s => ({ text: s.sentence, score: s.generated_prob })) }; },
  },
};

/** Greedy chunks of whole paragraphs, never splitting one; a too-short tail is merged into the previous chunk. */
function planChunks(provider, paras) {
  const P = PROVIDERS[provider], chunks = []; let cur = null;
  for (const p of paras) {
    if (!p.text || p.text.length < 40) continue;                       // headings / fragments aren't worth quota
    if (!cur || cur.len + p.text.length + 2 > P.chunk) { cur = { items: [], len: 0 }; chunks.push(cur); }
    cur.items.push(p); cur.len += p.text.length + 2;
  }
  if (chunks.length > 1 && chunks[chunks.length - 1].len < P.min) {
    const t = chunks.pop(); chunks[chunks.length - 1].items.push(...t.items); chunks[chunks.length - 1].len += t.len;
  }
  return chunks.map(c => {
    let text = '', offs = [];
    c.items.forEach((p, i) => { if (i) text += '\n\n'; offs.push({ id: p.id, start: text.length, end: text.length + p.text.length }); text += p.text; });
    return { text, offs, hash: null };
  });
}

/** Map the checker's per-sentence scores back onto our paragraphs by character position. */
function mapToParagraphs(chunk, parsed) {
  const out = {}; let cursor = 0; const placed = [];
  for (const s of parsed.sentences) {
    const needle = (s.text || '').trim(); if (!needle || typeof s.score !== 'number') continue;
    const at = chunk.text.indexOf(needle, cursor);
    if (at < 0) continue;
    placed.push({ start: at, end: at + needle.length, score: s.score }); cursor = at + needle.length;
  }
  for (const o of chunk.offs) {
    let w = 0, acc = 0;
    for (const s of placed) { const ov = Math.min(s.end, o.end) - Math.max(s.start, o.start); if (ov > 0) { w += ov; acc += ov * s.score; } }
    out[o.id] = w ? acc / w : parsed.score;                              // fall back to the chunk score
  }
  return out;
}

class Checker {
  constructor(dir) { this.file = path.join(dir, 'check-cache.json'); try { this.cache = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.cache = {}; } }
  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.cache)); } catch {} }
  hash(provider, text, model = '') { return crypto.createHash('sha256').update(provider + '\0' + model + '\0' + text).digest('hex'); }
  plan(provider, paras, model = '') {
    const chunks = planChunks(provider, paras);
    let chars = 0, cached = 0;
    for (const c of chunks) { c.hash = this.hash(provider, c.text, model); chars += c.text.length; if (this.cache[c.hash]) cached += c.text.length; }
    return { provider, requests: chunks.filter(c => !this.cache[c.hash]).length, chunks: chunks.length, chars, cachedChars: cached, sendChars: chars - cached };
  }
  async run(provider, key, paras, onProgress = () => {}, signal, model = '') {
    const P = PROVIDERS[provider]; if (!P) throw new Error('Unknown checker.');
    if (!key) throw new Error(`Add your ${P.name} API key in Settings first.`);
    if (provider === 'openrouter' && !model) throw new Error('Pick a model in Settings first.');
    const chunks = planChunks(provider, paras); const perPara = {}; let wsum = 0, tot = 0, sent = 0;
    for (const [i, c] of chunks.entries()) {
      if (signal && signal.aborted) throw new Error('Cancelled.');
      c.hash = this.hash(provider, c.text, model);
      let res = this.cache[c.hash];
      if (!res) {
        res = await this.call(P, key, c, { model }); this.cache[c.hash] = res; this.save(); sent += c.text.length;
        await new Promise(r => setTimeout(r, 250));                      // be gentle with rate limits
      }
      Object.assign(perPara, mapToParagraphs(c, res.parsed)); tot += res.parsed.score * c.text.length; wsum += c.text.length;
      onProgress({ done: i + 1, total: chunks.length, sentChars: sent });
    }
    return { provider, overall: wsum ? tot / wsum : null, perParagraph: perPara, sentChars: sent, chunks: chunks.length, at: Date.now() };
  }
  async call(P, key, chunk, opts = {}) {
    const { headers, body } = P.request(key, chunk.text, opts);
    for (let attempt = 0; ; attempt++) {
      let r;
      try { r = await fetch(P.url(), { method: 'POST', headers, body: JSON.stringify(body) }); }
      catch (e) { if (attempt < 1) { await new Promise(r => setTimeout(r, 1500)); continue; } throw new Error(`Couldn't reach ${P.host}. Check your connection.`); }
      if (r.ok) { const j = await r.json(); const parsed = P.parse(j, chunk.text);
        if (typeof parsed.score !== 'number') throw new Error(`${P.name} returned an unexpected response.`);
        return { parsed }; }
      if (r.status === 401 || r.status === 403) throw new Error(`${P.name} rejected the API key.`);
      if (r.status === 402) throw new Error(`${P.name} quota used up for now (a free allowance resets daily). Cached chunks are kept - run again later.`);
      if (r.status === 429) { if (attempt < 2) { await new Promise(r => setTimeout(r, 3000 * (attempt + 1))); continue; } throw new Error(`${P.name} is rate-limiting requests - try again in a minute.`); }
      if (r.status >= 500 && attempt < 1) { await new Promise(r => setTimeout(r, 1500)); continue; }
      throw new Error(`${P.name} error ${r.status}.`);
    }
  }
}
module.exports = { PROVIDERS, Checker, planChunks, mapToParagraphs };
