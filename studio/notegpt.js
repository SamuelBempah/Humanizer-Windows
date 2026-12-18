// Drives NoteGPT's web humanizer from inside the app, using a hidden browser window that shares the person's own
// NoteGPT sign-in. Only the passages the app flagged are sent. If the page changes, "Connect" lets the person click
// the rewritten text once and the app remembers where it is.
const { BrowserWindow, session, ipcMain } = require('electron');
const PAGE = 'https://notegpt.io/ai-humanizer?mode=basic';
const PARTITION = 'persist:notegpt';
const POOL = 2;                                            // two hidden pages work through the passages side by side

const pageScript = (text, mode, outSel) => `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms, step = 150) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(step); } return null; };
  const txt = e => (e.innerText || '').trim();
  const btn = re => [...document.querySelectorAll('button,[role=button]')].find(b => re.test(txt(b)));
  // close promo pop-ups (a fixed overlay with an icon-only button)
  const dismiss = () => { for (const b of document.querySelectorAll('button')) { if (txt(b)) continue; const r = b.getBoundingClientRect(); if (r.width > 8 && r.width < 60 && r.height < 60 && b.querySelector('svg,img,i,span') && (() => { for (let p = b; p; p = p.parentElement) if (getComputedStyle(p).position === 'fixed' && p.querySelector('[class*=Save],[class*=modal],h1,h2,div')) return p !== document.body; return false; })()) b.click(); } };
  const ta = await until(() => { dismiss(); return document.querySelector('textarea:not([disabled])'); }, 20000); if (!ta) return { error: 'The NoteGPT page did not load.' };
  if (btn(/^Sign In$/i) && !document.querySelector('[class*=avatar],img[alt*=avatar i]')) { const si = [...document.querySelectorAll('button')].filter(b => /^Sign In$/i.test(txt(b))); if (si.length) return { error: 'signin' }; }
  const want = ${JSON.stringify(mode)} === 'premium' ? /^Premium/i : /^Basic/i; const m = btn(want); if (m) { m.click(); await sleep(300); }
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; const IN = ${JSON.stringify(text)};
  set.call(ta, ''); ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(100);
  const blocks = () => new Set([...document.querySelectorAll('p,div,span,li,pre')].filter(e => !e.querySelector('textarea') && txt(e).length > 30).map(e => txt(e)));
  set.call(ta, IN); ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(400);
  const go = await until(() => { dismiss(); const b = btn(/Humanize Now/i); return b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' ? b : null; }, 8000);
  if (!go) return { error: 'The Humanize button never became ready.' };
  const before = blocks(), prevOut = ${JSON.stringify(outSel || '')} ? ((document.querySelector(${JSON.stringify(outSel || 'x')}) || {}).innerText || '') : '';
  go.click();
  const norm = s => s.replace(/\\s+/g, ' ').trim(), inN = norm(IN);
  const find = () => {
    if (${JSON.stringify(outSel || '')}) { const e = document.querySelector(${JSON.stringify(outSel || 'x')}); const t = e && norm(e.innerText); return t && t !== norm(prevOut) && t !== inN ? t : null; }
    if (norm(ta.value) !== inN && norm(ta.value).length > inN.length * 0.4) return norm(ta.value);
    let best = null;
    for (const e of document.querySelectorAll('p,div,span,li,pre,[contenteditable]')) {
      if (e.querySelector('textarea') || e.closest('textarea,nav,aside,header,footer')) continue;
      const t = norm(txt(e)); if (t.length < inN.length * 0.35 || t.length > inN.length * 2.6 || t === inN || before.has(txt(e)) || /Humanize Now|Sign In|Upgrade/.test(t)) continue;
      if (!best || t.length < best.length) best = t;                       // the innermost block that holds the whole result
    }
    return best;
  };
  let last = '', stable = 0, t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    await sleep(500); dismiss();
    const bad = document.body.innerText.match(/(daily limit|limit reached|out of (?:credits|quota)|quota (?:used|exceeded)|please (?:sign|log) in|upgrade to continue)/i);
    const f = find();
    if (f) { if (f === last) { stable++; if (stable >= 4) return { text: f }; } else { last = f; stable = 0; } }
    else if (bad && Date.now() - t0 > 4000) return { error: 'NoteGPT says: ' + bad[0] };
    else if (Date.now() - t0 > 14000 && !f) { const si = [...document.querySelectorAll('button')].some(b => /^Sign In$/i.test(txt(b))); return { error: si ? 'signin' : 'NoteGPT did not return a rewrite.' }; }
  }
  return { error: 'NoteGPT took too long.' };
})()`;

