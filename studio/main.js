const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, safeStorage, nativeTheme } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os'), { pathToFileURL } = require('url'), { spawn } = require('child_process');
const { Checker, PROVIDERS } = require('./checker.js');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();

const userDir = () => app.getPath('userData');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(userDir(), f), 'utf8')); } catch { return d; } };
const writeJson = (f, v) => fs.writeFileSync(path.join(userDir(), f), JSON.stringify(v));
const ICON = require('electron').nativeImage.createFromPath(path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'));
let win, splash, checker; const allowed = new Set(); let abort = null;

// ----------------------------------------------------------------------------- windows
function createSplash() {
  splash = new BrowserWindow({ width: 560, height: 340, frame: false, resizable: false, center: true, show: false,
    alwaysOnTop: true, skipTaskbar: true, icon: ICON, backgroundColor: '#0C0B0A', webPreferences: { sandbox: true } });
  splash.loadFile(path.join(__dirname, 'splash.html')); splash.once('ready-to-show', () => splash.show());
}
function createMain() {
  const t0 = Date.now();
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 1000, minHeight: 620, show: false, backgroundColor: '#0C0B0A', title: 'Humanizer',
    icon: ICON,
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#0C0B0A', symbolColor: '#F3EDE2', height: 44 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
  });
  win.setMenuBarVisibility(false); win.on('closed', () => ng.shutdown());
  win.loadURL('app://renderer/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  ipcMain.once('renderer:ready', () => {
    setTimeout(() => { if (splash && !splash.isDestroyed()) splash.close(); win.show(); if (process.env.HZ_SELFTEST) selfTest(); },
      Math.max(0, 2300 - (Date.now() - t0)));                                 // let the splash finish its animation
  });
}

// --------------------------------------------------------------------------------- files
const FILTERS = [{ name: 'Documents', extensions: ['docx', 'docm', 'pdf', 'pptx', 'xlsx', 'xlsm', 'html', 'htm', 'md', 'txt', 'doc', 'rtf', 'odt', 'ppt', 'odp', 'xls', 'ods'] }];
const readFile = p => { if (!allowed.has(p)) throw new Error('That file was not chosen by you.'); const b = fs.readFileSync(p); return { name: path.basename(p), path: p, bytes: new Uint8Array(b) }; };
ipcMain.handle('file:open', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: FILTERS });
  if (r.canceled || !r.filePaths[0]) return null;
  allowed.add(r.filePaths[0]); return readFile(r.filePaths[0]);
});
ipcMain.handle('file:openPath', (e, p) => { if (typeof p !== 'string' || !fs.existsSync(p)) throw new Error('File not found.'); allowed.add(p); return readFile(p); });
ipcMain.handle('file:save', async (e, { name, bytes, ext }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, Buffer.from(bytes)); return r.filePath;
});
ipcMain.handle('file:saveTemp', (e, { name, bytes }) => {            // highlighted copy: write next to nothing, then open in the default app
  const p = path.join(os.tmpdir(), `Humanizer-${Date.now()}-${name.replace(/[^\w.-]+/g, '_')}`);
  fs.writeFileSync(p, Buffer.from(bytes)); return p;
});
ipcMain.handle('file:launch', async (e, p) => { const err = await shell.openPath(p); return err || null; });
ipcMain.handle('file:reveal', (e, p) => shell.showItemInFolder(p));

// Legacy formats (.doc .rtf .odt .ppt .xls ...): convert with LibreOffice if it's installed.
function findSoffice() {
  const c = ['C:\\Program Files\\LibreOffice\\program\\soffice.exe', 'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
    '/usr/bin/soffice', '/usr/local/bin/soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice'];
  return c.find(p => fs.existsSync(p)) || null;
}
ipcMain.handle('file:convert', async (e, { path: src, to }) => {
  const so = findSoffice();
  if (!so) throw new Error('This older format needs the free LibreOffice to open. Install it from libreoffice.org, or Save As .docx/.pptx/.xlsx in your Office app.');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'hz-conv-'));
  await new Promise((res, rej) => {
    const p = spawn(so, ['--headless', '--convert-to', to, '--outdir', out, src], { stdio: 'ignore' });
    p.on('error', rej); p.on('exit', c => (c === 0 ? res() : rej(new Error('LibreOffice could not convert this file.'))));
  });
  const f = fs.readdirSync(out).find(n => n.endsWith('.' + to));
  if (!f) throw new Error('Conversion produced no file.');
  const full = path.join(out, f); allowed.add(full); return readFile(full);
});

