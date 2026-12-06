// Edits Office files at the XML level so everything we don't touch keeps its exact formatting.
// docx: text replace + real Word highlights + comments.  pptx / xlsx: text replace.
const JSZip = () => globalThis.JSZip;
const NS = {
  w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  s: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
};
const norm = s => s.replace(/\s+/g, ' ').trim();
const parse = x => new DOMParser().parseFromString(x, 'application/xml');
const ser = d => new XMLSerializer().serializeToString(d);
const kids = (el, ns, name) => [...el.getElementsByTagNameNS(ns, name)];

/** Index nodes by normalized text so each block finds "its" paragraph, first-unused-first. */
function indexBy(nodes, textOf) {
  const map = new Map();
  for (const n of nodes) { const t = norm(textOf(n)); if (!t) continue; (map.get(t) || map.set(t, []).get(t)).push(n); }
  return map;
}
const take = (map, text) => { const q = map.get(norm(text)); return q && q.length ? q.shift() : null; };

function setRunsText(runs, tag, ns, text, removeEmptyRuns) {
  // The run with the most text carries the new text, so its styling (not a short bold label's) wins.
  const withT = runs.map(r => ({ r, ts: [...r.childNodes].filter(n => n.localName === tag && n.namespaceURI === ns) }))
    .filter(x => x.ts.length);
  if (!withT.length) return false;
  const len = x => x.ts.reduce((n, t) => n + t.textContent.length, 0);
  const carrier = withT.reduce((m, x) => (len(x) > len(m) ? x : m));
  for (const x of withT) {
    if (x === carrier) {
      x.ts.slice(1).forEach(t => x.r.removeChild(t));
      x.ts[0].textContent = text; x.ts[0].setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    } else if (removeEmptyRuns) x.r.parentNode.removeChild(x.r);
    else x.ts.forEach(t => x.r.removeChild(t));
  }
  return true;
}

// ------------------------------------------------------------------ docx
const RPR_AFTER_HIGHLIGHT = ['u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath'];
const COLORS = { high: 'red', mid: 'yellow' };

function highlightRun(doc, run, color) {
  let rPr = [...run.childNodes].find(n => n.localName === 'rPr');
  if (!rPr) { rPr = doc.createElementNS(NS.w, 'w:rPr'); run.insertBefore(rPr, run.firstChild); }
  [...rPr.childNodes].filter(n => n.localName === 'highlight').forEach(n => rPr.removeChild(n));
  const h = doc.createElementNS(NS.w, 'w:highlight'); h.setAttributeNS(NS.w, 'w:val', color);
  const later = [...rPr.childNodes].find(n => RPR_AFTER_HIGHLIGHT.includes(n.localName));
  later ? rPr.insertBefore(h, later) : rPr.appendChild(h);
}

/**
 * items: [{orig, text?, flag?: 'high'|'mid', note?}]
 *  - text   : replacement paragraph text (when it differs from orig)
 *  - flag   : paint the paragraph's runs with a Word highlight
 *  - note   : attach a Word comment (rank / score) to the paragraph
 */
export async function patchDocx(bytes, items) {
  const zip = await JSZip().loadAsync(bytes);
  const doc = parse(await zip.file('word/document.xml').async('string'));
  const paras = kids(doc, NS.w, 'p');
  const textOf = p => kids(p, NS.w, 't').map(t => t.textContent).join('');
  const map = indexBy(paras, textOf);
  const missing = []; let matched = 0; let cid = await nextCommentId(zip); const comments = [];
  for (const it of items) {
    const p = take(map, it.orig); if (!p) { missing.push(it.orig); continue; }
    matched++;
    const runs = kids(p, NS.w, 'r').filter(r => kids(r, NS.w, 't').length);
    if (it.text != null && norm(it.text) !== norm(it.orig)) setRunsText(runs, 't', NS.w, it.text, false);
    const live = kids(p, NS.w, 'r').filter(r => kids(r, NS.w, 't').length);
    if (it.flag) live.forEach(r => highlightRun(doc, r, COLORS[it.flag]));
    if (it.note && live.length) {
      const id = cid++; comments.push({ id, note: it.note });
      const start = doc.createElementNS(NS.w, 'w:commentRangeStart'); start.setAttributeNS(NS.w, 'w:id', id);
      const end = doc.createElementNS(NS.w, 'w:commentRangeEnd'); end.setAttributeNS(NS.w, 'w:id', id);
      const ref = doc.createElementNS(NS.w, 'w:r'), cr = doc.createElementNS(NS.w, 'w:commentReference');
      cr.setAttributeNS(NS.w, 'w:id', id); ref.appendChild(cr);
      const pPr = [...p.childNodes].find(n => n.localName === 'pPr');
      p.insertBefore(start, pPr ? pPr.nextSibling : p.firstChild); p.appendChild(end); p.appendChild(ref);
    }
  }
  zip.file('word/document.xml', ser(doc));
  if (comments.length) await addComments(zip, comments);
  return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), matched, missing };
}

