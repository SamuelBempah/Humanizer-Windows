// Opens a file the way it really looks (not extracted text) and exposes its paragraphs as "blocks"
// the UI can highlight. Every viewer returns:
//   { kind, name, editable, blocks:[{orig, text, el}], save(edits), exportReview(items) }
import { patchDocx, patchPptx, patchXlsx, makeDocx } from './ooxml.js';

const g = globalThis;
const norm = s => s.replace(/\s+/g, ' ').trim();
const dec = b => new TextDecoder('utf-8').decode(b);
export const EXT = {
  docx: 'docx', docm: 'docx', pptx: 'pptx', xlsx: 'xlsx', xlsm: 'xlsx', pdf: 'pdf', txt: 'txt', md: 'txt', markdown: 'txt',
  html: 'html', htm: 'html',
};
export const NEEDS_CONVERT = { doc: 'docx', rtf: 'docx', odt: 'docx', ppt: 'pptx', odp: 'pptx', xls: 'xlsx', ods: 'xlsx' };

/** Replace the visible text of a DOM block, keeping the first run's styling. */
export function setBlockText(el, text) {
  const spans = [...el.querySelectorAll(':scope > span, :scope > a')].filter(s => s.textContent.trim());
  if (!spans.length) { el.textContent = text; return; }
  const carrier = spans.reduce((m, s) => (s.textContent.length > m.textContent.length ? s : m));
  spans.forEach(s => (s.textContent = s === carrier ? text : ''));
}

const byteCopy = b => (b instanceof Uint8Array ? b : new Uint8Array(b)).slice();

// ------------------------------------------------------------------ DOCX
async function openDocx(name, bytes, host) {
  const styles = document.createElement('div'), wrap = document.createElement('div');
  wrap.className = 'docx-host'; host.append(styles, wrap);
  await g.docx.renderAsync(byteCopy(bytes).buffer, wrap, styles, {
    className: 'docx', inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true,
    renderHeaders: true, renderFooters: true, renderFootnotes: true, experimental: true,
  });
  const els = [...wrap.querySelectorAll('section.docx > article p, section.docx > article li')].filter(p => norm(p.textContent));
  const blocks = els.map(el => ({ orig: norm(el.textContent), text: norm(el.textContent), el }));
  const patch = items => patchDocx(bytes, items);
  return {
    kind: 'docx', name, editable: true, blocks, ext: 'docx',
    save: edits => patch(edits), exportReview: items => patch(items),
  };
}

// ------------------------------------------------------------------ PPTX
async function openPptx(name, bytes, host) {
  const box = document.createElement('div'); box.className = 'pptx-host'; host.append(box);
  const w = Math.min(host.clientWidth - 48, 1000) || 900;
  const pv = g.pptxPreview.init(box, { width: w, height: Math.round(w * 9 / 16), mode: 'list' });
  await pv.preview(byteCopy(bytes).buffer);
  const leaf = [...box.querySelectorAll('p')].filter(p => norm(p.textContent));
  const blocks = leaf.map(el => ({ orig: norm(el.textContent), text: norm(el.textContent), el }));
  return {
    kind: 'pptx', name, editable: true, blocks, ext: 'pptx',
    save: edits => patchPptx(bytes, edits),
    exportReview: async items => ({ bytes: await makeDocx(items.map(i => ({ text: i.text ?? i.orig, flag: i.flag }))), ext: 'docx', matched: items.length, missing: [] }),
  };
}

// ------------------------------------------------------------------ XLSX / CSV
async function openXlsx(name, bytes, host) {
  const wb = g.XLSX.read(byteCopy(bytes), { type: 'array' });
  const box = document.createElement('div'); box.className = 'sheet-host'; host.append(box);
  const blocks = [];
  for (const sn of wb.SheetNames) {
    const h = document.createElement('h3'); h.textContent = sn; box.append(h);
    const t = document.createElement('div'); t.innerHTML = g.XLSX.utils.sheet_to_html(wb.Sheets[sn], { editable: false });
    t.querySelectorAll('script').forEach(s => s.remove()); box.append(t);
    t.querySelectorAll('td').forEach(td => { const x = norm(td.textContent); if (x.split(' ').length >= 8) blocks.push({ orig: x, text: x, el: td }); });
  }
  return {
    kind: 'xlsx', name, editable: true, blocks, ext: 'xlsx',
    save: edits => patchXlsx(bytes, edits),
    exportReview: async items => ({ bytes: await makeDocx(items.map(i => ({ text: i.text ?? i.orig, flag: i.flag }))), ext: 'docx', matched: items.length, missing: [] }),
  };
}

