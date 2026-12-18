import { openDocument, NEEDS_CONVERT, EXT, setBlockText } from './viewers.js';

const hz = window.hz;
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = x => Math.round(x * 100);
const stemOf = n => n.replace(/\.[^.]+$/, '');

// ------------------------------------------------------------------------------------ engine worker
const worker = new Worker(new URL('./engine/worker.js', import.meta.url), { type: 'module' });
const pending = new Map(); let seq = 0;
worker.onmessage = e => { pending.get(e.data.id)(e.data.result); pending.delete(e.data.id); };
const engine = (op, payload) => new Promise(res => { const id = ++seq; pending.set(id, res); worker.postMessage({ id, op, payload }); });

// ------------------------------------------------------------------------------------------ prefs
const prefs = Object.assign({ theme: 'system', palette: 'auto', target: 25, sort: 'rank' }, JSON.parse(localStorage.getItem('hz.prefs') || '{}'));
const savePrefs = () => localStorage.setItem('hz.prefs', JSON.stringify(prefs));
function autoPalette() { const h = new Date().getHours(); return h >= 5 && h < 12 ? 'mint' : h < 17 ? 'ocean' : h < 22 ? 'ember' : 'rose'; }
function applyTheme() {
  const dark = prefs.theme === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : prefs.theme === 'dark';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.palette = prefs.palette === 'auto' ? autoPalette() : prefs.palette;
  const cs = getComputedStyle(document.documentElement);
  hz.theme({ bg: cs.getPropertyValue('--bg').trim(), fg: cs.getPropertyValue('--on').trim() });
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => prefs.theme === 'system' && applyTheme());
applyTheme();

// ------------------------------------------------------------------------------------------ state
const S = { doc: null, name: '', path: '', blocks: [], sel: null, target: prefs.target / 100, colorBy: 'local', checks: [], zoom: 1, busy: false, whole: 0 };
const HLCSS = `.hz-high{background:color-mix(in srgb,var(--accent) var(--hp),transparent)!important;box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) var(--hp),transparent);border-radius:3px;cursor:pointer}.hz-mid{background:color-mix(in srgb,var(--mc) var(--mp),transparent)!important;box-shadow:0 0 0 3px color-mix(in srgb,var(--mc) var(--mp),transparent);border-radius:3px;cursor:pointer}.hz-done{box-shadow:-5px 0 0 0 var(--ok);cursor:pointer}.hz-sel{outline:2px solid var(--accent);outline-offset:4px;border-radius:3px}mark.hzph{background:none;color:inherit;border-bottom:2px dotted var(--accent)}`;

const scoreOf = b => (S.colorBy === 'checker' && b.check ? b.check.score : b.score);
const isFlag = b => b.eligible && !b.stuck && scoreOf(b) > S.target;
const bandOf = b => { if (b.stuck) return 'ok'; const s = scoreOf(b); return s >= 0.5 ? 'high' : s > S.target ? 'mid' : 'ok'; };
const changed = b => b.cur !== b.orig;

// ------------------------------------------------------------------------------------ small UI helpers
function toast(title, body = '', kind = '', ms = 6000) {
  const t = document.createElement('div'); t.className = 'toast ' + kind; t.innerHTML = `<b>${esc(title)}</b>${esc(body)}`;
  $('#toasts').append(t); if (ms) setTimeout(() => t.remove(), ms); return t;
}
const setStatus = s => ($('#status').textContent = s);
const setProg = p => { const el = $('#prog'); el.classList.toggle('hidden', p == null); if (p != null) el.firstElementChild.style.width = Math.round(p * 100) + '%'; };
function modal(html, { wide } = {}) {
  const m = $('#modal'); m.innerHTML = html; m.style.width = wide ? 'min(720px,calc(100vw - 40px))' : ''; m.classList.remove('hidden'); $('#scrim').classList.remove('hidden');
  return m;
}
const closeModal = () => { $('#modal').classList.add('hidden'); $('#scrim').classList.add('hidden'); $('#modal').innerHTML = ''; };
$('#scrim').addEventListener('click', () => { if (!S.busy) closeModal(); });

