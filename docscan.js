// Detecção e correção de documento com OpenCV.js (bordas -> contorno -> 4 cantos -> perspectiva).
// Se o OpenCV não carregar (ex.: 1ª abertura sem internet), o app cai no detector simples de lib.js.

let cvPromise = null;
function loadCV() {
  return cvPromise ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'opencv.js';
    s.onerror = () => { cvPromise = null; rej(new Error('opencv.js não carregou')); };
    s.onload = async () => {
      try {
        // cv é "thenable" (tem .then): resolver a Promise direto com ele entra em laço infinito. Por isso vai embrulhado.
        const c = cv;
        if (c.Mat) res({ cv: c }); else c.onRuntimeInitialized = () => res({ cv: c });
      } catch (e) { cvPromise = null; rej(e); }
    };
    document.head.append(s);
  });
}

// Pontos de uma Mat de contorno/hull (N x 1 x 2, inteiros) como [[x,y],...].
const matPts = m => Array.from({ length: m.rows }, (_, i) => [m.data32S[i * 2], m.data32S[i * 2 + 1]]);

function angleOk(q) {
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
    const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
    const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) || 1);
    const deg = Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
    if (deg < 55 || deg > 125) return false;      // papel fotografado tem cantos perto de 90°
  }
  return true;
}

// Fração de pontos ao longo dos 4 lados que têm uma borda de verdade (Canny) por perto.
function edgeSupport(q, edges, w, h) {
  let hit = 0, n = 0;
  for (let e = 0; e < 4; e++) {
    const [x1, y1] = q[e], [x2, y2] = q[(e + 1) % 4];
    for (let s = 1; s < 60; s++) {
      const x = Math.round(x1 + (x2 - x1) * s / 60), y = Math.round(y1 + (y2 - y1) * s / 60);
      n++;
      if (x < 2 || y < 2 || x > w - 3 || y > h - 3) hit += 0.5;   // colado na moldura da foto: meio ponto (pode ser só o corte da foto)
      else if (edges[y * w + x]) hit++;
    }
  }
  return hit / n;
}

// Fração do interior do quadrilátero (ordenado no sentido horário da tela) que a máscara marca como papel.
function paperFill(q, mask, W, H) {
  const x0 = Math.max(0, Math.floor(Math.min(...q.map(p => p[0])))), x1 = Math.min(W - 1, Math.ceil(Math.max(...q.map(p => p[0]))));
  const y0 = Math.max(0, Math.floor(Math.min(...q.map(p => p[1])))), y1 = Math.min(H - 1, Math.ceil(Math.max(...q.map(p => p[1]))));
  let inside = 0, paper = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    let ok = true;
    for (let i = 0; i < 4 && ok; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      ok = (b[0] - a[0]) * (y + .5 - a[1]) - (b[1] - a[1]) * (x + .5 - a[0]) >= 0;
    }
    if (ok) { inside++; if (mask[y * W + x]) paper++; }
  }
  return inside ? paper / inside : 0;
}

// Contorno -> quadrilátero: polígono aproximado do casco convexo; se não der 4 vértices, o maior quadrilátero inscrito.
function toQuad(cv, cnt) {
  const hull = new cv.Mat(), ap = new cv.Mat();
  try {
    cv.convexHull(cnt, hull, false, true);
    const peri = cv.arcLength(hull, true);
    for (let eps = 0.01; eps <= 0.1; eps += 0.01) {
      cv.approxPolyDP(hull, ap, eps * peri, true);
      if (ap.rows === 4) return orderQuad(matPts(ap));
      if (ap.rows < 4) break;
    }
    return orderQuad(bestQuad(thin(matPts(hull), 48)));
  } finally { hull.delete(); ap.delete(); }
}