// ------------------------------------------------------------------ TXT / MD / CSV
function openText(name, bytes, host) {
  const src = dec(bytes), box = document.createElement('div'); box.className = 'text-host'; host.append(box);
  const parts = src.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean), blocks = [];
  for (const raw of parts) {
    const heading = raw.match(/^(#{1,6})\s+(.*)$/s);
    const el = document.createElement(heading ? 'h' + heading[1].length : 'p');
    el.textContent = heading ? heading[2] : raw; box.append(el);
    blocks.push({ orig: norm(el.textContent), raw, text: norm(el.textContent), el });
  }
  const apply = edits => {
    let out = src, matched = 0; const missing = [];
    for (const e of edits) {
      const b = blocks.find(x => x.orig === norm(e.orig)); const raw = b ? b.raw : null;
      if (raw && out.includes(raw)) { matched++; if (e.text != null && norm(e.text) !== norm(e.orig)) out = out.replace(raw, () => (raw.startsWith('#') ? raw.match(/^#+\s+/)[0] : '') + e.text); }
      else missing.push(e.orig);
    }
    return { bytes: new TextEncoder().encode(out), matched, missing };
  };
  return {
    kind: 'txt', name, editable: true, blocks, ext: name.split('.').pop(), save: async e => apply(e),
    exportReview: async items => ({ bytes: await makeDocx(items.map(i => ({ text: i.text ?? i.orig, flag: i.flag }))), ext: 'docx', matched: items.length, missing: [] }),
  };
}

// ------------------------------------------------------------------ HTML (rendered in an isolated shadow root)
function openHtml(name, bytes, host) {
  const html = dec(bytes), srcDoc = new DOMParser().parseFromString(html, 'text/html');
  const view = new DOMParser().parseFromString(html, 'text/html');
  view.querySelectorAll('script,iframe,object,embed,link,base,meta').forEach(n => n.remove());
  view.querySelectorAll('*').forEach(n => [...n.attributes].forEach(a => { if (/^on/i.test(a.name) || /^javascript:/i.test(a.value)) n.removeAttribute(a.name); }));
  const holder = document.createElement('div'); holder.className = 'html-host'; host.append(holder);
  const root = holder.attachShadow({ mode: 'open' });
  const body = document.createElement('div'); body.innerHTML = view.body.innerHTML;
  view.querySelectorAll('style').forEach(s => root.append(s.cloneNode(true)));
  root.append(body);
  const leaf = [...body.querySelectorAll('p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,dd,dt')].filter(e => norm(e.textContent) && !e.querySelector('p,li,td,th,blockquote,div'));
  const blocks = leaf.map(el => ({ orig: norm(el.textContent), text: norm(el.textContent), el }));
  const apply = async edits => {
    const pool = [...srcDoc.body.querySelectorAll('p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,dd,dt')].filter(e => !e.querySelector('p,li,td,th,blockquote,div'));
    let matched = 0; const missing = [];
    for (const e of edits) {
      const i = pool.findIndex(x => norm(x.textContent) === norm(e.orig));
      if (i < 0) { missing.push(e.orig); continue; }
      matched++; if (e.text != null && norm(e.text) !== norm(e.orig)) pool[i].textContent = e.text; pool.splice(i, 1);
    }
    return { bytes: new TextEncoder().encode('<!DOCTYPE html>\n' + srcDoc.documentElement.outerHTML), matched, missing };
  };
  return Promise.resolve({
    kind: 'html', name, editable: true, blocks, ext: 'html', shadow: root, save: apply,
    exportReview: async items => ({ bytes: await makeDocx(items.map(i => ({ text: i.text ?? i.orig, flag: i.flag }))), ext: 'docx', matched: items.length, missing: [] }),
  });
}

// ------------------------------------------------------------------ PDF (real page rendering + paragraph overlays)
async function openPdf(name, bytes, host) {
  const pdfjs = await import('./vendor/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
  const pdf = await pdfjs.getDocument({ data: byteCopy(bytes) }).promise;
  const box = document.createElement('div'); box.className = 'pdf-host'; host.append(box);
  const avail = Math.max(host.clientWidth - 64, 480), blocks = [], dpr = Math.min(window.devicePixelRatio || 1, 2);
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n), base = page.getViewport({ scale: 1 });
    const scale = Math.min(avail / base.width, 2), vp = page.getViewport({ scale });
    const pg = document.createElement('div'); pg.className = 'pdf-page'; pg.style.width = vp.width + 'px'; pg.style.height = vp.height + 'px';
    const canvas = document.createElement('canvas'); canvas.width = Math.floor(vp.width * dpr); canvas.height = Math.floor(vp.height * dpr);
    canvas.style.width = vp.width + 'px'; canvas.style.height = vp.height + 'px';
    const ov = document.createElement('div'); ov.className = 'pdf-overlay'; pg.append(canvas, ov); box.append(pg);
    await page.render({ canvas, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined }).promise;
    const tc = await page.getTextContent();
    for (const para of pdfParagraphs(tc.items, vp)) {
      const el = document.createElement('div'); el.className = 'pdf-para';
      Object.assign(el.style, { left: para.x + 'px', top: para.y + 'px', width: para.w + 'px', height: para.h + 'px' });
      ov.append(el); blocks.push({ orig: norm(para.text), text: norm(para.text), el, page: n });
    }
  }
  return {
    kind: 'pdf', name, editable: false, blocks, ext: 'docx', pages: pdf.numPages,
    save: async items => ({ bytes: await makeDocx(items.map(i => i.text ?? i.orig)), ext: 'docx', matched: items.length, missing: [] }),
    exportReview: async items => ({ bytes: await makeDocx(items.map(i => ({ text: i.text ?? i.orig, flag: i.flag }))), ext: 'docx', matched: items.length, missing: [] }),
  };
}

/** Group pdf.js text items into paragraphs: lines by baseline, paragraphs by line spacing / size change. */
export function pdfParagraphs(items, vp) {
  const its = items.filter(i => i.str && i.str.trim()).map(i => {
    const [x, y] = vp.convertToViewportPoint(i.transform[4], i.transform[5]);
    const h = Math.hypot(i.transform[2], i.transform[3]) * vp.scale; return { s: i.str, x, y, w: i.width * vp.scale, h: h || 8 };
  });
  its.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const it of its) {
    const L = lines.find(l => Math.abs(l.y - it.y) < Math.max(2, it.h * 0.45));
    L ? L.items.push(it) : lines.push({ y: it.y, items: [it] });
  }
  lines.sort((a, b) => a.y - b.y);
  for (const L of lines) {
    L.items.sort((a, b) => a.x - b.x);
    L.text = L.items.map((it, i) => (i && it.x - (L.items[i - 1].x + L.items[i - 1].w) > it.h * 0.2 ? ' ' : '') + it.s).join('');
    L.x = Math.min(...L.items.map(i => i.x)); L.x2 = Math.max(...L.items.map(i => i.x + i.w));
    L.h = Math.max(...L.items.map(i => i.h)); L.top = L.y - L.h;
  }
  const out = []; let cur = null;
  for (const L of lines) {
    if (cur) {
      const gap = L.y - cur.lastY, jump = gap > Math.max(cur.lh, L.h) * 1.55 || gap < 0 || Math.abs(L.h - cur.lh) > cur.lh * 0.18;
      const colBreak = L.x > cur.x2 + 40 || L.x2 < cur.x - 40;
      if (jump || colBreak) { out.push(cur); cur = null; }
    }
    if (!cur) cur = { text: L.text, x: L.x, x2: L.x2, top: L.top, bottom: L.y + L.h * 0.25, lastY: L.y, lh: L.h };
    else {
      cur.text = cur.text.endsWith('-') ? cur.text.slice(0, -1) + L.text : cur.text + ' ' + L.text;
      cur.x = Math.min(cur.x, L.x); cur.x2 = Math.max(cur.x2, L.x2); cur.bottom = L.y + L.h * 0.25; cur.lastY = L.y;
    }
  }
  if (cur) out.push(cur);
  return out.map(p => ({ text: p.text, x: p.x - 4, y: p.top - 2, w: p.x2 - p.x + 8, h: p.bottom - p.top + 4 }));
}

// ------------------------------------------------------------------ entry point
export async function openDocument(name, bytes, host) {
  const ext = name.split('.').pop().toLowerCase();
  const kind = EXT[ext];
  if (!kind) throw new Error(`.${ext} files can't be opened yet.`);
  host.replaceChildren();
  if (kind === 'docx') return openDocx(name, bytes, host);
  if (kind === 'pdf') return openPdf(name, bytes, host);
  if (kind === 'pptx') return openPptx(name, bytes, host);
  if (kind === 'xlsx') return openXlsx(name, bytes, host);
  if (kind === 'html') return openHtml(name, bytes, host);
  return openText(name, bytes, host);
}