// ------------------------------------------------------------------------- settings / recents
ipcMain.handle('settings:get', () => {
  const s = readJson('settings.json', {});
  return { provider: s.provider || 'openrouter', hasKey: !!s.keyEnc, hasOrKey: !!(s.orKeyEnc || embedded.orKey), embedded: !!embedded.orKey, aiAsked: !!s.aiAsked, orModel: orModelOf(s), rewriter: s.rewriter || 'rules', aiConsent: !!s.aiConsent, ngMode: s.ngMode || 'basic', ngTaught: !!s.ngOutSel, ngConsent: !!s.ngConsent, styleSample: s.styleSample || '', canEncrypt: safeStorage.isEncryptionAvailable(), providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, { name: v.name, host: v.host, quota: v.quota, keyUrl: v.keyUrl }])) };
});
const enc = v => safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(v).toString('base64') : 'plain:' + Buffer.from(v).toString('base64');
const dec = v => { if (!v) return ''; try { return v.startsWith('plain:') ? Buffer.from(v.slice(6), 'base64').toString() : safeStorage.decryptString(Buffer.from(v, 'base64')); } catch { return ''; } };
ipcMain.handle('settings:set', (e, { provider, key, orKey, orModel, rewriter, aiConsent, aiAsked, styleSample, ngMode, ngOutSel, ngConsent }) => {
  const s = readJson('settings.json', {});
  if (provider) s.provider = provider;
  if (typeof orKey === 'string') { if (!orKey) delete s.orKeyEnc; else s.orKeyEnc = enc(orKey); }
  if (typeof orModel === 'string') s.orModel = orModel;
  if (rewriter === 'rules' || rewriter === 'ai' || rewriter === 'notegpt') s.rewriter = rewriter;
  if (ngMode === 'basic' || ngMode === 'premium') s.ngMode = ngMode;
  if (typeof ngOutSel === 'string') s.ngOutSel = ngOutSel.slice(0, 600);
  if (typeof ngConsent === 'boolean') s.ngConsent = ngConsent;
  if (typeof aiConsent === 'boolean') s.aiConsent = aiConsent;
  if (typeof aiAsked === 'boolean') s.aiAsked = aiAsked;
  if (typeof styleSample === 'string') s.styleSample = styleSample.slice(0, 3000);
  if (typeof key === 'string') {
    if (!key) delete s.keyEnc; else s.keyEnc = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(key).toString('base64') : 'plain:' + Buffer.from(key).toString('base64');
  }
  writeJson('settings.json', s); return { ok: true, hasKey: !!s.keyEnc, hasOrKey: !!s.orKeyEnc };
});
const getKey = () => { const s = readJson('settings.json', {}); if (!s.keyEnc) return ''; try { return s.keyEnc.startsWith('plain:') ? Buffer.from(s.keyEnc.slice(6), 'base64').toString() : safeStorage.decryptString(Buffer.from(s.keyEnc, 'base64')); } catch { return ''; } };
const AI = require('./ai');
const { NoteGPT } = require('./notegpt');
const ng = new NoteGPT(() => readJson('settings.json', {}));
ipcMain.handle('ng:rewrite', async (e, { text }) => {
  const s = readJson('settings.json', {}); if (!s.ngConsent) return { ok: false, error: 'Turn on NoteGPT rewriting in Settings first.' };
  try { return { ok: true, text: await ng.rewrite(String(text).slice(0, 15000)) }; } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('ng:status', async () => ({ signedIn: await ng.signedIn() }));
ipcMain.handle('ng:connect', async () => { await ng.connect(sel => { const s = readJson('settings.json', {}); s.ngOutSel = sel; writeJson('settings.json', s); win && win.webContents.send('ng:picked'); }); return { ok: true }; });
const embedded = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'embedded.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; } })();
const orKeyOf = s => dec(s.orKeyEnc) || embedded.orKey || '', orModelOf = s => s.orModel || embedded.orModel || require('./ai').DEFAULT_MODEL;
ipcMain.handle('ai:models', async () => { try { return { ok: true, models: await AI.listModels() }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('ai:rewrite', async (e, { text, n }) => {
  const s = readJson('settings.json', {});
  if (!s.aiConsent) return { ok: false, error: 'Turn on AI rewriting in Settings first.' };
  const key = orKeyOf(s); if (!key) return { ok: false, error: 'Add your OpenRouter key in Settings.' };
  if (!orModelOf(s)) return { ok: false, error: 'Pick a model in Settings.' };
  try { return { ok: true, texts: await AI.rewrite(key, await AI.resolveModel(orModelOf(s)), String(text).slice(0, 12000), Math.min(Math.max(+n || 1, 1), 4), s.styleSample || '') }; } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('recent:get', () => readJson('recent.json', []).filter(r => fs.existsSync(r.path)));
ipcMain.handle('recent:add', (e, r) => { const l = [r, ...readJson('recent.json', []).filter(x => x.path !== r.path)].slice(0, 8); writeJson('recent.json', l); });

// ------------------------------------------------------------------------------- checker
ipcMain.handle('check:plan', (e, { provider, paras }) => checker.plan(provider, paras, provider === 'openrouter' ? orModelOf(readJson('settings.json', {})) : ''));
ipcMain.handle('check:run', async (e, { provider, paras }) => {
  abort = new AbortController();
  try { return { ok: true, result: await (() => { const s = readJson('settings.json', {}); return (async () => { const model = provider === 'openrouter' ? await AI.resolveModel(orModelOf(s)) : ''; return checker.run(provider, provider === 'openrouter' ? orKeyOf(s) : getKey(), paras, p => e.sender.send('check:progress', p), abort.signal, model); })(); })() }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('check:cancel', () => abort && abort.abort());

// -------------------------------------------------------------------------------- updates
// Installed (NSIS) copies update through electron-updater. The portable Humanizer.exe has no installer to run, so it
// swaps itself: download the new exe, verify its SHA-256 against SHA256SUMS.txt, rename-and-replace, relaunch.
const REPO = 'SamuelBempah/Humanizer-Windows', PORTABLE = process.env.PORTABLE_EXECUTABLE_FILE || null;
const send = (c, d) => win && !win.isDestroyed() && win.webContents.send(c, d);
const vt = v => String(v).match(/\d+/g).slice(0, 3).map(Number);
const newer = (a, b) => { const x = vt(a), y = vt(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
let updater = null, portableRel = null;

async function portableCheck(silent) {
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Humanizer' } });
    if (!r.ok) throw new Error('release lookup ' + r.status);
    const j = await r.json();
    if (!newer(j.tag_name, app.getVersion())) { if (!silent) send('update:none'); return false; }
    portableRel = j; send('update:available', { version: j.tag_name.replace(/^v/, ''), notes: (j.body || '').slice(0, 400) }); return true;
  } catch (e) { if (!silent) send('update:error', 'Couldn’t reach the update server.'); return false; }
}
async function portableDownload() {
  const crypto = require('crypto'), name = path.basename(PORTABLE), assets = Object.fromEntries((portableRel.assets || []).map(a => [a.name.toLowerCase(), a]));
  const a = assets[name.toLowerCase()], sums = assets['sha256sums.txt'];
  if (!a || !sums) return send('update:error', `This release has no verified build of ${name}.`);
  const want = ((await (await fetch(sums.browser_download_url)).text()).split(/\r?\n/).map(l => l.trim().split(/\s+/)).find(p => (p[1] || '').toLowerCase() === name.toLowerCase()) || [])[0];
  if (!want) return send('update:error', 'No checksum was published for this file - refusing to update.');
  const tmp = PORTABLE + '.new', h = crypto.createHash('sha256'), out = fs.createWriteStream(tmp);
  const r = await fetch(a.browser_download_url), total = +r.headers.get('content-length') || a.size; let got = 0;
  for await (const chunk of r.body) { out.write(chunk); h.update(chunk); got += chunk.length; send('update:progress', { percent: got / total * 100 }); }
  await new Promise(res => out.end(res));
  if (h.digest('hex').toLowerCase() !== want.toLowerCase()) { fs.rmSync(tmp, { force: true }); return send('update:error', 'Checksum mismatch - update discarded.'); }
  fs.rmSync(PORTABLE + '.old', { force: true }); fs.renameSync(PORTABLE, PORTABLE + '.old'); fs.renameSync(tmp, PORTABLE);
  send('update:ready', { version: portableRel.tag_name.replace(/^v/, '') });
}
function setupUpdater() {
  if (PORTABLE) { try { fs.rmSync(PORTABLE + '.old', { force: true }); } catch {} setTimeout(() => portableCheck(true), 4000); return; }
  if (!app.isPackaged) return;
  try {
    ({ autoUpdater: updater } = require('electron-updater'));
    updater.autoDownload = false; updater.autoInstallOnAppQuit = true;
    updater.on('update-available', i => send('update:available', { version: i.version, notes: typeof i.releaseNotes === 'string' ? i.releaseNotes.replace(/<[^>]+>/g, '') : '' }));
    updater.on('update-not-available', () => send('update:none'));
    updater.on('download-progress', p => send('update:progress', { percent: p.percent, bps: p.bytesPerSecond }));
    updater.on('update-downloaded', i => send('update:ready', { version: i.version }));
    updater.on('error', e => send('update:error', String(e && e.message || e)));
    setTimeout(() => updater.checkForUpdates().catch(() => {}), 4000);
  } catch (e) { console.error('updater', e); }
}
ipcMain.handle('update:check', () => PORTABLE ? portableCheck(false) : updater ? updater.checkForUpdates().then(() => true).catch(() => false) : false);
ipcMain.handle('update:download', () => PORTABLE ? portableDownload().catch(e => send('update:error', e.message)) : updater && updater.downloadUpdate());
ipcMain.handle('update:install', () => {
  if (PORTABLE) { require('child_process').spawn(PORTABLE, [], { detached: true, stdio: 'ignore', env: { ...process.env } }).unref(); app.exit(0); }
  else updater && updater.quitAndInstall(false, true);
});
ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, packaged: app.isPackaged || !!PORTABLE, soffice: !!findSoffice() }));
ipcMain.on('window:theme', (e, { bg, fg }) => { try { win.setTitleBarOverlay({ color: bg, symbolColor: fg, height: 44 }); win.setBackgroundColor(bg); } catch {} });

// ----------------------------------------------------------------------------- self test
async function selfTest() {                                           // HZ_SELFTEST=1 HZ_OPEN=file HZ_STEPS="js;;shot:name;;js" HZ_SHOTDIR=dir
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const dir = process.env.HZ_SHOTDIR || os.tmpdir();
  try {
    if (process.env.HZ_OPEN) { allowed.add(process.env.HZ_OPEN); await win.webContents.executeJavaScript(`window.__open(${JSON.stringify(process.env.HZ_OPEN)})`); await sleep(2500); }
    for (const step of (process.env.HZ_STEPS || '').split(';;').filter(Boolean)) {
      if (step.startsWith('shot:')) { const img = await win.webContents.capturePage(); fs.writeFileSync(path.join(dir, step.slice(5) + '.png'), img.toPNG()); }
      else { const r = await win.webContents.executeJavaScript(step); if (r !== undefined) console.log('STEP>', JSON.stringify(r)); await sleep(1500); }
    }
    console.log('SELFTEST_OK');
  } catch (e) { console.log('SELFTEST_FAIL', e.message); }
  app.exit(0);
}

app.commandLine.appendSwitch('enable-gpu-rasterization'); app.commandLine.appendSwitch('enable-zero-copy'); app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.setAppUserModelId('com.samuelbempah.humanizer');
app.whenReady().then(() => {
  protocol.handle('app', req => {                                      // serves ./renderer, nothing else
    const u = new URL(req.url); let p = decodeURIComponent(u.pathname); if (p === '/' || !p) p = '/index.html';
    const root = path.join(__dirname, 'renderer'), full = path.normalize(path.join(root, p));
    if (!full.startsWith(root)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(full).toString());
  });
  checker = new Checker(userDir());
  createSplash(); createMain(); setupUpdater();
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
