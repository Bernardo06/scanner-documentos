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

// ---- Detecção do papel: várias hipóteses de "o que é papel", fica a que tem a borda mais nítida ----

// Maior região conectada da máscara. Devolve {count, pts: pixels de contorno [x,y]}.
function biggestBlob(mask, w, h) {
  const n = w * h, seen = new Uint8Array(n), stack = new Int32Array(n), comp = new Int32Array(n);
  let best = 0, bestStart = 0, bestBuf = null;
  for (let s = 0; s < n; s++) {
    if (!mask[s] || seen[s]) continue;
    let sp = 0, cnt = 0;
    stack[sp++] = s; seen[s] = 1;
    while (sp) {
      const i = stack[--sp], x = i % w;
      comp[cnt++] = i;
      if (x > 0 && mask[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[sp++] = i - 1; }
      if (x < w - 1 && mask[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[sp++] = i + 1; }
      if (i >= w && mask[i - w] && !seen[i - w]) { seen[i - w] = 1; stack[sp++] = i - w; }
      if (i < n - w && mask[i + w] && !seen[i + w]) { seen[i + w] = 1; stack[sp++] = i + w; }
    }
    if (cnt > best) { best = cnt; bestBuf = comp.slice(0, cnt); }
  }
  if (!bestBuf) return null;
  const inBlob = new Uint8Array(n);
  for (const i of bestBuf) inBlob[i] = 1;
  const pts = [];
  for (const i of bestBuf) {
    const x = i % w, y = (i / w) | 0;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !inBlob[i - 1] || !inBlob[i + 1] || !inBlob[i - w] || !inBlob[i + w]) pts.push([x, y]);
  }
  return { count: best, pts };
}

function convexHull(P) {
  P = P.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = pts => { const r = []; for (const p of pts) { while (r.length > 1 && cr(r[r.length - 2], r[r.length - 1], p) <= 0) r.pop(); r.push(p); } r.pop(); return r; };
  return half(P).concat(half(P.slice().reverse()));
}

// Tira do polígono os vértices que menos mudam a forma, até sobrar `max`.
function thin(poly, max) {
  poly = poly.slice();
  const tri = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
  while (poly.length > max) {
    let k = 0, m = 1e18;
    for (let i = 0; i < poly.length; i++) {
      const t = tri(poly[(i + poly.length - 1) % poly.length], poly[i], poly[(i + 1) % poly.length]);
      if (t < m) { m = t; k = i; }
    }
    poly.splice(k, 1);
  }
  return poly;
}

const polyArea = q => { let a = 0; for (let i = 0; i < q.length; i++) { const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % q.length]; a += x1 * y2 - x2 * y1; } return Math.abs(a) / 2; };

// Quadrilátero de maior área com vértices no polígono convexo.
function bestQuad(poly) {
  const m = poly.length;
  let best = 0, q = null;
  for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) for (let k = j + 1; k < m; k++) {
    const a1 = polyArea([poly[i], poly[j], poly[k]]);
    for (let l = k + 1; l < m; l++) {
      const a = a1 + polyArea([poly[i], poly[k], poly[l]]);
      if (a > best) { best = a; q = [poly[i], poly[j], poly[k], poly[l]]; }
    }
  }
  return q;
}

// Ordena em sentido horário a partir do canto superior esquerdo: topo-esq, topo-dir, base-dir, base-esq.
function orderQuad(q) {
  const cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4;
  q = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let s = 0;
  for (let i = 1; i < 4; i++) if (q[i][0] + q[i][1] < q[s][0] + q[s][1]) s = i;
  return [0, 1, 2, 3].map(i => q[(s + i) % 4]);
}

// Gradiente (Sobel) de uma imagem cinza.
function sobel(g, w, h) {
  const m = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
    const gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
    m[i] = Math.abs(gx) + Math.abs(gy);
  }
  return m;
}