// --------------------------------------------------------------------------------- phrase marking
const unmark = el => { el.querySelectorAll('mark.hzph').forEach(m => m.replaceWith(document.createTextNode(m.textContent))); el.normalize(); };
function mark(el, phrases) {
  if (!phrases.length) return;
  const rx = new RegExp('(' + [...phrases].sort((a, b) => b.length - a.length).map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes = []; while (w.nextNode()) nodes.push(w.currentNode);
  for (const n of nodes) {
    const t = n.nodeValue; rx.lastIndex = 0; if (!rx.test(t)) continue; rx.lastIndex = 0;
    const frag = document.createDocumentFragment(); let last = 0, m;
    while ((m = rx.exec(t))) { if (m.index > last) frag.append(t.slice(last, m.index)); const mk = document.createElement('mark'); mk.className = 'hzph'; mk.textContent = m[0]; frag.append(mk); last = m.index + m[0].length; }
    frag.append(t.slice(last)); n.replaceWith(frag);
  }
}

// --------------------------------------------------------------------------------------- word diff
function wordDiff(a, b) {
  const x = a.split(/\s+/), y = b.split(/\s+/), n = x.length, m = y.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let i = 0, j = 0, o1 = '', o2 = '';
  while (i < n && j < m) {
    if (x[i] === y[j]) { o1 += esc(x[i]) + ' '; o2 += esc(y[j]) + ' '; i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) o1 += `<del>${esc(x[i++])}</del> `; else o2 += `<ins>${esc(y[j++])}</ins> `;
  }
  while (i < n) o1 += `<del>${esc(x[i++])}</del> `; while (j < m) o2 += `<ins>${esc(y[j++])}</ins> `;
  return { before: o1, after: o2 };
}

// ------------------------------------------------------------------------------------- rendering
function paintBlock(b) {
  const el = b.el, cl = el.classList;
  cl.remove('hz-high', 'hz-mid', 'hz-done', 'hz-sel');
  const band = bandOf(b);
  if (changed(b) && band === 'ok') cl.add('hz-done'); else if (band !== 'ok') cl.add('hz-' + band);
  if (S.sel === b.idx) cl.add('hz-sel');
}
function rankInfo() {
  const el = S.blocks.filter(b => b.eligible).sort((a, b) => scoreOf(b) - scoreOf(a));
  el.forEach((b, i) => (b.rank = i + 1)); return el;
}
function visible() {
  const ranked = rankInfo();
  const list = ranked.filter(b => $('#showAll').checked || isFlag(b) || b.touched || b.stuck);
  return prefs.sort === 'doc' ? list.sort((a, b) => a.idx - b.idx) : list;
}
function cardHTML(b) {
    const s = scoreOf(b), band = bandOf(b), d = b.showDiff ? wordDiff(b.orig, b.cur) : null;
    return `<div class="card ${S.sel === b.idx ? 'sel' : ''} ${changed(b) ? 'done' : ''} ${b.working ? 'working' : ''} ${b.stuck ? 'stuck' : ''}" data-i="${b.idx}">
      <div class="c-top"><span class="rank">${String(b.rank).padStart(2, '0')}</span>
        <div class="bar"><i class="${band === 'ok' ? 'ok' : band === 'mid' ? 'mid' : ''}" style="width:${pct(s)}%"></i></div>
        <span class="pill" title="Humanizer's own score">${pct(b.score)}</span>
        ${b.check ? `<span class="pill chk" title="${esc(b.check.provider)} verdict">${esc(b.check.provider)} ${pct(b.check.score)}</span>` : ''}</div>
      <div class="snip">${esc(b.cur)}</div>
      ${b.reasons.length ? `<div class="tags">${b.reasons.slice(0, 3).map(r => `<span class="tag" title="${esc(r.detail)}">${esc(r.label)}</span>`).join('')}</div>` : ''}
      ${b.stuck ? `<div class="note">${esc(b.stuckMsg || 'Plain formal writing, nothing safe to change automatically.')}</div>` : ''}
      <div class="c-actions">
        <button class="btn sm primary" data-act="h" ${S.busy ? 'disabled' : ''}>${b.working ? '<i class="bspin"></i>Humanizing' : 'Humanize'}</button>
        <button class="btn sm" data-act="u" ${b.hist.length ? '' : 'disabled'}>Undo</button>
        ${changed(b) ? `<button class="btn sm ghost" data-act="d">${b.showDiff ? 'Hide changes' : 'See changes'}</button>` : ''}
        ${changed(b) && !S.doc.editable ? `<button class="btn sm ghost" data-act="c">Copy</button>` : ''}
      </div>
      ${d ? `<div class="diff"><span class="lbl">Before</span>${d.before}<span class="lbl" style="margin-top:8px">After</span>${d.after}</div>` : ''}
    </div>`;
}
function patchCard(b) {
  const old = $(`.card[data-i="${b.idx}"]`); if (!old) return null;
  const t = document.createElement('template'); t.innerHTML = cardHTML(b).trim(); const n = t.content.firstElementChild;
  if (S.sel === b.idx) n.classList.add('sel'); old.replaceWith(n); return n;
}
function renderList() {
  const box = $('#list'), keep = box.scrollTop, items = visible();
  if (!S.blocks.length) { box.innerHTML = ''; return; }
  if (!items.length) {
    box.innerHTML = `<div class="empty"><b>Nothing flagged</b>Every passage sits below ${pct(S.target)}. Lower the “Flag above” slider to be stricter, or tick “show all”.</div>`; return;
  }
  box.innerHTML = items.map(cardHTML).join('');
  box.scrollTop = keep;
}
async function renderSummary() {
  const bs = S.blocks.filter(b => b.eligible), flagged = bs.filter(isFlag);
  const joined = S.blocks.map(b => b.cur).join('\n\n'), [w] = bs.length ? await engine('scoreAll', { texts: [joined] }) : [{ score: 0 }];
  S.whole = w.score; const n = pct(S.whole);
  $('#ringNum').textContent = n; const fg = $('#ringFg');
  fg.style.strokeDasharray = `${n} 100`; fg.style.stroke = S.whole >= 0.5 ? 'var(--accent)' : S.whole > S.target ? 'var(--accent2)' : 'var(--ok)';
  $('#sumTitle').textContent = !bs.length ? 'No prose found' : flagged.length ? `${flagged.length} passage${flagged.length > 1 ? 's' : ''} read as AI-written` : bs.some(b => b.stuck) ? 'Nothing more I can safely change' : 'Reads as human-written';
  const done = S.blocks.filter(changed).length;
  $('#sumSub').textContent = `${bs.length} scanned · whole document ${n}/100${done ? ` · ${done} rewritten` : ''}`;
  $('#btnAll').disabled = !flagged.length || S.busy; $('#btnAll').textContent = flagged.length ? `Humanize all ${flagged.length} flagged` : 'Nothing to humanize';
}
async function refreshAll(select) {
  S.blocks.forEach(paintBlock); renderList(); await renderSummary();
  if (select) { const c = $(`.card[data-i="${S.sel}"]`); c && glide(c); }
}

// ------------------------------------------------------------------------------------ interaction
// one eased scroll per container; a new request cancels the old one, so nothing queues up or fights
const sleep = ms => new Promise(r => setTimeout(r, ms)), frame = () => new Promise(r => requestAnimationFrame(r));
const scrollParent = el => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p; } return document.scrollingElement; };
const glides = new WeakMap();
function glide(el, center = false) {
  const box = scrollParent(el); if (!box || !el.isConnected) return;
  const r = el.getBoundingClientRect(), br = box.getBoundingClientRect();
  const top = r.top - br.top, bottom = r.bottom - br.top;
  if (!center && top >= 8 && bottom <= box.clientHeight - 8) return;
  const to = Math.max(0, box.scrollTop + top - (box.clientHeight - r.height) / 2), from = box.scrollTop, dist = to - from;
  if (Math.abs(dist) < 2) return;
  const id = Symbol(); glides.set(box, id); const t0 = performance.now(), dur = Math.min(420, 180 + Math.abs(dist) * 0.25);
  const step = now => { if (glides.get(box) !== id) return; const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3); box.scrollTop = from + dist * e; if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

function select(idx, { fromDoc } = {}) {
  const prev = S.sel; S.sel = idx; if (prev != null && S.blocks[prev]) paintBlock(S.blocks[prev]); paintBlock(S.blocks[idx]);
  document.querySelectorAll('.card.sel').forEach(c => c.classList.remove('sel'));
  let card = $(`.card[data-i="${idx}"]`);
  if (!card) { renderList(); card = $(`.card[data-i="${idx}"]`); }
  if (card) { card.classList.add('sel'); glide(card); }
  if (!fromDoc) glide(S.blocks[idx].el, true);
}
async function reexplain(b) {
  const r = await engine('explain', { text: b.cur }); b.score = r.score; b.reasons = r.reasons; b.phrases = r.phrases;
}
async function setText(b, text) {
  if (S.doc.editable) { unmark(b.el); setBlockText(b.el, text); }
  b.cur = text; await reexplain(b); b.check = null;
  if (S.doc.editable && S.doc.kind !== 'pdf') mark(b.el, b.phrases);
}
// The learner (trained on checker verdicts) lives in the engine worker; its state is kept in localStorage.
const learnKey = 'hz.learn';
try { const st = localStorage.getItem(learnKey); if (st) engine('learnLoad', JSON.parse(st)).then(n => { S.learned = n; }); } catch {}
async function trainOn(items) {
  items = items.filter(x => x.text && typeof x.p === 'number'); if (!items.length) return;
  try { const r = await engine('learn', { items, save: true }); S.learned = r.n; localStorage.setItem(learnKey, JSON.stringify(r.state)); } catch (e) { console.warn('learn failed', e); }
}
let CFG = null; const getCfg = async () => CFG || (CFG = await hz.settings.get());
const aiReady = c => c.rewriter === 'ai' && c.aiConsent && c.hasOrKey && c.orModel;
async function aiRewrite(b, n) {
  const r = await hz.ai.rewrite({ text: b.cur, n }); if (!r.ok) throw new Error(r.error);
  const ok = await engine('vet', { orig: b.orig, texts: r.texts }); return r.texts.filter((t, i) => ok[i]);
}
const ngReady = c => c.rewriter === 'notegpt' && c.ngConsent;
async function ngRewrite(b) {
  const job = b.ngJob || hz.ng.rewrite({ text: b.cur }); b.ngJob = null; const r = await job;
  if (!r.ok) throw new Error(r.error);
  const ok = await engine('vet', { orig: b.orig, texts: [r.text] }); return ok[0] ? r.text : null;
}
async function humanize(b) {
  if (ngReady(await getCfg())) {
    let t = await ngRewrite(b); if (!t) t = await ngRewrite(b);                     // one retry if it changed a fact or broke a quote
    if (t) { b.stuck = false; b.hist.push({ text: b.cur, score: b.score }); b.touched = true; await setText(b, t); return true; }
    // otherwise fall through to the built-in rules for this passage
  }
  if (aiReady(await getCfg())) {
    let c = await aiRewrite(b, 1); if (!c.length) c = await aiRewrite(b, 2);
    if (!c.length) { b.stuck = true; b.stuckMsg = 'The AI rewrite changed facts or numbers, so your original was kept.'; return false; }
    b.stuck = false; b.hist.push({ text: b.cur, score: b.score }); b.touched = true; await setText(b, c[0]); return true;
  }
  const o = { localTarget: Math.max(0.02, Math.min(S.target, b.score - 0.08)), candidates: 10, maxRounds: 4, minSim: 0.55, seed: ++b.clicks };
  const r = await engine('humanize', { orig: b.orig, cur: b.cur, opts: o });
  if (r.text === b.cur) { if (b.score > S.target) { b.stuck = true; b.stuckMsg = ''; } return false; }
  b.stuck = false;
  b.hist.push({ text: b.cur, score: b.score }); b.touched = true; await setText(b, r.text); return true;
}
async function humanizeOne(b) {
  if (S.busy) return; S.busy = true; b.stuck = false; b.working = true; setStatus('Humanizing…'); renderList();
  try { const ok = await humanize(b); if (!ok) toast('Nothing safe to change here', 'This passage reads as plain formal writing with no stock phrases or habits to fix, so I left it alone. Edit it by hand if you want it different.'); }
  catch (e) { toast('Couldn’t rewrite', e.message || String(e), 'err', 8000); }
  finally { b.working = false; S.busy = false; setStatus('Ready'); await refreshAll(); }
}
async function undoOne(b) {
  const h = b.hist.pop(); if (!h) return;
  await setText(b, h.text); b.showDiff = changed(b) && b.showDiff; await refreshAll();
}
async function humanizeAll() {
  if (S.busy) return; const todo = visible().filter(isFlag); if (!todo.length) return;
  S.busy = true; $('#btnAll').disabled = true; $('#btnAll').innerHTML = '<i class="bspin"></i>Humanizing…';
  try {
    const cfgNow = await getCfg(), ai = aiReady(cfgNow) || ngReady(cfgNow), ng = ngReady(cfgNow); let prev = null;
    if (ng) { setStatus('Checking your NoteGPT sign-in…'); const st = await hz.ng.status(); if (!st.signedIn) { toast('Sign in to NoteGPT first', 'Open Settings → Connect NoteGPT and sign in once.', 'err', 8000); return; } }
    for (const [i, b] of todo.entries()) {
      const t0 = performance.now(), old = S.sel; S.sel = b.idx; b.working = true;
      if (old != null && S.blocks[old] && S.blocks[old] !== b) paintBlock(S.blocks[old]);
      paintBlock(b); patchCard(b); const card = $(`.card[data-i="${b.idx}"]`); if (card) glide(card, true); glide(b.el, true);
      if (ng) for (let j = i; j < Math.min(i + 3, todo.length); j++) if (!todo[j].ngJob) todo[j].ngJob = hz.ng.rewrite({ text: todo[j].cur });   // keep the two NoteGPT pages busy
      setStatus(`Humanizing ${i + 1} of ${todo.length}…`); setProg(i / todo.length);
      await frame();                                                        // let the highlight + card paint before the work starts
      for (let t = 0; t < (ai ? 1 : 3); t++) { const ok = await humanize(b); if (!ok || (!ai && b.score <= S.target)) break; }
      b.working = false; paintBlock(b); patchCard(b);
      const rest = 150 - (performance.now() - t0); if (rest > 0) await sleep(rest);   // steady pace, so it reads as a smooth sweep
      setProg((i + 1) / todo.length);
    }
  } catch (e) { toast('Stopped', e.message || String(e), 'err', 9000); }
  finally { S.blocks.forEach(x => x.working = false); S.busy = false; setProg(null); setStatus('Ready'); await refreshAll(); }
  const left = S.blocks.filter(isFlag).length, none = todo.filter(b => b.stuck).length, did = todo.filter(changed).length;
  toast('Done', `${did} passage${did === 1 ? '' : 's'} rewritten.` + (none ? ` ${none} read as plain formal writing with nothing safe to change — they’re marked, edit by hand if needed.` : '') + (left ? ` ${left} still above your target; press Humanize again for another pass.` : ''));
}
$('#list').addEventListener('click', e => {
  const card = e.target.closest('.card'); if (!card) return; const b = S.blocks[+card.dataset.i], act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'h') return humanizeOne(b);
  if (act === 'u') return undoOne(b);
  if (act === 'd') { b.showDiff = !b.showDiff; return renderList(); }
  if (act === 'c') return navigator.clipboard.writeText(b.cur).then(() => toast('Copied', 'Paste it into your document.', '', 2500));
  select(b.idx);
});
$('#btnAll').addEventListener('click', humanizeAll);
$('#segSort').addEventListener('click', e => { const v = e.target.dataset.v; if (!v) return; prefs.sort = v; savePrefs(); document.querySelectorAll('#segSort button').forEach(x => x.classList.toggle('on', x.dataset.v === v)); renderList(); });
$('#segBy').addEventListener('click', e => { const v = e.target.dataset.v; if (!v) return; S.colorBy = v; document.querySelectorAll('#segBy button').forEach(x => x.classList.toggle('on', x.dataset.v === v)); refreshAll(); });
$('#showAll').addEventListener('change', renderList);
$('#target').value = prefs.target; $('#targetVal').textContent = prefs.target;
$('#target').addEventListener('input', e => { prefs.target = +e.target.value; S.target = prefs.target / 100; $('#targetVal').textContent = prefs.target; savePrefs(); if (S.blocks.length) refreshAll(); });
const zoom = d => { S.zoom = Math.min(1.8, Math.max(0.6, +(S.zoom + d).toFixed(2))); $('#docHost').style.zoom = S.zoom; $('#zVal').textContent = pct(S.zoom) + '%'; };
$('#zIn').onclick = () => zoom(0.1); $('#zOut').onclick = () => zoom(-0.1);