// Devolve os cantos do documento em frações 0..1 (topo-esq, topo-dir, base-dir, base-esq) ou null.
// rgba: pixels RGBA de uma foto reduzida (~500 px) de largura W e altura H.
function cvFindQuad(cv, rgba, W, H) {
  const trash = [];
  const T = m => (trash.push(m), m);
  try {
    const src = T(new cv.Mat(H, W, cv.CV_8UC4)), A = W * H;
    src.data.set(rgba);
    const gray = T(new cv.Mat()), blur = T(new cv.Mat());
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    const hist = new Array(256).fill(0);
    for (const v of blur.data) hist[v]++;
    let acc = 0, med = 0;
    while ((acc += hist[med]) < A / 2) med++;
    const k3 = T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
    const k5 = T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));
    const k9 = T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9)));

    // Foto sem o texto escuro (fechamento 15x15): sobram só as bordas do papel, sem as letras nem os veios finos da mesa.
    const k15 = T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15, 15)));
    const noText = T(new cv.Mat());
    cv.morphologyEx(gray, noText, cv.MORPH_CLOSE, k15);
    cv.GaussianBlur(noText, noText, new cv.Size(5, 5), 0);

    // Mapa de bordas "de referência" (várias sensibilidades somadas) para dar nota aos candidatos.
    const ref = T(new cv.Mat()), weak = T(new cv.Mat());
    cv.Canny(noText, ref, Math.max(10, 0.66 * med), Math.max(40, 1.33 * med));
    cv.Canny(noText, weak, 12, 36);
    cv.bitwise_or(ref, weak, ref);
    cv.dilate(ref, ref, k3);

    // Mapas de onde procurar contornos: bordas (Canny, 4 sensibilidades)...
    const maps = [];
    for (const [img, lo, hi] of [[blur, Math.max(10, 0.66 * med), Math.max(40, 1.33 * med)], [blur, 30, 90], [noText, Math.max(10, 0.66 * med), Math.max(40, 1.33 * med)], [noText, 30, 90], [noText, 12, 36]]) {
      const e = T(new cv.Mat()), c = T(new cv.Mat());
      cv.Canny(img, e, lo, hi);
      cv.morphologyEx(e, c, cv.MORPH_CLOSE, k5);
      maps.push(c);
    }
    // ...e regiões "com cara de papel": claras (depois de apagar o texto escuro com um fechamento) e sem cor.
    const tB = otsu(noText.data), sat = new Uint8Array(A);
    let satMax = 0;
    for (let i = 0; i < A; i++) {
      const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], mx = Math.max(r, g, b);
      sat[i] = mx ? ((mx - Math.min(r, g, b)) * 255 / mx) : 0;
      if (sat[i] > satMax) satMax = sat[i];
    }
    const sT = satMax > 40 ? otsu(sat) : 255;
    const bright = new Uint8Array(A), paperish = new Uint8Array(A);
    for (let i = 0; i < A; i++) {
      bright[i] = noText.data[i] > tB ? 255 : 0;
      paperish[i] = bright[i] && sat[i] <= sT ? 255 : 0;
    }
    if (cvFindQuad.log) cvFindQuad.log.push({ tB, satMax, sT, brightFrac: +(bright.reduce((a, v) => a + (v ? 1 : 0), 0) / A).toFixed(2), noTextMin: Math.min(...noText.data.slice(2000, 3000)) });
    for (const arr of [bright, paperish]) {
      const m = T(new cv.Mat(H, W, cv.CV_8UC1)), o = T(new cv.Mat());
      m.data.set(arr);
      cv.morphologyEx(m, o, cv.MORPH_OPEN, k9);     // o "abre" tira os rabichos finos (veios da mesa)
      maps.push(o);
    }

    let best = null, fullFill = 0;
    let mi = -1;
    for (const map of maps) {
      mi++;
      const contours = T(new cv.MatVector()), hier = T(new cv.Mat());
      cv.findContours(map, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      const areas = [];
      for (let i = 0; i < contours.size(); i++) { const c = contours.get(i); areas.push([cv.contourArea(c), i]); c.delete(); }
      areas.sort((a, b) => b[0] - a[0]);
      for (const [area, i] of areas.slice(0, 4)) {
        if (area < A * 0.1) break;
        const cnt = contours.get(i);
        const q = toQuad(cv, cnt);
        cnt.delete();
        if (!q) continue;
        const qa = polyArea(q) / A, ok = angleOk(q);
        if (qa < 0.12 || !ok) continue;
        const fill = paperFill(q, paperish, W, H);
        if (qa > 0.97) { fullFill = Math.max(fullFill, fill); if (cvFindQuad.log) cvFindQuad.log.push({ map: mi, full: true, fill: +fill.toFixed(2) }); continue; }   // contorno = moldura da foto
        const sup = edgeSupport(q, ref.data, W, H);
        if (cvFindQuad.log) cvFindQuad.log.push({ map: mi, qa: +qa.toFixed(2), sup: +sup.toFixed(2), fill: +fill.toFixed(2) });
        if (sup < 0.4 || fill < 0.5) continue;
        const score = sup * fill * fill * (0.5 + qa);       // borda forte E quase tudo dentro é papel (não mesa)
        if (!best || score > best.score) best = { score, q };
      }
    }
    if (fullFill >= 0.9 || !best || polyArea(best.q) / A > 0.88) return null;   // sem papel claro, ou ele já enche a foto: não corta
    // Encolhe ~3,5 px (da imagem de 500 px) em cada borda: some a franja de mesa na beirada (os cantos têm erro de poucos px).
    const q = best.q, cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4;
    const k = 1 - 3.5 / (Math.sqrt(polyArea(q)) / 2);
    return q.map(([x, y]) => [(cx + (x - cx) * k) / W, (cy + (y - cy) * k) / H]);
  } finally { trash.forEach(m => m.delete()); }
}