// Nitidez média da borda do quadrilátero (quanto maior, mais ele segue uma borda real).
function edgeScore(q, grad, w, h) {
  let sum = 0, n = 0;
  for (let e = 0; e < 4; e++) {
    const [x1, y1] = q[e], [x2, y2] = q[(e + 1) % 4];
    for (let s = 0; s <= 40; s++) {
      const cx = Math.round(x1 + (x2 - x1) * s / 40), cy = Math.round(y1 + (y2 - y1) * s / 40);
      let m = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const x = Math.min(w - 2, Math.max(1, cx + dx)), y = Math.min(h - 2, Math.max(1, cy + dy));
        m = Math.max(m, grad[y * w + x]);
      }
      sum += m; n++;
    }
  }
  return sum / n;
}

// rgba: pixels RGBA de uma foto pequena w*h. Devolve os 4 cantos do papel [[x,y]...] em frações 0..1
// (topo-esq, topo-dir, base-dir, base-esq) ou null se não achou papel ou ele já enche a foto.
// shortcut: assume papel claro/diferente da mesa e visível inteiro; se falhar, o usuário ajusta à mão.
function findQuad(rgba, w, h) {
  const n = w * h, g = new Uint8Array(n);
  for (let i = 0; i < n; i++) g[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8;
  // Gradiente = o maior entre R, G e B: pega bordas que só mudam de cor, não de brilho.
  const ch = c => rgba.length && Uint8Array.from({ length: n }, (_, i) => rgba[i * 4 + c]);
  const grad = sobel(ch(0), w, h);
  for (const c of [1, 2]) { const o = sobel(ch(c), w, h); for (let i = 0; i < n; i++) if (o[i] > grad[i]) grad[i] = o[i]; }
  // Cor do fundo = mediana de uma moldura de 5% nas bordas da foto.
  const ring = [[], [], []], b = Math.max(2, Math.round(Math.min(w, h) * 0.05));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x >= b && x < w - b && y >= b && y < h - b) continue;
    for (let c = 0; c < 3; c++) ring[c].push(rgba[(y * w + x) * 4 + c]);
  }
  const bg = ring.map(r => r.sort((a, c) => a - c)[r.length >> 1]);
  const dist = new Uint8Array(n);
  for (let i = 0; i < n; i++) dist[i] = (Math.abs(rgba[i * 4] - bg[0]) + Math.abs(rgba[i * 4 + 1] - bg[1]) + Math.abs(rgba[i * 4 + 2] - bg[2])) / 3;
  const td = otsu(dist), ths = [], masks = [];
  for (let th = 50; th <= 245; th += 12) ths.push(th);              // varre vários limiares de brilho; ganha o de borda mais nítida
  for (const th of ths) masks.push(g.map(v => v > th ? 1 : 0));
  for (const f of [0.6, 1, 1.5]) masks.push(dist.map(v => v > Math.max(8, td * f) ? 1 : 0));   // e "diferente da cor do fundo"
  let best = null;
  for (const mask of masks) {
    const blob = biggestBlob(mask, w, h);
    if (!blob || blob.count < n * 0.1) continue;
    const q = bestQuad(thin(convexHull(blob.pts), 48));
    if (!q) continue;
    const area = polyArea(q);
    if (area < n * 0.2 || area > n * 0.97 || blob.count < area * 0.45) continue;
    const oq = orderQuad(q), score = edgeScore(oq, grad, w, h) * (0.4 + area / n);
    if (!best || score > best.score) best = { score, q: oq };
  }
  if (!best) return null;
  // Encolhe ~2 px da foto pequena em cada borda: some a franja de pixel misto (papel+mesa) na borda.
  const q = best.q, cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4, k = 1 - 2 / (Math.sqrt(polyArea(q)) / 2);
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

if (typeof module !== 'undefined') module.exports = { otsu, findQuad, solveHomography, warpPixels, buildPdf, localMax, orderQuad, bestQuad, thin, polyArea };
