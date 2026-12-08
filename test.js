const assert = require('assert');
const fs = require('fs');
const { paperBox, buildPdf } = require('./lib.js');

// Papel branco (x 20..79, y 10..89) sobre fundo escuro, 100x100.
const w = 100, h = 100, g = new Uint8Array(w * h).fill(30);
for (let y = 10; y < 90; y++) for (let x = 20; x < 80; x++) g[y * w + x] = 220;
const b = paperBox(g, w, h);
assert(Math.abs(b.x - 0.19) < 0.02 && Math.abs(b.y - 0.09) < 0.02, 'origem do recorte');
assert(Math.abs(b.w - 0.62) < 0.03 && Math.abs(b.h - 0.82) < 0.03, 'tamanho do recorte');

// Foto toda clara: fica sem corte relevante, e imagem toda escura: null.
assert(paperBox(new Uint8Array(w * h).fill(30), w, h) === null, 'sem papel não corta');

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