// Recorta pelos 4 cantos e endireita a perspectiva, em alta qualidade (interpolação cúbica).
function cvWarp(cv, canvas, q, max) {
  const P = q.map(([x, y]) => [x * canvas.width, y * canvas.height]);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let W = (dist(P[0], P[1]) + dist(P[3], P[2])) / 2, H = (dist(P[0], P[3]) + dist(P[1], P[2])) / 2;
  const sc = Math.min(1, max / Math.max(W, H));
  W = Math.max(1, Math.round(W * sc)); H = Math.max(1, Math.round(H * sc));
  const src = cv.imread(canvas), dst = new cv.Mat();
  const a = cv.matFromArray(4, 1, cv.CV_32FC2, P.flat()), b = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, W, 0, W, H, 0, H]);
  const M = cv.getPerspectiveTransform(a, b);
  try {
    cv.warpPerspective(src, dst, M, new cv.Size(W, H), cv.INTER_CUBIC, cv.BORDER_REPLICATE);
    const out = document.createElement('canvas'); out.width = W; out.height = H;
    cv.imshow(out, dst);
    return out;
  } finally { [src, dst, a, b, M].forEach(m => m.delete()); }
}

// Acabamento: apara das 4 bordas faixas uniformemente escuras (sobra de mesa/sombra), no máximo 3% de cada lado.
// Texto não é aparado: ele é esparso, a faixa de mesa escurece a linha inteira.
function trimDark(canvas) {
  const s = 400 / Math.max(canvas.width, canvas.height);
  const sm = canvasFrom(canvas, Math.min(1, s)), w = sm.width, h = sm.height;
  const d = sm.getContext('2d').getImageData(0, 0, w, h).data;
  const lum = i => (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
  const mid = [];
  for (let y = Math.floor(h * .2); y < h * .8; y += 2) for (let x = Math.floor(w * .2); x < w * .8; x += 2) mid.push(lum(y * w + x));
  const paper = mid.sort((a, b) => a - b)[mid.length >> 1], lim = paper * 0.82;
  const dark = (get, n) => { let c = 0; for (let k = 0; k < n; k++) if (get(k) < lim) c++; return c / n > 0.5; };
  const t = { top: 0, bottom: 0, left: 0, right: 0 };
  while (t.top < h * .03 && dark(k => lum((t.top) * w + k), w)) t.top++;
  while (t.bottom < h * .03 && dark(k => lum((h - 1 - t.bottom) * w + k), w)) t.bottom++;
  while (t.left < w * .03 && dark(k => lum(k * w + t.left), h)) t.left++;
  while (t.right < w * .03 && dark(k => lum(k * w + (w - 1 - t.right)), h)) t.right++;
  if (!t.top && !t.bottom && !t.left && !t.right) return canvas;
  const f = canvas.width / w, pad = 1;               // +1 px de folga
  const x0 = Math.round((t.left + (t.left ? pad : 0)) * f), y0 = Math.round((t.top + (t.top ? pad : 0)) * f);
  const x1 = canvas.width - Math.round((t.right + (t.right ? pad : 0)) * f), y1 = canvas.height - Math.round((t.bottom + (t.bottom ? pad : 0)) * f);
  const o = document.createElement('canvas'); o.width = x1 - x0; o.height = y1 - y0;
  o.getContext('2d').drawImage(canvas, x0, y0, o.width, o.height, 0, 0, o.width, o.height);
  return o;
}