// ------------------------------------------------------------------------------------- open a file
const KIND_LABEL = { docx: 'WORD', pdf: 'PDF', pptx: 'SLIDES', xlsx: 'SHEET', html: 'HTML', txt: 'TEXT' };
function show(view) { $('#home').classList.toggle('hidden', view !== 'home'); $('#studio').classList.toggle('hidden', view !== 'studio'); $('#crumb').textContent = view === 'home' ? '' : S.name; }
const setLoad = t => { const e = $('#loading span'); if (e) e.textContent = t; };
const skel = () => Array.from({ length: 5 }, () => '<div class="card skel"><i class="sk w30"></i><i class="sk"></i><i class="sk w80"></i><i class="sk w50"></i></div>').join('');
async function openFile(f) {
  let ext = f.name.split('.').pop().toLowerCase();
  try {
    if (NEEDS_CONVERT[ext]) { toast('Converting…', 'Opening the older format through LibreOffice.', '', 4000); $('#drop')?.classList.add('busy'); f = await hz.convert({ path: f.path, to: NEEDS_CONVERT[ext] }); ext = NEEDS_CONVERT[ext]; }
    if (!EXT[ext]) throw new Error(`.${ext} files can’t be opened yet.`);
  } catch (e) { toast('Can’t open that file', e.message, 'err', 9000); return; }
  Object.assign(S, { name: f.name, path: f.path, sel: null, blocks: [], checks: [], colorBy: 'local', zoom: 1 });
  $('#segBy').classList.add('hidden'); $('#docHost').style.zoom = 1; $('#zVal').textContent = '100%';
  show('studio'); $('#loading').classList.remove('hidden'); setLoad('Reading your document…'); $('#list').innerHTML = skel();
  $('#fName').textContent = f.name; $('#fKind').textContent = KIND_LABEL[EXT[ext]] || ext.toUpperCase(); $('#fMeta').textContent = '';
  $('#sumTitle').textContent = 'Opening…'; $('#sumSub').textContent = ''; $('#ringNum').textContent = '–'; $('#ringFg').style.strokeDasharray = '0 100';
  try {
    S.doc = await openDocument(f.name, f.bytes, $('#docHost')); setLoad('Finding AI-sounding passages…');
    if (S.doc.shadow) { const st = document.createElement('style'); st.textContent = HLCSS; S.doc.shadow.append(st); }
    const texts = S.doc.blocks.map(b => b.text), res = texts.length ? await engine('scoreAll', { texts }) : [];
    S.blocks = S.doc.blocks.map((b, i) => ({ ...b, idx: i, cur: b.orig, score: res[i].score, reasons: res[i].reasons, phrases: res[i].phrases, hist: [], clicks: 0, touched: false, check: null, showDiff: false, eligible: b.orig.split(/\s+/).length >= 12 }));
    S.blocks.forEach(b => {
      b.el.addEventListener('click', ev => { if (b.eligible) { ev.stopPropagation(); select(b.idx, { fromDoc: true }); } });
      if (S.doc.editable && S.doc.kind !== 'pdf' && b.eligible) mark(b.el, b.phrases);
    });
    $('#fMeta').textContent = S.doc.pages ? `${S.doc.pages} page${S.doc.pages > 1 ? 's' : ''}` : `${S.blocks.filter(b => b.eligible).length} passages`;
    await refreshAll(); setStatus(S.doc.editable ? 'Click any highlighted passage, or press Humanize beside it.' : 'PDF pages can’t be edited in place — rewrites appear in the list; Save exports them as a Word file.');
    const first = rankInfo()[0]; if (first && scoreOf(first) > S.target) select(first.idx);
    hz.recent.add({ name: f.name, path: f.path, kind: KIND_LABEL[EXT[ext]] || ext });
  } catch (e) { console.error(e); toast('Couldn’t open this document', e.message || String(e), 'err', 9000); show('home'); loadRecents(); }
  finally { $('#loading').classList.add('hidden'); }
}
const pickFile = async () => { const f = await hz.openDialog(); if (f) openFile(f); };
$('#drop').addEventListener('click', pickFile);
$('#drop').addEventListener('keydown', e => (e.key === 'Enter' || e.key === ' ') && pickFile());
$('#btnBack').addEventListener('click', () => { if (S.blocks.some(changed) && !confirm('You have unsaved rewrites. Leave without saving?')) return; show('home'); loadRecents(); });
async function loadRecents() {
  const r = await hz.recent.get(), box = $('#recents');
  box.innerHTML = r.length ? `<h3>Recent</h3>` + r.map((x, i) => `<button class="recent" data-i="${i}"><span class="k">${esc(x.kind)}</span><div><b>${esc(x.name)}</b><small>${esc(x.path.replace(/[^\\/]*$/, '').slice(-34))}</small></div></button>`).join('') : '';
  box.onclick = async e => { const c = e.target.closest('.recent'); if (!c) return; try { openFile(await hz.openPath(r[+c.dataset.i].path)); } catch (err) { toast('Can’t open', err.message, 'err'); } };
}
// drag & drop anywhere
let dragDepth = 0;
addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; $('#dropveil').classList.remove('hidden'); });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropveil').classList.add('hidden'); } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', async e => {
  e.preventDefault(); dragDepth = 0; $('#dropveil').classList.add('hidden');
  const f = e.dataTransfer.files[0]; if (!f) return;
  try { openFile(await hz.openPath(hz.pathFor(f))); } catch (err) { toast('Can’t open that', err.message, 'err'); }
});

