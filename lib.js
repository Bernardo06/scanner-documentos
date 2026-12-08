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

// Acha os 4 cantos do papel (parte clara) numa imagem cinza w*h.
// Devolve [[x,y]...] em frações 0..1 na ordem topo-esq, topo-dir, base-dir, base-esq, ou null.
// shortcut: papel = maior região clara; cantos = pontos extremos (vale até ~45° de giro). Se falhar, o usuário ajusta à mão.
function findQuad(g, w, h) {
  const n = w * h, t = otsu(g), seen = new Uint8Array(n), stack = new Int32Array(n);
  let best = null;
  for (let s = 0; s < n; s++) {
    if (g[s] <= t || seen[s]) continue;
    let sp = 0, count = 0;
    const e = { tl: [1e9], tr: [-1e9], br: [-1e9], bl: [1e9] };   // [valor, x, y]
    stack[sp++] = s; seen[s] = 1;
    while (sp) {
      const i = stack[--sp], x = i % w, y = (i / w) | 0;
      count++;
      const a = x + y, d = x - y;
      if (a < e.tl[0]) e.tl = [a, x, y];
      if (a > e.br[0]) e.br = [a, x, y];
      if (d > e.tr[0]) e.tr = [d, x, y];
      if (d < e.bl[0]) e.bl = [d, x, y];
      if (x > 0 && g[i - 1] > t && !seen[i - 1]) { seen[i - 1] = 1; stack[sp++] = i - 1; }
      if (x < w - 1 && g[i + 1] > t && !seen[i + 1]) { seen[i + 1] = 1; stack[sp++] = i + 1; }
      if (y > 0 && g[i - w] > t && !seen[i - w]) { seen[i - w] = 1; stack[sp++] = i - w; }
      if (y < h - 1 && g[i + w] > t && !seen[i + w]) { seen[i + w] = 1; stack[sp++] = i + w; }
    }
    if (!best || count > best.count) best = { count, e };
  }
  if (!best) return null;
  const { e, count } = best;
  const q = [[e.tl[1], e.tl[2]], [e.tr[1] + 1, e.tr[2]], [e.br[1] + 1, e.br[2] + 1], [e.bl[1], e.bl[2] + 1]];
  let area = 0;
  for (let i = 0; i < 4; i++) { const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % 4]; area += x1 * y2 - x2 * y1; }
  area = Math.abs(area) / 2;
  if (area < n * 0.2 || count < area * 0.55) return null;     // pequeno demais ou forma que não é um papel
  if (area > n * 0.97) return null;                           // já enche a foto: não corta
  // Encolhe ~1,5% rumo ao centro: some a franja escura de pixel misto na borda do papel.
  const cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4, k = 0.985;
  return q.map(([x, y]) => [(cx + (x - cx) * k) / w, (cy + (y - cy) * k) / h]);
}

// Resolve a homografia 3x3 (8 incógnitas) que leva os pontos dst[i] nos pontos src[i].
function solveHomography(dst, src) {
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], [u, v] = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((r, i) => r[8] / r[i]);
}

// Gera a imagem dw*dh "esticando" o quadrilátero da origem (RGBA sw*sh) com interpolação bilinear.
function warpPixels(src, sw, sh, H, dw, dh) {
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const px = x + 0.5, py = y + 0.5, k = H[6] * px + H[7] * py + 1;
    const u = Math.min(sw - 1, Math.max(0, (H[0] * px + H[1] * py + H[2]) / k - 0.5));
    const v = Math.min(sh - 1, Math.max(0, (H[3] * px + H[4] * py + H[5]) / k - 0.5));
    const x0 = u | 0, y0 = v | 0, x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1), fx = u - x0, fy = v - y0;
    const o = (y * dw + x) * 4;
    for (let c = 0; c < 4; c++) {
      const top = src[(y0 * sw + x0) * 4 + c] * (1 - fx) + src[(y0 * sw + x1) * 4 + c] * fx;
      const bot = src[(y1 * sw + x0) * 4 + c] * (1 - fx) + src[(y1 * sw + x1) * 4 + c] * fx;
      out[o + c] = top * (1 - fy) + bot * fy;
    }
  }
  return out;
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

if (typeof module !== 'undefined') module.exports = { otsu, findQuad, solveHomography, warpPixels, buildPdf, localMax };
