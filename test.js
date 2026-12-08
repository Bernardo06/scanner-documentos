const assert = require('assert');
const fs = require('fs');
const { buildPdf } = require('./lib.js');

// Papel inclinado (perspectiva) sobre fundo escuro: acha os cantos e o recorte sai sem cenário.
const { findQuad, solveHomography, warpPixels } = require('./lib.js');
const W = 240, Hh = 180, g = new Uint8Array(W * Hh).fill(40);
const P = [[50, 30], [190, 45], [180, 150], [40, 135]];              // cantos verdadeiros (px)
const side = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++)
  if ([0, 1, 2, 3].every(i => side(P[i], P[(i + 1) % 4], [x + .5, y + .5]) >= 0)) g[y * W + x] = 210;
const q = findQuad(g, W, Hh);
assert(q, 'achou o papel');
q.forEach(([x, y], i) => assert(Math.hypot(x * W - P[i][0], y * Hh - P[i][1]) < 5, 'canto ' + i));
// warp: RGBA do mesmo cenário; cada borda da saída tem que ser 100% papel.
const rgba = new Uint8ClampedArray(W * Hh * 4);
for (let i = 0; i < g.length; i++) rgba.set([g[i], g[i], g[i], 255], i * 4);
const dw = 140, dh = 100;
const out = warpPixels(rgba, W, Hh, solveHomography([[0, 0], [dw, 0], [dw, dh], [0, dh]], q.map(([x, y]) => [x * W, y * Hh])), dw, dh);
let edgeMin = 255;
for (let x = 0; x < dw; x++) edgeMin = Math.min(edgeMin, out[x * 4], out[((dh - 1) * dw + x) * 4]);
for (let y = 0; y < dh; y++) edgeMin = Math.min(edgeMin, out[y * dw * 4], out[(y * dw + dw - 1) * 4]);
assert(edgeMin > 190, 'borda do recorte sem fundo escuro: ' + edgeMin);

// Sem papel (tudo escuro) ou papel que já enche a foto: não corta.
assert(findQuad(new Uint8Array(W * Hh).fill(30), W, Hh) === null, 'sem papel');
assert(findQuad(new Uint8Array(W * Hh).fill(200), W, Hh) === null, 'papel enche a foto');

// localMax: um pixel escuro no meio de fundo claro some; o claro se espalha.
const lg = new Uint8Array(25).fill(200); lg[12] = 10;
assert(require('./lib.js').localMax(lg, 5, 5, 1).every(v => v === 200), 'localMax ignora tinta');

// PDF: 2 páginas com "JPEG" falso; estrutura e offsets do xref.
const pdf = buildPdf([{ jpeg: new Uint8Array([1, 2, 3]), w: 10, h: 20 }, { jpeg: new Uint8Array([4, 5]), w: 30, h: 10 }]);
const s = Buffer.from(pdf).toString('latin1');
assert(s.startsWith('%PDF-1.4') && s.endsWith('%%EOF'));
assert(s.includes('/Count 2'));
const xr = +s.match(/startxref\n(\d+)/)[1];
assert(s.slice(xr, xr + 4) === 'xref', 'startxref aponta para xref');
const offs = [...s.slice(xr).matchAll(/(\d{10}) 00000 n/g)].map(m => +m[1]);
offs.forEach((o, i) => assert(s.slice(o).startsWith(`${i + 1} 0 obj`), 'offset do objeto ' + (i + 1)));
fs.writeFileSync(process.argv[2] || 'test-out.pdf', pdf);
console.log('ok');