// ----------------------------------------------------------------------------------- save / export
function editsAll() { return S.blocks.map(b => ({ orig: b.orig, text: b.cur })); }
async function save() {
  if (!S.doc) return;
  const items = S.doc.kind === 'pdf' ? editsAll() : S.blocks.filter(changed).map(b => ({ orig: b.orig, text: b.cur }));
  if (!items.length) { toast('Nothing changed yet', 'Humanize a passage first, then save.'); return; }
  try {
    const r = await S.doc.save(items), name = `${stemOf(S.name)}.humanized.${S.doc.ext}`;
    const p = await hz.save({ name, bytes: r.bytes, ext: S.doc.ext }); if (!p) return;
    toast('Saved', `${name}${r.missing.length ? ` — ${r.missing.length} passage(s) couldn’t be placed back into the file (they’re listed in the app only).` : ''}`, r.missing.length ? 'err' : '', 8000);
  } catch (e) { toast('Couldn’t save', e.message, 'err', 9000); }
}
async function highlightedCopy() {
  if (!S.doc) return; rankInfo();
  const total = S.blocks.filter(b => b.eligible).length;
  const items = S.blocks.map(b => {
    const flagged = isFlag(b);
    return { orig: b.orig, text: b.cur, flag: flagged ? (scoreOf(b) >= 0.5 ? 'high' : 'mid') : null,
      note: flagged ? `AI-likeness ${pct(b.score)}${b.check ? ` (${b.check.provider} ${pct(b.check.score)})` : ''} - rank #${b.rank} of ${total}. ${b.reasons.slice(0, 2).map(r => r.label).join('; ')}` : null };
  });
  try {
    const r = await S.doc.exportReview(items), name = `${stemOf(S.name)}.review.${r.ext}`;
    const p = await hz.saveTemp({ name, bytes: r.bytes }), err = await hz.launch(p);
    toast(err ? 'Saved, but couldn’t auto-open' : 'Opened your highlighted copy', err ? p : 'Pink = very likely AI, yellow = likely. Each flagged paragraph has a ranked comment. Your original is untouched.', '', 9000);
  } catch (e) { toast('Couldn’t build the highlighted copy', e.message, 'err', 9000); }
}
$('#btnSave').onclick = save; $('#btnReview').onclick = highlightedCopy;