const pickerScript = `(() => {
  if (window.__hzPick) return; window.__hzPick = 1;
  const bar = document.createElement('div'); bar.style.cssText = 'position:fixed;z-index:2147483647;left:50%;top:10px;transform:translateX(-50%);background:#111;color:#fff;padding:10px 16px;border-radius:12px;font:14px system-ui;box-shadow:0 6px 24px #0008;max-width:80vw';
  bar.textContent = 'Humanizer setup: sign in to NoteGPT if needed, humanize any sample text, then CLICK THE REWRITTEN TEXT once. Then close this window.'; document.documentElement.append(bar);
  const path = e => { const out = []; for (; e && e.nodeType === 1 && e !== document.body; e = e.parentElement) { let i = 1, s = e; while ((s = s.previousElementSibling)) i++; out.unshift(e.tagName.toLowerCase() + ':nth-child(' + i + ')'); } return 'body > ' + out.join(' > '); };
  addEventListener('click', ev => { if (bar.contains(ev.target)) return; const t = ev.target; if (t.closest('button,a,textarea,input')) return; const sel = path(t); console.log('__HZPICK__' + sel); bar.textContent = 'Saved. You can close this window now.'; bar.style.background = '#0a6'; }, true);
})()`;

class NoteGPT {
  constructor(cfg) { this.cfg = cfg; this.pool = []; this.waiting = []; }
  ua() { return session.fromPartition(PARTITION).getUserAgent().replace(/ Electron\/[\d.]+/, '').replace(/ [Hh]umanizer\/[\d.]+/, ''); }
  makeWin(show) {
    const w = new BrowserWindow({ width: 1180, height: 860, show, title: 'NoteGPT', autoHideMenuBar: true, backgroundColor: '#ffffff',
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    w.webContents.setUserAgent(this.ua()); w.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) w.loadURL(url); return { action: 'deny' }; });
    return w;
  }
  async slot() {                                           // a hidden page that is free to use
    let s = this.pool.find(x => !x.busy && !x.win.isDestroyed());
    if (!s && this.pool.filter(x => !x.win.isDestroyed()).length < POOL) { s = { win: this.makeWin(false), busy: false, ready: false }; this.pool.push(s); }
    if (!s) { await new Promise(r => this.waiting.push(r)); return this.slot(); }
    s.busy = true; return s;
  }
  release(s, broken) { s.busy = false; if (broken && !s.win.isDestroyed()) { s.win.destroy(); this.pool = this.pool.filter(x => x !== s); } const w = this.waiting.shift(); if (w) w(); }
  async load(s) {                                           // load the page and wait until it has stopped redirecting/re-rendering
    const wc = s.win.webContents;
    try { await s.win.loadURL(PAGE); } catch (e) { if (!/ERR_ABORTED/.test(String(e.message))) throw new Error("Couldn't reach notegpt.io. Check your connection."); }
    for (let i = 0; i < 20 && wc.isLoading(); i++) await new Promise(r => setTimeout(r, 250));
    await new Promise(r => setTimeout(r, 2500)); s.ready = true;
  }
  async run(s, script) {
    for (let attempt = 0; ; attempt++) {
      try { if (!s.ready) await this.load(s); return await s.win.webContents.executeJavaScript(script, true); }
      catch (e) { if (attempt < 2 && /frame was removed|destroyed|Script failed to execute|navigat/i.test(String(e.message))) { s.ready = false; continue; } throw e; }
    }
  }
  async rewrite(text) {
    const s = await this.slot(); let broken = false;
    try {
      const r = await this.run(s, pageScript(text, this.cfg().ngMode || 'basic', this.cfg().ngOutSel || ''));
      if (r.error) { broken = true; s.ready = false; if (r.error === 'signin') throw new Error('Sign in to NoteGPT first: Settings → Connect NoteGPT.'); throw new Error(r.error); }
      return r.text;
    } catch (e) { broken = true; throw e; }
    finally { this.release(s, broken); }
  }
  connect(onPick) {                                         // visible window: sign in, try a sample, click the output once
    return new Promise(res => {
      const w = this.makeWin(true);
      w.webContents.on('console-message', (e, level, msg) => { if (typeof msg === 'string' && msg.startsWith('__HZPICK__')) onPick(msg.slice(10)); else if (e && e.message && String(e.message).startsWith('__HZPICK__')) onPick(String(e.message).slice(10)); });
      w.webContents.on('did-finish-load', () => w.webContents.executeJavaScript(pickerScript).catch(() => {}));
      w.on('closed', () => { this.pool.forEach(x => { if (!x.win.isDestroyed()) x.win.destroy(); }); this.pool = []; res(); });
      w.loadURL(PAGE);
    });
  }
  async signedIn() {
    const s = await this.slot(); let broken = false;
    try { if (!s.ready) await this.load(s); await new Promise(r => setTimeout(r, 1500));
      return !(await this.run(s, `[...document.querySelectorAll('button')].some(b => /^Sign In$/i.test((b.innerText||'').trim()))`)); }
    catch { broken = true; return false; } finally { this.release(s, broken); }
  }
  shutdown() { this.pool.forEach(x => { if (!x.win.isDestroyed()) x.win.destroy(); }); this.pool = []; }
}
module.exports = { NoteGPT, pageScript };
