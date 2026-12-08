// Funções puras (sem DOM): usadas pelo app e pelo teste em Node.

// Limiar de Otsu sobre um histograma de 256 níveis.
function otsu(gray) {
  const h = new Array(256).fill(0);
  for (const v of gray) h[v]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * h[i];
  let wB = 0, sumB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += h[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * h[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; thr = t; }
  }
  return thr;
}

// Caixa do papel (parte clara) numa imagem cinza w*h. Devolve frações 0..1 ou null.
// shortcut: caixa retangular, sem correção de perspectiva; upgrade = 4 cantos ajustáveis.
function paperBox(gray, w, h) {
  const t = otsu(gray);
  const rows = new Array(h).fill(0), cols = new Array(w).fill(0);
  let bright = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (gray[y * w + x] > t) { rows[y]++; cols[x]++; bright++; }
  }
  const first = (a, min) => a.findIndex(c => c > min);
  const last = (a, min) => a.length - 1 - [...a].reverse().findIndex(c => c > min);
  const y0 = first(rows, w * 0.05), y1 = last(rows, w * 0.05);
  const x0 = first(cols, h * 0.05), x1 = last(cols, h * 0.05);
  if (y0 < 0 || x0 < 0 || y1 <= y0 || x1 <= x0) return null;
  // Se a parte clara é pouca coisa, não é papel: não corta.
  if ((x1 - x0) * (y1 - y0) < w * h * 0.2 || bright < w * h * 0.1) return null;
  const p = 0.01;
  return {
    x: Math.max(0, x0 / w - p), y: Math.max(0, y0 / h - p),
    w: Math.min(1, (x1 + 1) / w + p) - Math.max(0, x0 / w - p),
    h: Math.min(1, (y1 + 1) / h + p) - Math.max(0, y0 / h - p),
  };
}

// PDF mínimo: uma página por JPEG, página com a proporção da imagem (largura 595pt).
// pages: [{jpeg: Uint8Array, w, h}]
function buildPdf(pages) {
  const enc = new TextEncoder();
  const chunks = [], offs = [];
  let len = 0;
  const add = x => { const b = typeof x === 'string' ? enc.encode(x) : x; chunks.push(b); len += b.length; };
  const obj = (n, body) => { offs[n] = len; add(`${n} 0 obj\n`); add(body); add('\nendobj\n'); };
  add('%PDF-1.4\n');
  const kids = pages.map((_, i) => `${3 + 3 * i} 0 R`).join(' ');
  obj(1, '<</Type/Catalog/Pages 2 0 R>>');
  obj(2, `<</Type/Pages/Kids[${kids}]/Count ${pages.length}>>`);
  pages.forEach((p, i) => {
    const W = 595, H = Math.round(W * p.h / p.w), n = 3 + 3 * i;
    obj(n, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${W} ${H}]/Resources<</XObject<</Im0 ${n + 2} 0 R>>>>/Contents ${n + 1} 0 R>>`);
    const c = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    obj(n + 1, `<</Length ${c.length}>>\nstream\n${c}\nendstream`);
    offs[n + 2] = len;
    add(`${n + 2} 0 obj\n<</Type/XObject/Subtype/Image/Width ${p.w}/Height ${p.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${p.jpeg.length}>>\nstream\n`);
    add(p.jpeg);
    add('\nendstream\nendobj\n');
  });
  const count = 3 + 3 * pages.length, xref = len;
  let x = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) x += String(offs[n]).padStart(10, '0') + ' 00000 n \n';
  add(x + `trailer\n<</Size ${count}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
  const out = new Uint8Array(len);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// Máximo numa janela (2r+1)² de uma imagem cinza w*h (usado para estimar o fundo do papel).
function localMax(g, w, h, r) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) m = Math.max(m, g[y * w + k]);
    tmp[y * w + x] = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0;
    for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) m = Math.max(m, tmp[k * w + x]);
    out[y * w + x] = m;
  }
  return out;
}

if (typeof module !== 'undefined') module.exports = { otsu, paperBox, buildPdf, localMax };