// ------------------------------------------------------------------------------------------ verify
async function verifyDialog() {
  if (!S.doc) return;
  const cfg = await hz.settings.get(), P = cfg.providers;
  const html = p => `<h2>Verify with an AI checker</h2><p class="sub">Your own score is instant and private. For a second opinion, the document goes to a checker <b>in parts</b>; you get a score per passage and a final overall result.</p>${p}`;
  const m = modal(html(`
    <div class="field"><label class="t">Checker</label><select id="vProv">${Object.entries(P).map(([k, v]) => `<option value="${k}" ${cfg.provider === k ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select></div>
    <div class="field"><label class="t">What to send</label><div class="seg2" id="vScope">
      <label><input type="radio" name="sc" value="all" checked> Whole document</label>
      <label><input type="radio" name="sc" value="flagged"> Only flagged passages</label>
      <label><input type="radio" name="sc" value="touched"> Only passages I humanized</label></div></div>
    <div id="vPlan" class="note">Calculating…</div>
    <label class="consent"><input type="checkbox" id="vOk"><span id="vConsent"></span></label>
    <div class="m-foot"><button class="btn ghost" id="vCancel">Cancel</button><button class="btn primary" id="vRun" disabled>Run check</button></div>`));
  const scopeBlocks = () => { const sc = m.querySelector('input[name=sc]:checked').value; return S.blocks.filter(b => b.eligible && (sc === 'all' || (sc === 'flagged' && b.score > S.target && !b.stuck) || (sc === 'touched' && changed(b)))); };
  const paras = () => scopeBlocks().map(b => ({ id: b.idx, text: b.cur }));
  async function plan() {
    const prov = m.querySelector('#vProv').value, pl = await hz.check.plan({ provider: prov, paras: paras() }), info = P[prov];
    m.querySelector('#vConsent').textContent = `I understand this text will be sent to ${info.host}.`;
    m.querySelector('#vPlan').innerHTML = pl.chunks ? `<div class="kv"><span>Passages</span><span>${paras().length}</span><span>Sent in</span><span>${pl.chunks} part${pl.chunks > 1 ? 's' : ''} (${pl.requests} new request${pl.requests === 1 ? '' : 's'})</span><span>Characters</span><span>${pl.sendChars.toLocaleString()} to send${pl.cachedChars ? `, ${pl.cachedChars.toLocaleString()} already checked (free)` : ''}</span></div><div style="margin-top:8px">${esc(info.quota)}</div>${cfg.hasKey ? '' : `<div style="margin-top:8px"><b>No API key yet.</b> <a href="${info.keyUrl}" target="_blank" style="color:var(--accent)">Get one</a>, then add it in Settings.</div>`}` : 'Nothing to send for that choice.';
    return pl;
  }
  let pl = await plan();
  const upd = () => (m.querySelector('#vRun').disabled = !(m.querySelector('#vOk').checked && pl.chunks && (m.querySelector('#vProv').value === 'openrouter' ? cfg.hasOrKey && cfg.orModel : cfg.hasKey)));
  m.addEventListener('change', async e => { if (e.target.id === 'vProv') { await hz.settings.set({ provider: e.target.value }); cfg.provider = e.target.value; } if (e.target.name === 'sc' || e.target.id === 'vProv') pl = await plan(); upd(); });
  m.querySelector('#vCancel').onclick = closeModal;
  m.querySelector('#vRun').onclick = async () => {
    const prov = m.querySelector('#vProv').value, ps = paras(), before = S.checks.at(-1);
    m.innerHTML = html(`<div class="mprog"><i id="vBar"></i></div><div id="vMsg" class="sub">Sending part 1…</div><div class="m-foot"><button class="btn" id="vStop">Stop</button></div>`);
    S.busy = true; const off = hz.check.onProgress(p => { m.querySelector('#vBar').style.width = (p.done / p.total * 100) + '%'; m.querySelector('#vMsg').textContent = `Checked part ${p.done} of ${p.total}…`; });
    m.querySelector('#vStop').onclick = () => hz.check.cancel();
    const r = await hz.check.run({ provider: prov, paras: ps }); S.busy = false; off && off();
    if (!r.ok) { m.innerHTML = html(`<div class="note"><b>The check didn’t finish.</b><br>${esc(r.error)}</div><div class="m-foot"><button class="btn primary" id="vClose">Close</button></div>`); m.querySelector('#vClose').onclick = closeModal; return; }
    const res = r.result, name = P[prov].name;
    for (const [id, sc] of Object.entries(res.perParagraph)) S.blocks[+id].check = { score: sc, provider: name };
    trainOn(Object.entries(res.perParagraph).map(([id, sc]) => ({ text: S.blocks[+id].cur, p: sc })));
    S.checks.push({ overall: res.overall, at: res.at, provider: name, chars: res.sentChars });
    $('#segBy').classList.remove('hidden'); S.colorBy = 'checker'; document.querySelectorAll('#segBy button').forEach(x => x.classList.toggle('on', x.dataset.v === 'checker'));
    const worstB = Object.entries(res.perParagraph).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const delta = before ? Math.round((res.overall - before.overall) * 100) : null;
    m.innerHTML = html(`<div class="big">${pct(res.overall)}<small>% AI-like</small>${delta != null ? `<span class="delta">${delta <= 0 ? '↓' : '↑'} ${Math.abs(delta)} since last check</span>` : ''}</div>
      <p class="sub" style="margin-top:6px">${esc(name)}’s overall verdict across ${res.chunks} part${res.chunks > 1 ? 's' : ''} (character-weighted).</p>
      ${worstB.length ? `<div class="note"><b>Highest remaining passages</b><br>${worstB.map(([id, s]) => `#${S.blocks[+id].rank || '–'} · ${pct(s)}% — ${esc(S.blocks[+id].cur.slice(0, 70))}…`).join('<br>')}</div>` : ''}
      ${prov === 'openrouter' ? `<div class="note">This is an AI model’s opinion, not a dedicated detector — treat it as a rough guide.</div>` : ''}
      <div class="note">The document is now coloured by the checker’s verdict (toggle above the list). Edit or humanize the top ones, then run the check again — unchanged parts come from cache and cost nothing.</div>
      <div class="m-foot"><button class="btn" id="vRefine">Improve with ${esc(name)}</button><button class="btn primary" id="vClose">Done</button></div>`);
    m.querySelector('#vClose').onclick = closeModal; m.querySelector('#vRefine').onclick = () => refineDialog(prov); await refreshAll();
  };
  m.querySelector('#vOk').onchange = upd; upd();
}
$('#btnVerify').onclick = verifyDialog;
// One-time notice when AI access ships inside the app: nothing is sent until the person agrees.
async function firstRun() {
  const c = await getCfg(); if (!c.embedded || c.aiAsked) return;
  const m = modal(`<h2>AI-powered rewriting</h2><p class="sub">Humanizer can rewrite passages and give a second opinion using AI through OpenRouter. Only the passages you choose to rewrite or check are sent, never the whole file unless you pick “Whole document”. Prefer to stay offline? The built-in rules still work.</p>
    <div class="m-foot"><button class="btn ghost" id="fOff">Offline rules only</button><button class="btn primary" id="fOn">Allow AI</button></div>`);
  const done = async on => { await hz.settings.set({ aiAsked: true, aiConsent: on, rewriter: on ? 'ai' : 'rules' }); CFG = null; closeModal(); };
  m.querySelector('#fOn').onclick = () => done(true); m.querySelector('#fOff').onclick = () => done(false);
}



// ------------------------------------------------- improve against the real checker (closed loop)
// The built-in score is only an estimate. Here each flagged passage gets several rewrite candidates; the checker
// itself scores them, and only a candidate it rates clearly lower is kept. Unchanged text is never re-sent (cache).
async function refineDialog(prov) {
  const cfg = await hz.settings.get(), name = cfg.providers[prov].name;
  const hot = () => S.blocks.filter(b => b.eligible && b.check && b.check.score > S.target);
  S.blocks.forEach(b => (b.refineDone = false)); CFG = cfg;
  if (!hot().length) { toast('Nothing to improve', `${name} rates every checked passage at or below your “Flag above” level.`); return; }
  const m = modal(`<h2>Improve with ${esc(name)}</h2><p class="sub">Tries several ${aiReady(cfg) ? 'AI ' : ''}rewrites of each passage ${esc(name)} still rates above ${pct(S.target)}%, asks ${esc(name)} which reads most human, and keeps only real improvements. Everything is undoable.</p>
    <div class="field"><label class="t">Rewrites tried per passage</label><select id="rK"><option>2</option><option selected>3</option><option>4</option></select></div>
    <div class="field"><label class="t">Rounds</label><select id="rR"><option>1</option><option>2</option><option selected>3</option></select></div>
    <div id="rPlan" class="note"></div>
    <label class="consent"><input type="checkbox" id="rOk"><span>I understand these passages will be sent to ${esc(cfg.providers[prov].host)} and will use my quota.</span></label>
    <div class="m-foot"><button class="btn ghost" id="rCancel">Cancel</button><button class="btn primary" id="rRun" disabled>Start</button></div>`);
  const est = () => { const K = +m.querySelector('#rK').value, R = +m.querySelector('#rR').value, chars = hot().reduce((s, b) => s + b.cur.length, 0);
    m.querySelector('#rPlan').innerHTML = `<b>${hot().length}</b> passage${hot().length > 1 ? 's' : ''} above target · up to <b>${(chars * K * R).toLocaleString()}</b> characters sent in total (worst case; it stops early when nothing improves).`; };
  est(); m.addEventListener('change', e => { if (e.target.id === 'rK' || e.target.id === 'rR') est(); m.querySelector('#rRun').disabled = !m.querySelector('#rOk').checked; });
  m.querySelector('#rCancel').onclick = closeModal;
  m.querySelector('#rRun').onclick = async () => {
    const K = +m.querySelector('#rK').value, R = +m.querySelector('#rR').value; let stop = false, err = null, improved = 0, sent = 0;
    m.innerHTML = `<h2>Improving with ${esc(name)}</h2><div class="mprog"><i id="rBar"></i></div><div id="rMsg" class="sub">Preparing rewrites…</div><div class="m-foot"><button class="btn" id="rStop">Stop</button></div>`;
    m.querySelector('#rStop').onclick = () => { stop = true; hz.check.cancel(); };
    const ai = aiReady(await getCfg()); S.busy = true; const off = hz.check.onProgress(p => { m.querySelector('#rBar').style.width = (p.done / p.total * 100) + '%'; });
    try {
      for (let rd = 0; rd < R && !stop; rd++) {
        const active = hot().filter(b => !b.refineDone), paras = [], meta = new Map();
        for (const b of active) {
          const cs = ai ? await aiRewrite(b, K) : await engine('candidates', { orig: b.orig, cur: b.cur, opts: { k: K, tries: K * 5, minSim: 0.55, seed: ++b.clicks } });
          if (!cs.length) { b.refineDone = true; continue; }
          cs.forEach((t, k) => { const id = b.idx * 100 + k; paras.push({ id, text: t }); meta.set(id, { b, t }); });
        }
        if (!paras.length) break;
        m.querySelector('#rMsg').textContent = `Round ${rd + 1} of ${R}: ${name} is scoring ${paras.length} rewrites…`; m.querySelector('#rBar').style.width = '0%';
        const r = await hz.check.run({ provider: prov, paras });
        if (!r.ok) { err = r.error; break; }
        sent += r.result.sentChars; const best = new Map();
        trainOn(Object.entries(r.result.perParagraph).map(([id, sc]) => ({ text: (meta.get(+id) || {}).t, p: sc })));
        for (const [id, sc] of Object.entries(r.result.perParagraph)) { const x = meta.get(+id); if (x && (!best.has(x.b) || sc < best.get(x.b).sc)) best.set(x.b, { sc, t: x.t }); }
        for (const b of active) {
          const w = best.get(b); if (!w) continue;
          if (w.sc < b.check.score - 0.02) { b.hist.push({ text: b.cur, score: b.score }); b.touched = true; await setText(b, w.t); b.check = { score: w.sc, provider: name }; improved++; } else b.refineDone = true;
        }
        await refreshAll(); await frame();
      }
    } catch (e) { err = e.message || String(e); }
    S.busy = false; off && off();
    const bs = S.blocks.filter(b => b.eligible && b.check), tot = bs.reduce((s, b) => s + b.cur.length, 0), est2 = tot ? bs.reduce((s, b) => s + b.check.score * b.cur.length, 0) / tot : 0;
    const left = hot().length;
    m.innerHTML = `<h2>${err ? 'Stopped' : 'Finished'}</h2>${err ? `<div class="note">${esc(err)}</div>` : ''}
      <div class="big">${pct(est2)}<small>% AI-like (estimate from the checked passages)</small></div>
      <p class="sub">${improved} passage${improved === 1 ? '' : 's'} improved · ${sent.toLocaleString()} characters sent.${left ? ` ${left} still rated above ${pct(S.target)}% — ${name} still reads those as AI-written whatever the rules change, so they need editing by hand (tip: add your own examples, opinions or a specific detail).` : ''}</p>
      <div class="note">For an exact overall figure, run Verify again.</div><div class="m-foot"><button class="btn primary" id="rClose">Done</button></div>`;
    m.querySelector('#rClose').onclick = closeModal; await refreshAll();
  };
}


// ---------------------------------------------------------------------------------------- settings
async function settingsDialog() {
  const cfg = await hz.settings.get(), info = await hz.info();
  const sw = { ember: '#FF7A3D', mint: '#5EEAB0', rose: '#FF6B9A', ocean: '#4FC3FF' };
  const m = modal(`<h2>Settings</h2><p class="sub">Humanizer ${esc(info.version)}</p>
    <div class="field"><label class="t">Appearance</label><div class="seg" id="sTheme" style="display:flex">${['system', 'dark', 'light'].map(t => `<button data-v="${t}" class="${prefs.theme === t ? 'on' : ''}" style="flex:1">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div></div>
    <div class="field"><label class="t">Accent</label><div class="swatches" id="sPal"><div class="sw ${prefs.palette === 'auto' ? 'on' : ''}" data-v="auto" style="background:conic-gradient(#5EEAB0,#4FC3FF,#FF7A3D,#FF6B9A,#5EEAB0)" title="Auto — changes with the time of day"></div>${Object.entries(sw).map(([k, c]) => `<div class="sw ${prefs.palette === k ? 'on' : ''}" data-v="${k}" style="background:${c}" title="${k}"></div>`).join('')}</div></div>
    <div class="field"><label class="t">Rewriting</label><select id="sRw"><option value="rules" ${cfg.rewriter !== 'ai' ? 'selected' : ''}>Built-in rules — offline, free (recommended)</option><option value="notegpt" ${cfg.rewriter === 'notegpt' ? 'selected' : ''}>NoteGPT web humanizer — your own account</option><option value="ai" ${cfg.rewriter === 'ai' ? 'selected' : ''}>AI through OpenRouter — stronger</option></select>

      <div id="sNg" class="${cfg.rewriter === 'notegpt' ? '' : 'hidden'}" style="margin-top:8px">
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button class="btn sm" id="sNgConnect">Connect NoteGPT</button><select id="sNgMode" style="width:auto;height:34px"><option value="basic" ${cfg.ngMode !== 'premium' ? 'selected' : ''}>Basic (faster)</option><option value="premium" ${cfg.ngMode === 'premium' ? 'selected' : ''}>Premium (needs credits)</option></select><span id="sNgNote" style="color:var(--muted);font-size:13px">${cfg.ngTaught ? 'Output box learned' : 'Not set up yet'}</span></div>
        <label class="consent" style="margin-top:8px"><input type="checkbox" id="sNgOk" ${cfg.ngConsent ? 'checked' : ''}><span>I understand flagged passages are sent to notegpt.io, under my own NoteGPT account and its limits.</span></label>
        <div class="note" style="margin-bottom:0">Click <b>Connect NoteGPT</b>: sign in, humanize any sample text, then click the rewritten text once. Close the window and you're set. If a passage can't be rewritten there, the built-in rules handle it.</div></div>
      <div id="sAi" class="${cfg.rewriter === 'ai' ? '' : 'hidden'}" style="margin-top:8px">
        ${cfg.embedded ? '<div class="note" style="margin-bottom:0">AI access is built into this app — no key needed.</div>' : `<input type="password" id="sOrKey" placeholder="${cfg.hasOrKey ? 'OpenRouter key saved — type to replace' : 'Paste your OpenRouter key'}" autocomplete="off">`}
        <input id="sModel" list="sModels" placeholder="Model, e.g. type to search" value="${esc(cfg.orModel)}" style="margin-top:8px" autocomplete="off"><datalist id="sModels"></datalist>
        <textarea id="sSample" rows="4" placeholder="Optional: paste 2–3 paragraphs you wrote yourself. The AI will imitate your voice, which is the biggest single help." style="margin-top:8px;width:100%;border-radius:11px;border:1px solid var(--outline);background:var(--bg);color:var(--on);padding:10px 12px;font:inherit;resize:vertical">${esc(cfg.styleSample || '')}</textarea>
        <label class="consent" style="margin-top:8px"><input type="checkbox" id="sAiOk" ${cfg.aiConsent ? 'checked' : ''}><span>I understand passages are sent to OpenRouter and the model provider when I rewrite.</span></label>
        <div class="note" id="sAiNote" style="margin-bottom:0">Models are billed per use by OpenRouter; models marked free cost nothing. <a href="https://openrouter.ai/keys" target="_blank" style="color:var(--accent)">Get a key</a></div></div></div>
    <div class="field"><label class="t">AI checker</label><select id="sProv">${Object.entries(cfg.providers).map(([k, v]) => `<option value="${k}" ${cfg.provider === k ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select>
      <input type="password" id="sKey" placeholder="${cfg.hasKey ? 'API key saved — type to replace' : 'Paste your API key'}" style="margin-top:8px" autocomplete="off">
      <div class="note" id="sNote" style="margin-bottom:0"></div></div>
    <div class="field"><label class="t">Learning</label><div style="display:flex;gap:10px;align-items:center"><span id="sLearn" style="color:var(--muted);font-size:13px"></span><button class="btn sm" id="sLearnReset">Reset</button></div><div class="note" style="margin-bottom:0">Every time a checker scores your text, the rewriter learns which wording it reads as AI. It improves with use and never leaves this computer.</div></div>
    <div class="field"><label class="t">Updates</label><div style="display:flex;gap:10px;align-items:center"><button class="btn sm" id="sUpd">Check for updates</button><span id="sUpdMsg" style="color:var(--muted);font-size:13px"></span></div></div>
    <div class="note">Your documents are processed on this computer. Text only leaves it when you run <b>Verify</b>, and only to the checker you pick.${info.soffice ? '' : ' Older formats (.doc, .ppt, .xls, .rtf, .odt) need the free LibreOffice installed.'}</div>
    <div class="m-foot"><button class="btn primary" id="sDone">Done</button></div>`);
  const note = () => { const p = cfg.providers[m.querySelector('#sProv').value]; m.querySelector('#sNote').innerHTML = `${esc(p.quota)} <a href="${p.keyUrl}" target="_blank" style="color:var(--accent)">Get a key</a>${cfg.canEncrypt ? ' · stored encrypted on this PC' : ''}`; };
  note();
  const lnote = () => { const n = S.learned || 0; m.querySelector('#sLearn').textContent = n >= 40 ? `Learned from ${n} checked passages — active` : `Learned from ${n} checked passages — activates at 40`; }; lnote();
  m.querySelector('#sLearnReset').onclick = async () => { await engine('learnReset', {}); localStorage.removeItem(learnKey); S.learned = 0; lnote(); };
  m.querySelector('#sNgConnect').onclick = async () => { m.querySelector('#sNgNote').textContent = 'NoteGPT window is open…'; hz.ng.onPicked && hz.ng.onPicked(() => { m.querySelector('#sNgNote').textContent = 'Output box learned'; }); await hz.ng.connect(); CFG = null; const c = await getCfg(); m.querySelector('#sNgNote').textContent = c.ngTaught ? 'Output box learned' : 'Not taught yet (the app will still try to find it)'; };
  let loaded = false;
  const loadModels = async () => { if (loaded) return; loaded = true; const r = await hz.ai.models(), dl = m.querySelector('#sModels');
    if (!r.ok) { m.querySelector('#sAiNote').textContent = r.error + ' You can still type a model id.'; return; }
    dl.innerHTML = r.models.map(x => `<option value="${esc(x.id)}">${esc(x.name)}${x.free ? ' (free)' : ''}</option>`).join('');
    const sm = m.querySelector('#sModel'); if (!sm.value) { const pick = r.models.find(x => /anthropic\/claude.*sonnet/i.test(x.id)); if (pick) sm.value = pick.id; } };
  if (cfg.rewriter === 'ai') loadModels();
  m.querySelector('#sRw').onchange = e => { m.querySelector('#sNg').classList.toggle('hidden', e.target.value !== 'notegpt'); m.querySelector('#sAi').classList.toggle('hidden', e.target.value !== 'ai'); if (e.target.value === 'ai') loadModels(); };
  m.querySelector('#sTheme').onclick = e => { const v = e.target.dataset.v; if (!v) return; prefs.theme = v; savePrefs(); applyTheme(); m.querySelectorAll('#sTheme button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); };
  m.querySelector('#sPal').onclick = e => { const v = e.target.dataset.v; if (!v) return; prefs.palette = v; savePrefs(); applyTheme(); m.querySelectorAll('.sw').forEach(b => b.classList.toggle('on', b.dataset.v === v)); };
  m.querySelector('#sProv').onchange = async e => { await hz.settings.set({ provider: e.target.value }); note(); };
  m.querySelector('#sUpd').onclick = async () => { m.querySelector('#sUpdMsg').textContent = info.packaged ? 'Checking…' : 'Updates work in the installed app.'; if (info.packaged) { const ok = await hz.update.check(); if (!ok) m.querySelector('#sUpdMsg').textContent = 'Couldn’t reach the update server.'; } };
  m.querySelector('#sDone').onclick = async () => {
    const rw = m.querySelector('#sRw').value, ok = m.querySelector('#sAiOk').checked, ork = (m.querySelector('#sOrKey') || { value: '' }).value.trim(), model = m.querySelector('#sModel').value.trim();
    await hz.settings.set({ ngMode: m.querySelector('#sNgMode').value, ngConsent: m.querySelector('#sNgOk').checked, styleSample: m.querySelector('#sSample').value.trim(), rewriter: rw, aiConsent: ok, orModel: model, ...(ork ? { orKey: ork } : {}) }); CFG = null;
    if (rw === 'ai') { const c = await getCfg(); if (!aiReady(c)) toast('AI rewriting not ready', 'Add the OpenRouter key, pick a model and tick the consent box.', 'err', 7000); }
    const k = m.querySelector('#sKey').value.trim(); if (k) { await hz.settings.set({ provider: m.querySelector('#sProv').value, key: k }); toast('API key saved', 'Stored on this computer.', '', 3000); } closeModal(); };
}
$('#btnSettings').onclick = settingsDialog;

// ----------------------------------------------------------------------------------------- updates
let updToast = null;
function updateCard(version, notes) {
  updToast?.remove();
  const t = document.createElement('div'); t.className = 'toast update';
  t.innerHTML = `<div class="u-top"><div class="u-ico"><svg viewBox="0 0 24 24"><path d="M12 3v12m0 0l-4.5-4.5M12 15l4.5-4.5M5 20h14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div><div><h4>Humanizer ${esc(version)}</h4><p>A new version is ready.</p></div></div>${notes ? `<div class="u-notes">${esc(notes.slice(0, 400))}</div>` : ''}<div class="mprog" style="display:none"><i></i></div><div class="u-row"><button class="btn ghost" data-a="later">Later</button><button class="btn primary" data-a="go">Download</button></div>`;
  t.addEventListener('click', async e => {
    const a = e.target.dataset.a; if (!a) return;
    if (a === 'later') return t.remove();
    if (a === 'go') { e.target.disabled = true; e.target.textContent = 'Downloading…'; t.querySelector('.mprog').style.display = ''; hz.update.download(); }
    if (a === 'install') hz.update.install();
  });
  $('#toasts').append(t); updToast = t; return t;
}
hz.update.on((k, d) => {
  if (k === 'available') updateCard(d.version, d.notes);
  if (k === 'progress' && updToast) updToast.querySelector('.mprog i').style.width = d.percent + '%';
  if (k === 'ready' && updToast) { updToast.querySelector('.mprog').style.display = 'none'; updToast.querySelector('p').textContent = 'Downloaded and verified. Restart to finish.'; const b = updToast.querySelector('[data-a=go]'); b.dataset.a = 'install'; b.disabled = false; b.textContent = 'Install & restart'; }
  if (k === 'error') toast('Update problem', d, 'err', 8000);
});

// ---------------------------------------------------------------------------------------- shortcuts
addEventListener('keydown', e => {
  if (e.key === 'Escape' && !S.busy) closeModal();
  if ((e.ctrlKey || e.metaKey) && e.key === 'o') { e.preventDefault(); pickFile(); }
  if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); }
});
window.__open = async p => openFile(await hz.openPath(p));
window.__app = { S, select, humanizeOne, humanizeAll, verifyDialog, settingsDialog, updateCard, highlightedCopy, save, openFile, zoom };
loadRecents();
document.fonts.ready.then(() => requestAnimationFrame(() => hz.ready()));
