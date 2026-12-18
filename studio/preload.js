const { contextBridge, ipcRenderer, webUtils } = require('electron');
const inv = (c, a) => ipcRenderer.invoke(c, a);
const on = (c, f) => { const h = (_, d) => f(d); ipcRenderer.on(c, h); return () => ipcRenderer.removeListener(c, h); };
contextBridge.exposeInMainWorld('hz', {
  openDialog: () => inv('file:open'), openPath: p => inv('file:openPath', p), pathFor: f => webUtils.getPathForFile(f),
  save: a => inv('file:save', a), saveTemp: a => inv('file:saveTemp', a), launch: p => inv('file:launch', p), reveal: p => inv('file:reveal', p),
  convert: a => inv('file:convert', a),
  settings: { get: () => inv('settings:get'), set: a => inv('settings:set', a) },
  ng: { onPicked: cb => ipcRenderer.on('ng:picked', cb), rewrite: a => inv('ng:rewrite', a), status: () => inv('ng:status'), connect: () => inv('ng:connect') },
  ai: { models: () => inv('ai:models'), rewrite: a => inv('ai:rewrite', a) },
  recent: { get: () => inv('recent:get'), add: r => inv('recent:add', r) },
  check: { plan: a => inv('check:plan', a), run: a => inv('check:run', a), cancel: () => inv('check:cancel'), onProgress: f => on('check:progress', f) },
  update: { check: () => inv('update:check'), download: () => inv('update:download'), install: () => inv('update:install'),
    on: (f) => ['available', 'none', 'progress', 'ready', 'error'].forEach(k => on('update:' + k, d => f(k, d))) },
  info: () => inv('app:info'), theme: a => ipcRenderer.send('window:theme', a), ready: () => ipcRenderer.send('renderer:ready'),
});