async function nextCommentId(zip) {
  const f = zip.file('word/comments.xml'); if (!f) return 0;
  const d = parse(await f.async('string'));
  return Math.max(-1, ...kids(d, NS.w, 'comment').map(c => +c.getAttributeNS(NS.w, 'id'))) + 1;
}

async function addComments(zip, comments) {
  const existing = zip.file('word/comments.xml');
  const cdoc = existing ? parse(await existing.async('string'))
    : parse(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${NS.w}"/>`);
  const root = cdoc.documentElement, date = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  for (const c of comments) {
    const el = cdoc.createElementNS(NS.w, 'w:comment');
    el.setAttributeNS(NS.w, 'w:id', c.id); el.setAttributeNS(NS.w, 'w:author', 'Humanizer');
    el.setAttributeNS(NS.w, 'w:initials', 'HZ'); el.setAttributeNS(NS.w, 'w:date', date);
    const p = cdoc.createElementNS(NS.w, 'w:p'), r = cdoc.createElementNS(NS.w, 'w:r'), t = cdoc.createElementNS(NS.w, 'w:t');
    t.textContent = c.note; r.appendChild(t); p.appendChild(r); el.appendChild(p); root.appendChild(el);
  }
  zip.file('word/comments.xml', ser(cdoc));
  const ct = parse(await zip.file('[Content_Types].xml').async('string'));
  if (!kids(ct, ct.documentElement.namespaceURI, 'Override').some(o => o.getAttribute('PartName') === '/word/comments.xml')) {
    const o = ct.createElementNS(ct.documentElement.namespaceURI, 'Override');
    o.setAttribute('PartName', '/word/comments.xml');
    o.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml');
    ct.documentElement.appendChild(o); zip.file('[Content_Types].xml', ser(ct));
  }
  const relsPath = 'word/_rels/document.xml.rels', rels = parse(await zip.file(relsPath).async('string'));
  const T = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
  if (!kids(rels, rels.documentElement.namespaceURI, 'Relationship').some(r => r.getAttribute('Type') === T)) {
    const r = rels.createElementNS(rels.documentElement.namespaceURI, 'Relationship');
    r.setAttribute('Id', 'rIdHumanizerComments'); r.setAttribute('Type', T); r.setAttribute('Target', 'comments.xml');
    rels.documentElement.appendChild(r); zip.file(relsPath, ser(rels));
  }
}

// ------------------------------------------------------------------ pptx
export async function patchPptx(bytes, items) {
  const zip = await JSZip().loadAsync(bytes);
  const slides = Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((x, y) => parseInt(x.match(/\d+/)) - parseInt(y.match(/\d+/)));
  const docs = {}, all = [];
  for (const n of slides) { docs[n] = parse(await zip.file(n).async('string')); all.push(...kids(docs[n], NS.a, 'p')); }
  const map = indexBy(all, p => kids(p, NS.a, 't').map(t => t.textContent).join(''));
  const missing = []; let matched = 0;
  for (const it of items) {
    const p = take(map, it.orig); if (!p) { missing.push(it.orig); continue; }
    matched++;
    if (it.text != null && norm(it.text) !== norm(it.orig))
      setRunsText(kids(p, NS.a, 'r'), 't', NS.a, it.text, true);
  }
  for (const n of slides) zip.file(n, ser(docs[n]));
  return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), matched, missing };
}

// ------------------------------------------------------------------ xlsx (shared strings only; formatting untouched)
export async function patchXlsx(bytes, items) {
  const zip = await JSZip().loadAsync(bytes);
  // Text lives either in the shared-strings table (Excel) or inline in each sheet (openpyxl and others).
  const parts = Object.keys(zip.files).filter(n => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const docs = {}, nodes = [];
  for (const n of parts) {
    docs[n] = parse(await zip.file(n).async('string'));
    nodes.push(...kids(docs[n], NS.s, n.endsWith('sharedStrings.xml') ? 'si' : 'is'));
  }
  const map = indexBy(nodes, si => kids(si, NS.s, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join(''));
  const missing = []; let matched = 0;
  for (const it of items) {
    const si = take(map, it.orig); if (!si) { missing.push(it.orig); continue; }
    matched++;
    if (it.text != null && norm(it.text) !== norm(it.orig)) {
      const doc = si.ownerDocument;
      [...si.childNodes].filter(n => n.localName === 'r' || n.localName === 't').forEach(n => si.removeChild(n));
      const t = doc.createElementNS(NS.s, 't'); t.textContent = it.text; t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      si.insertBefore(t, si.firstChild);
    }
  }
  for (const n of parts) zip.file(n, ser(docs[n]));
  return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), matched, missing };
}

// ------------------------------------------------------------------ build a fresh docx (PDF / text exports)
const esc = s => s.replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
export async function makeDocx(paras) {
  const zip = new (JSZip())();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const body = paras.map(p => {
    const t = typeof p === 'string' ? { text: p } : p;
    const rpr = t.flag ? `<w:rPr><w:highlight w:val="${COLORS[t.flag]}"/></w:rPr>` : '';
    return `<w:p><w:r>${rpr}<w:t xml:space="preserve">${esc(t.text)}</w:t></w:r></w:p>`;
  }).join('');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${NS.w}"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
