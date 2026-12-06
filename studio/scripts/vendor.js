// Copies the viewer libraries + fonts out of node_modules into renderer/vendor (no bundler needed).
const fs = require('fs'), path = require('path');
const nm = p => path.join(__dirname, '..', 'node_modules', p), out = path.join(__dirname, '..', 'renderer', 'vendor');
fs.mkdirSync(out, { recursive: true });
const files = {
  'docx-preview.min.js': 'docx-preview/dist/docx-preview.min.js',
  'jszip.min.js': 'jszip/dist/jszip.min.js',
  'pptx-preview.umd.js': 'pptx-preview/dist/pptx-preview.umd.js',
  'xlsx.full.min.js': 'xlsx/dist/xlsx.full.min.js',
  'pdf.min.mjs': 'pdfjs-dist/build/pdf.min.mjs',
  'pdf.worker.min.mjs': 'pdfjs-dist/build/pdf.worker.min.mjs',
  'dm-sans.woff2': '@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2',
  'fraunces.woff2': '@fontsource-variable/fraunces/files/fraunces-latin-wght-normal.woff2',
  'fraunces-italic.woff2': '@fontsource-variable/fraunces/files/fraunces-latin-wght-italic.woff2',
};
for (const [dst, src] of Object.entries(files)) fs.copyFileSync(nm(src), path.join(out, dst));
console.log('vendored', Object.keys(files).length, 'files');
