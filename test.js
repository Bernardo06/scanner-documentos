const assert = require('assert');
const fs = require('fs');
const { buildPdf } = require('./lib.js');

// Cena sintética: papel (quadrilátero P) sobre mesa, com luz em degradê, ruído e "texto" (retângulos escuros).
const { findQuad, solveHomography, warpPixels } = require('./lib.js');
const W = 240, Hh = 180;
const side = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
function scene(P, table, paper, shade, text) {
  const px = new Uint8ClampedArray(W * Hh * 4);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const inside = [0, 1, 2, 3].every(i => side(P[i], P[(i + 1) % 4], [x + .5, y + .5]) >= 0);
    const c = inside ? paper : table, f = shade ? 1 - 0.3 * x / W : 1, nz = ((x * 7 + y * 13) % 9) - 4;
    const dark = inside && text && (y % 9 < 3) && x % 30 < 22;
    for (let k = 0; k < 3; k++) px[(y * W + x) * 4 + k] = (dark ? 30 : c[k] * f) + nz;
    px[(y * W + x) * 4 + 3] = 255;
  }
  return px;
}
function check(name, P, table, paper, shade, text) {
  const px = scene(P, table, paper, shade, text);
  const q = findQuad(px, W, Hh);
  assert(q, name + ': achou o papel');
  q.forEach(([x, y], i) => assert(Math.hypot(x * W - P[i][0], y * Hh - P[i][1]) < 7, name + ': canto ' + i + ' ' + [x * W, y * Hh]));
  // o recorte (warp) não pode ter fundo nas 4 bordas: mesma cor do papel (± sombra), nunca a da mesa
  const dw = 140, dh = 100;
  const out = warpPixels(px, W, Hh, solveHomography([[0, 0], [dw, 0], [dw, dh], [0, dh]], q.map(([x, y]) => [x * W, y * Hh])), dw, dh);
  const d2 = (i, c) => Math.hypot(out[i * 4] - c[0], out[i * 4 + 1] - c[1], out[i * 4 + 2] - c[2]);
  let bad = 0;
  for (let x = 0; x < dw; x++) for (const y of [0, dh - 1]) {
    const i = y * dw + x;
    // sombra escurece o papel, então compara só o matiz: mais perto da mesa que do papel (escalado) = franja
    const k = shade ? Math.max(out[i * 4], out[i * 4 + 1], out[i * 4 + 2]) / Math.max(...paper) : 1;
    if (!text && d2(i, table.map(v => v * k)) < d2(i, paper.map(v => v * k))) bad++;
  }
  assert(bad === 0, name + ': franja de fundo na borda');
}
const P1 = [[50, 30], [190, 45], [180, 150], [40, 135]];
check('escuro', P1, [40, 40, 40], [210, 210, 210], false, false);
check('sombra+texto', P1, [110, 100, 85], [235, 232, 225], true, true);
check('perspectiva', [[60, 25], [185, 38], [210, 160], [30, 140]], [90, 80, 70], [230, 230, 228], true, true);
check('mesma luminosidade, cor diferente', P1, [230, 190, 130], [200, 200, 200], false, false);

// Sem papel (tudo igual) ou papel que já enche a foto: não corta.
assert(findQuad(scene(P1, [30, 30, 30], [30, 30, 30], false, false), W, Hh) === null, 'sem papel');
assert(findQuad(scene([[0, 0], [W, 0], [W, Hh], [0, Hh]], [20, 20, 20], [200, 200, 200], false, false), W, Hh) === null, 'papel enche a foto');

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
