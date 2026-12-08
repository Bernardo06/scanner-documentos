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

// Quantos pixels da máscara caem dentro do quadrilátero (ordenado no sentido horário da tela).
function maskInside(q, mask, W, H) {
  const x0 = Math.max(0, Math.floor(Math.min(...q.map(p => p[0])))), x1 = Math.min(W - 1, Math.ceil(Math.max(...q.map(p => p[0]))));
  const y0 = Math.max(0, Math.floor(Math.min(...q.map(p => p[1])))), y1 = Math.min(H - 1, Math.ceil(Math.max(...q.map(p => p[1]))));
  let n = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (!mask[y * W + x]) continue;
    let ok = true;
    for (let i = 0; i < 4 && ok; i++) { const a = q[i], b = q[(i + 1) % 4]; ok = (b[0] - a[0]) * (y + .5 - a[1]) - (b[1] - a[1]) * (x + .5 - a[0]) >= -2; }
    if (ok) n++;
  }
  return n;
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


// ---- Nota de um quadrilátero: os 4 lados têm que separar "papel por dentro" de "outra coisa por fora" ----
// lab: {L,a,b: Uint8Array W*H} suavizados (texto removido por mediana); edgesD: bordas Canny dilatadas.
// Cada lado vale (fração do lado com borda de verdade) x (diferença de cor dentro/fora). A nota é a média geométrica dos lados,
// então um único lado ruim (ex.: dobra do papel, veio da mesa) derruba o candidato.
function quadScore(q, lab, edgesD, W, H) {
  const OFF = 7, sides = [];
  let frame = 0;
  for (let e = 0; e < 4; e++) {
    const [x1, y1] = q[e], [x2, y2] = q[(e + 1) % 4];
    const len = Math.hypot(x2 - x1, y2 - y1) || 1, dx = (x2 - x1) / len, dy = (y2 - y1) / len, nx = dy, ny = -dx;   // normal para fora
    const n = Math.max(12, Math.min(60, Math.round(len / 6)));
    let hit = 0, tot = 0, outOfFrame = 0;
    const deltas = [];
    for (let s = 1; s < n; s++) {
      const px = x1 + dx * len * s / n, py = y1 + dy * len * s / n;
      const ox = Math.round(px + nx * OFF), oy = Math.round(py + ny * OFF), ix = Math.round(px - nx * OFF), iy = Math.round(py - ny * OFF);
      if (ox < 1 || oy < 1 || ox > W - 2 || oy > H - 2) { outOfFrame++; continue; }
      if (ix < 1 || iy < 1 || ix > W - 2 || iy > H - 2) { outOfFrame++; continue; }
      tot++;
      const cx = Math.round(px), cy = Math.round(py);
      if (cx >= 0 && cy >= 0 && cx < W && cy < H && edgesD[cy * W + cx]) hit++;
      const o = oy * W + ox, i = iy * W + ix;
      deltas.push(Math.hypot(lab.L[o] - lab.L[i], (lab.a[o] - lab.a[i]) * 1.5, (lab.b[o] - lab.b[i]) * 1.5));
    }
    if (outOfFrame > n * 0.6 || tot < 6) { frame++; sides.push(null); continue; }   // lado colado na moldura da foto
    deltas.sort((a, b) => a - b);
    const contrast = deltas[deltas.length >> 1];
    // contraste manda; borda nítida ajuda mas não é obrigatória (papel branco em mesa clara quase não tem borda)
    sides.push({ sup: hit / tot, contrast, s: Math.min(1, contrast / 10) * (0.35 + 0.65 * (hit / tot)) });
  }
  if (frame > 2) return null;
  const real = sides.filter(Boolean);
  const gm = Math.exp(real.reduce((a, s) => a + Math.log(Math.max(1e-3, s.s)), 0) / real.length);
  // Documento fotografado quase nunca usa a moldura da foto como lado: cada lado colado nela custa metade da nota.
  return { score: gm * Math.pow(0.5, frame), sides };
}

// ---- Candidatos por retas (Hough): monta quadriláteros a partir das retas quase horizontais x quase verticais ----
function houghQuads(cv, edges, W, H, trash) {
  const lines = new cv.Mat();
  trash.push(lines);
  cv.HoughLinesP(edges, lines, 1, Math.PI / 180, 35, 50, 14);
  const cl = [];   // clusters de retas: {th (rad, 0..π), rho, w}
  const segs = [];
  for (let i = 0; i < lines.rows; i++) {
    const [x1, y1, x2, y2] = [lines.data32S[i * 4], lines.data32S[i * 4 + 1], lines.data32S[i * 4 + 2], lines.data32S[i * 4 + 3]];
    segs.push([x1, y1, x2, y2, Math.hypot(x2 - x1, y2 - y1)]);
  }
  segs.sort((a, b) => b[4] - a[4]);
  for (const [x1, y1, x2, y2, len] of segs) {
    let th = Math.atan2(y2 - y1, x2 - x1); if (th < 0) th += Math.PI; if (th >= Math.PI) th -= Math.PI;
    const nth = th + Math.PI / 2, rho = ((x1 + x2) / 2) * Math.cos(nth) + ((y1 + y2) / 2) * Math.sin(nth);
    const c = cl.find(c => Math.min(Math.abs(c.th - th), Math.PI - Math.abs(c.th - th)) < 0.05 && Math.abs(c.rho - rho * (Math.abs(c.th - th) > 1 ? -1 : 1)) < 9);
    if (c) { c.th = (c.th * c.w + th * len) / (c.w + len); c.rho = (c.rho * c.w + rho * len) / (c.w + len); c.w += len; }
    else cl.push({ th, rho, w: len });
  }
  const deg = r => r * 180 / Math.PI;
  const horiz = cl.filter(c => deg(c.th) < 35 || deg(c.th) > 145).sort((a, b) => b.w - a.w).slice(0, 8);
  const vert = cl.filter(c => deg(c.th) > 55 && deg(c.th) < 125).sort((a, b) => b.w - a.w).slice(0, 8);
  // retas da moldura da foto (papel cortado pela foto), th/rho no mesmo formato
  const frame = (th, rho) => ({ th, rho, w: 1 });
  horiz.push(frame(0, 0), frame(0, 0));   // placeholder substituído abaixo
  horiz.length -= 2; vert.length += 0;
  const L = (c) => { const nth = c.th + Math.PI / 2; return { px: c.rho * Math.cos(nth), py: c.rho * Math.sin(nth), dx: Math.cos(c.th), dy: Math.sin(c.th) }; };
  const mk = (x1, y1, x2, y2) => ({ px: x1, py: y1, dx: x2 - x1, dy: y2 - y1 });
  const hl = horiz.map(L).concat([mk(0, 0, W, 0), mk(0, H - 1, W, H - 1)]);
  const vl = vert.map(L).concat([mk(0, 0, 0, H), mk(W - 1, 0, W - 1, H)]);
  const meet = (a, b) => {
    const den = a.dx * b.dy - a.dy * b.dx;
    if (Math.abs(den) < 1e-6) return null;
    const t = ((b.px - a.px) * b.dy - (b.py - a.py) * b.dx) / den;
    return [a.px + a.dx * t, a.py + a.dy * t];
  };
  const mid = (l, axis) => { const p = meet(l, axis === 'h' ? mk(W / 2, 0, W / 2, H) : mk(0, H / 2, W, H / 2)); return p ? (axis === 'h' ? p[1] : p[0]) : 0; };
  const quads = [];
  for (let i = 0; i < hl.length; i++) for (let j = i + 1; j < hl.length; j++) {
    const [top, bot] = mid(hl[i], 'h') < mid(hl[j], 'h') ? [hl[i], hl[j]] : [hl[j], hl[i]];
    if (mid(bot, 'h') - mid(top, 'h') < H * 0.12) continue;
    for (let k = 0; k < vl.length; k++) for (let m = k + 1; m < vl.length; m++) {
      const [left, right] = mid(vl[k], 'v') < mid(vl[m], 'v') ? [vl[k], vl[m]] : [vl[m], vl[k]];
      if (mid(right, 'v') - mid(left, 'v') < W * 0.12) continue;
      const q = [meet(top, left), meet(top, right), meet(bot, right), meet(bot, left)];
      if (q.some(p => !p)) continue;
      const lim = 0.03;
      if (q.some(([x, y]) => x < -W * lim || y < -H * lim || x > W * (1 + lim) || y > H * (1 + lim))) continue;
      quads.push(q.map(([x, y]) => [Math.min(W - 1, Math.max(0, x)), Math.min(H - 1, Math.max(0, y))]));
    }
  }
  return quads;
}

// Ajuste fino: desloca cada lado (até 6 px, na normal) para onde a diferença dentro/fora é máxima, e refaz os cantos pelas interseções.
function refineQuad(q, lab, W, H) {
  const OFF = 3, shifts = [];
  const sideInfo = [];
  for (let e = 0; e < 4; e++) {
    const [x1, y1] = q[e], [x2, y2] = q[(e + 1) % 4];
    const len = Math.hypot(x2 - x1, y2 - y1) || 1, dx = (x2 - x1) / len, dy = (y2 - y1) / len, nx = dy, ny = -dx;
    let bestD = 0, bestV = -1;
    for (let sh = -6; sh <= 6; sh++) {
      let sum = 0, cnt = 0;
      const n = Math.max(10, Math.min(50, Math.round(len / 6)));
      for (let s = 2; s < n - 1; s++) {
        const px = x1 + dx * len * s / n + nx * sh, py = y1 + dy * len * s / n + ny * sh;
        const ox = Math.round(px + nx * OFF), oy = Math.round(py + ny * OFF), ix = Math.round(px - nx * OFF), iy = Math.round(py - ny * OFF);
        if (ox < 0 || oy < 0 || ox >= W || oy >= H || ix < 0 || iy < 0 || ix >= W || iy >= H) continue;
        const o = oy * W + ox, i = iy * W + ix;
        sum += Math.hypot(lab.L[o] - lab.L[i], (lab.a[o] - lab.a[i]) * 1.5, (lab.b[o] - lab.b[i]) * 1.5); cnt++;
      }
      const v = cnt ? sum / cnt - Math.abs(sh) * 0.15 : -1;       // leve preferência por não mexer
      if (v > bestV) { bestV = v; bestD = sh; }
    }
    sideInfo.push({ px: x1 + nx * bestD, py: y1 + ny * bestD, dx, dy });
  }
  const meet = (a, b) => {
    const den = a.dx * b.dy - a.dy * b.dx;
    if (Math.abs(den) < 1e-6) return null;
    const t = ((b.px - a.px) * b.dy - (b.py - a.py) * b.dx) / den;
    return [a.px + a.dx * t, a.py + a.dy * t];
  };
  // canto i = interseção do lado i-1 com o lado i
  const out = [0, 1, 2, 3].map(i => meet(sideInfo[(i + 3) % 4], sideInfo[i]));
  if (out.some(p => !p || p[0] < -W * .05 || p[1] < -H * .05 || p[0] > W * 1.05 || p[1] > H * 1.05)) return q;
  const clamped = out.map(([x, y]) => [Math.min(W - 1, Math.max(0, x)), Math.min(H - 1, Math.max(0, y))]);
  return angleOk(clamped) && polyArea(clamped) > polyArea(q) * 0.8 && polyArea(clamped) < polyArea(q) * 1.2 ? clamped : q;
}

const inQuad = (q, x, y) => { for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) return false; } return true; };

// Cor média (a, b, L do Lab) de 3 regiões: o papel do GrabCut, o pedaço que o candidato q acrescenta, e uma faixa do fundo logo fora de q.
function extraColor(q, gc, lab, W, H) {
  const acc = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];   // fg, extra, fora
  const xs = q.map(p => p[0]), ys = q.map(p => p[1]), mw = (Math.max(...xs) - Math.min(...xs)) * 0.12, mh = (Math.max(...ys) - Math.min(...ys)) * 0.12;
  const x0 = Math.max(0, Math.min(...xs) - mw), x1 = Math.min(W - 1, Math.max(...xs) + mw), y0 = Math.max(0, Math.min(...ys) - mh), y1 = Math.min(H - 1, Math.max(...ys) + mh);
  for (let y = Math.floor(y0); y <= y1; y += 2) for (let x = Math.floor(x0); x <= x1; x += 2) {
    const inM = gc.mask[Math.min(gc.h - 1, Math.floor(y * gc.s)) * gc.w + Math.min(gc.w - 1, Math.floor(x * gc.s))];
    const k = inM ? 0 : inQuad(q, x + .5, y + .5) ? 1 : 2, i = y * W + x;
    acc[k][0] += lab.a[i]; acc[k][1] += lab.b[i]; acc[k][3] += lab.L[i]; acc[k][2]++;
  }
  if (acc.some(a => a[2] < 30)) return null;
  return acc.map(a => [a[0] / a[2], a[1] / a[2], a[3] / a[2]]);
}

const MIN_SCORE = 0.12;   // nota mínima (0..1) para aceitar um recorte; abaixo disso o app não corta


// ---- GrabCut: separa "papel" de "fundo" pela distribuição de cores, não só por bordas (vale p/ papel branco em mesa clara) ----
// Semente: o centro da foto é papel (o usuário mira no documento), a moldura é fundo. Roda em ~260 px.
// Devolve {q: cantos em px de W x H, iou} ou null.
function gcQuad(cv, rgb, W, H, trash) {
  const T = m => (trash.push(m), m);
  const s = 260 / Math.max(W, H), w = Math.round(W * s), h = Math.round(H * s);
  const small = T(new cv.Mat());
  cv.resize(rgb, small, new cv.Size(w, h), 0, 0, cv.INTER_AREA);
  const mask = T(new cv.Mat(h, w, cv.CV_8UC1, new cv.Scalar(3)));    // 3 = provável papel: tudo dentro da moldura; o fundo é aprendido só da moldura (fundo de verdade)
  const set = (x0, y0, x1, y1, v) => { for (let y = Math.floor(y0 * h); y < Math.ceil(y1 * h); y++) for (let x = Math.floor(x0 * w); x < Math.ceil(x1 * w); x++) mask.data[y * w + x] = v; };
  set(.4, .4, .6, .6, 1);              // papel certo
  const r = .04; set(0, 0, 1, r, 0); set(0, 1 - r, 1, 1, 0); set(0, 0, r, 1, 0); set(1 - r, 0, 1, 1, 0);   // fundo certo
  const bg = T(new cv.Mat()), fg = T(new cv.Mat());
  cv.grabCut(small, mask, new cv.Rect(0, 0, w, h), bg, fg, 6, cv.GC_INIT_WITH_MASK);
  const fgm = T(new cv.Mat(h, w, cv.CV_8UC1)), op = T(new cv.Mat());
  let cnt = 0;
  for (let i = 0; i < w * h; i++) { const on = mask.data[i] === 1 || mask.data[i] === 3; fgm.data[i] = on ? 255 : 0; cnt += on ? 1 : 0; }
  if (cnt < w * h * 0.04) return null;
  const k5 = T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));
  cv.morphologyEx(fgm, op, cv.MORPH_OPEN, k5);
  // 2ª passada: o resultado vira semente; só a faixa estreita da borda é decidida de novo pelas cores (corrige cantos "comidos").
  const dil = T(new cv.Mat()), ero = T(new cv.Mat());
  cv.dilate(op, dil, T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(31, 31))));
  cv.erode(op, ero, T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15, 15))));
  const m2 = T(new cv.Mat(h, w, cv.CV_8UC1, new cv.Scalar(0)));
  for (let i = 0; i < w * h; i++) m2.data[i] = ero.data[i] ? 1 : op.data[i] ? 3 : dil.data[i] ? 2 : 0;
  const bg2 = T(new cv.Mat()), fg2 = T(new cv.Mat());
  cv.grabCut(small, m2, new cv.Rect(0, 0, w, h), bg2, fg2, 4, cv.GC_INIT_WITH_MASK);
  cnt = 0;
  for (let i = 0; i < w * h; i++) { const on = m2.data[i] === 1 || m2.data[i] === 3; fgm.data[i] = on ? 255 : 0; cnt += on ? 1 : 0; }
  cv.morphologyEx(fgm, op, cv.MORPH_OPEN, k5);
  const contours = T(new cv.MatVector()), hier = T(new cv.Mat());
  cv.findContours(op, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let bi = -1, ba = 0;
  for (let i = 0; i < contours.size(); i++) { const c = contours.get(i), a = cv.contourArea(c); c.delete(); if (a > ba) { ba = a; bi = i; } }
  if (bi < 0) return null;
  const c = contours.get(bi);
  const q = toQuad(cv, c);
  c.delete();
  if (!q) return null;
  const inside = maskInside(q, op.data, w, h), qa = polyArea(q);
  const iou = inside / Math.max(1, cnt + qa - inside);
  return { q: q.map(([x, y]) => [x / s, y / s]), iou, qa: qa / (w * h), mask: op.data, w, h, s, cnt };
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
    const thinEdges = T(ref.clone()), edgesD = T(new cv.Mat());   // thinEdges: p/ Hough; edgesD: p/ nota (tolera 2 px de erro)
    cv.dilate(ref, edgesD, k5);
    cv.dilate(ref, ref, k3);

    // Cor em Lab com o texto apagado por mediana: p/ medir se dentro e fora de cada lado do candidato são mesmo diferentes.
    const rgb = T(new cv.Mat()), labM = T(new cv.Mat());
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, labM, cv.COLOR_RGB2Lab);
    cv.medianBlur(labM, labM, 9);
    const lab = { L: new Uint8Array(A), a: new Uint8Array(A), b: new Uint8Array(A) };
    for (let i = 0; i < A; i++) { lab.L[i] = labM.data[i * 3]; lab.a[i] = labM.data[i * 3 + 1]; lab.b[i] = labM.data[i * 3 + 2]; }

    // Bordas de COR: papel branco-azulado sobre mesa bege tem o mesmo brilho, só a cor muda.
    // Usa a cromaticidade r/(r+g+b) e b/(r+g+b): não muda com a luz, então sombra não vira borda.
    const chromaEdges = T(new cv.Mat(H, W, cv.CV_8UC1, new cv.Scalar(0)));
    const rgbM = T(new cv.Mat());
    cv.medianBlur(rgb, rgbM, 9);
    for (const ch of [0, 2]) {
      const m = T(new cv.Mat(H, W, cv.CV_8UC1)), e = T(new cv.Mat());
      for (let i = 0; i < A; i++) {
        const r = rgbM.data[i * 3], g = rgbM.data[i * 3 + 1], b = rgbM.data[i * 3 + 2], s = r + g + b;
        m.data[i] = s < 90 ? 128 : Math.max(0, Math.min(255, 128 + (rgbM.data[i * 3 + ch] / s - 1 / 3) * 800));   // escuro demais: cor não confiável
      }
      cv.Canny(m, e, 20, 50);
      cv.bitwise_or(chromaEdges, e, chromaEdges);
    }
    cv.bitwise_or(thinEdges, chromaEdges, thinEdges);
    const ceD = T(new cv.Mat());
    cv.dilate(chromaEdges, ceD, k5);
    cv.bitwise_or(edgesD, ceD, edgesD);

    // Mapas de onde procurar contornos: bordas (Canny, 4 sensibilidades)...
    const maps = [];
    for (const [img, lo, hi] of [[blur, Math.max(10, 0.66 * med), Math.max(40, 1.33 * med)], [blur, 30, 90], [noText, Math.max(10, 0.66 * med), Math.max(40, 1.33 * med)], [noText, 30, 90], [noText, 12, 36]]) {
      const e = T(new cv.Mat()), c = T(new cv.Mat());
      cv.Canny(img, e, lo, hi);
      cv.morphologyEx(e, c, cv.MORPH_CLOSE, k5);
      maps.push(c);
    }
    { const c = T(new cv.Mat()); cv.morphologyEx(chromaEdges, c, cv.MORPH_CLOSE, k5); maps.push(c); }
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

    // "Tinta": traços escuros finos (texto, linhas impressas) = o que o fechamento 15x15 apagou. O documento certo contém quase toda ela.
    const ink = new Uint8Array(A);
    let inkTotal = 0;
    for (let i = 0; i < A; i++) if (noText.data[i] - gray.data[i] > 28) { ink[i] = 1; inkTotal++; }
    let best = null, fullFill = 0;
    // Todo candidato (contorno, retas ou GrabCut) passa pela mesma nota: os 4 lados têm que separar papel de "outra coisa".
    const cands = [];
    const consider = (q, src_) => {
      const qa = polyArea(q) / A;
      if (qa < 0.12 || qa > 0.97 || !angleOk(q)) return;
      const r = quadScore(q, lab, edgesD.data, W, H);
      if (!r) return;
      const inkIn = inkTotal > 200 ? maskInside(q, ink, W, H) / inkTotal : 1;   // fração da tinta da foto que cabe no recorte
      cands.push({ q, src: src_, raw: r.score, qa, inkIn, sides: r.sides });
      if (cvFindQuad.log) cvFindQuad.log.push({ src: src_, q: q.map(p => [Math.round(p[0]), Math.round(p[1])]), qa: +qa.toFixed(2), score: +r.score.toFixed(3), inkIn: +inkIn.toFixed(2), sides: r.sides.map(s => s && [+s.sup.toFixed(2), +s.contrast.toFixed(1)]) });
    };
    if (cvFindQuad.probe && cvFindQuad.log) for (const pq of cvFindQuad.probe) {      // só para teste: nota do recorte certo marcado à mão
      const q = pq.map(([x, y]) => [x * W, y * H]);
      consider(q, 'PROBE');
    }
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
        if (polyArea(q) / A > 0.97 && angleOk(q)) { fullFill = Math.max(fullFill, paperFill(q, paperish, W, H)); continue; }   // contorno = moldura da foto
        consider(q, 'c' + mi);
      }
    }
    for (const q of houghQuads(cv, thinEdges, W, H, trash)) consider(q, 'h');
    // GrabCut = árbitro da REGIÃO (acerta qual objeto é o documento, mesmo com borda fraca); bordas/retas dão o contorno PRECISO.
    // Só disputam os candidatos que cobrem ≈ a mesma região do GrabCut; entre eles ganha o de lados mais nítidos.
    let gc = null;
    try { gc = gcQuad(cv, rgb, W, H, trash); } catch (e) { console.error('grabCut', e); }
    if (gc && gc.iou >= 0.8 && angleOk(gc.q)) consider(gc.q, 'GC'); else gc = null;
    const agree = c => { const qs = c.q.map(([x, y]) => [x * gc.s, y * gc.s]), ins = maskInside(qs, gc.mask, gc.w, gc.h); return ins / Math.max(1, gc.cnt + polyArea(qs) - ins); };
    let pool = cands;
    if (gc) {
      for (const c of cands) c.iou = agree(c);
      // O GrabCut às vezes deixa de fora um pedaço do papel (sombra, amassado). Um candidato maior que contém a região dele
      // também disputa, se o pedaço a mais tem a COR do papel (a/b do Lab) e não a do fundo em volta.
      for (const c of cands) if (c.iou < 0.75 && c.src !== 'GC') {
        const qs = c.q.map(([x, y]) => [x * gc.s, y * gc.s]);
        if (maskInside(qs, gc.mask, gc.w, gc.h) < gc.cnt * 0.92) continue;
        const col = extraColor(c.q, gc, lab, W, H);
        if (!col) continue;
        const [fg, ex, out] = col, dFg = Math.hypot(ex[0] - fg[0], ex[1] - fg[1]), dBg = Math.hypot(ex[0] - out[0], ex[1] - out[1]);
        c.ext = { dFg: +dFg.toFixed(1), dBg: +dBg.toFixed(1) };
        // o pedaço a mais é claro como papel (mesmo na sombra), claramente diferente do fundo e parecido com o papel na cor
        c.extOk = ex[2] >= 0.6 * fg[2] && dBg >= 3 && dFg < 0.75 * dBg;
      }
      // Se algum candidato maior "recupera" papel que o GrabCut perdeu, só eles disputam (os menores cortariam a folha).
      const ext = cands.filter(c => c.extOk);
      pool = ext.length ? ext : cands.filter(c => c.src === 'GC' || c.iou >= 0.75);
      if (cvFindQuad.log) cvFindQuad.log.push({ ext: cands.filter(c => c.ext).map(c => [c.src, c.q.map(p => p.map(Math.round)), c.ext, +c.raw.toFixed(3)]) });
    }
    for (const c of pool) {
      c.rank = c.raw * (0.7 + 0.3 * c.qa) * (gc ? 1 : 0.6 + 0.4 * c.inkIn);   // sem GrabCut, a tinta ajuda a evitar caixas internas
      if (!best || c.rank > best.score) best = { score: c.rank, q: c.q, raw: c.raw, gc: c.src === 'GC' };
    }
    if (cvFindQuad.log) cvFindQuad.log.push({ gc: gc && { iou: +gc.iou.toFixed(2), qa: +gc.qa.toFixed(2) }, pool: pool.length, of: cands.length, best: best && { src: pool.find(c => c.q === best.q).src, raw: +best.raw.toFixed(3), qa: +(polyArea(best.q) / A).toFixed(2) } });
    if (fullFill >= 0.9 || !best || best.raw < MIN_SCORE || polyArea(best.q) / A > 0.88) return null;   // sem papel claro, ou ele já enche a foto: não corta
    // Encolhe ~3,5 px (da imagem de 500 px) em cada borda: some a franja de mesa na beirada (os cantos têm erro de poucos px).
    const q = refineQuad(best.q, lab, W, H), cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4;
    const k = 1 - 3.5 / (Math.sqrt(polyArea(q)) / 2), res = q.map(([x, y]) => [(cx + (x - cx) * k) / W, (cy + (y - cy) * k) / H]);
    res.raw = q.map(([x, y]) => [x / W, y / H]);   // sem o encolhimento: entrada do ajuste fino em alta resolução (fineQuad)
    return res;
  } finally { trash.forEach(m => m.delete()); }
}


// ---- Ajuste fino em alta resolução: acha o fio exato de cada borda e ajusta uma reta por lado (RANSAC) ----
// raw = cantos (frações) vindos de cvFindQuad; rgba = foto grande (~1100 px) de W x H. Devolve cantos (frações) ou o próprio raw se algo não fechar.
function fineQuad(cv, rgba, W, H, raw, inset) {
  const src = new cv.Mat(H, W, cv.CV_8UC4), rgb = new cv.Mat(), lab = new cv.Mat();
  src.data.set(rgba);
  cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
  cv.GaussianBlur(rgb, rgb, new cv.Size(5, 5), 0);
  cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
  const D = Uint8Array.from(lab.data);
  src.delete(); rgb.delete(); lab.delete();
  const q = raw.map(([x, y]) => [x * W, y * H]);
  const R = 15, K = 5, lines = [];
  // contraste entre a média de K px por dentro e K px por fora, em (L, a, b)
  const at = (x, y) => { const xi = Math.min(W - 1, Math.max(0, Math.round(x))), yi = Math.min(H - 1, Math.max(0, Math.round(y))), i = (yi * W + xi) * 3; return [D[i], D[i + 1], D[i + 2]]; };
  for (let e = 0; e < 4; e++) {
    const [x1, y1] = q[e], [x2, y2] = q[(e + 1) % 4];
    const len = Math.hypot(x2 - x1, y2 - y1) || 1, dx = (x2 - x1) / len, dy = (y2 - y1) / len, nx = dy, ny = -dx;
    const N = Math.max(20, Math.min(120, Math.round(len / 8))), pts = [];
    for (let s = 0; s < N; s++) {
      const t = 0.07 + 0.86 * s / (N - 1), px = x1 + dx * len * t, py = y1 + dy * len * t;
      const f = [];
      for (let d = -R - K; d <= R + K; d++) f.push(at(px + nx * d, py + ny * d));   // f[j] <-> d = j - R - K (positivo = para fora)
      let bd = 0, bv = -1, vals = [];
      for (let d = -R; d <= R; d++) {
        const j = d + R + K;
        let o = [0, 0, 0], n = [0, 0, 0];
        for (let k = 1; k <= K; k++) for (let c = 0; c < 3; c++) { n[c] += f[j - k][c] / K; o[c] += f[j + k - 1][c] / K; }   // n: dentro, o: fora
        const v = Math.hypot(n[0] - o[0], (n[1] - o[1]) * 1.5, (n[2] - o[2]) * 1.5);
        vals.push(v);
        const score = v - 0.08 * Math.abs(d);
        if (score > bv) { bv = score; bd = d; }
      }
      if (vals[bd + R] < 4) continue;                                    // sem borda clara aqui (sombra fraca, ponta de papel)
      const j = bd + R;                                                  // sub-pixel: parábola em volta do pico
      const a = vals[Math.max(0, j - 1)], b = vals[j], c = vals[Math.min(2 * R, j + 1)], den = a - 2 * b + c;
      const off = j > 0 && j < 2 * R && den < 0 ? Math.max(-.5, Math.min(.5, 0.5 * (a - c) / den)) : 0;
      pts.push([px + nx * (bd + off), py + ny * (bd + off)]);
    }
    // RANSAC: reta com mais pontos a ≤ 1,2 px; depois refaz por mínimos quadrados (total) nos inliers
    let best = null;
    if (pts.length >= 10) {
      for (let it = 0; it < 120; it++) {
        const a = pts[Math.floor(Math.random() * pts.length)], b = pts[Math.floor(Math.random() * pts.length)];
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (l < len * 0.25) continue;
        const ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l;
        const inl = pts.filter(p => Math.abs((p[0] - a[0]) * uy - (p[1] - a[1]) * ux) <= 1.2);
        if (!best || inl.length > best.length) best = inl;
      }
    }
    if (!best || best.length < Math.max(10, pts.length * 0.5)) { lines.push({ px: x1, py: y1, dx, dy, ok: false }); continue; }
    const mx = best.reduce((a, p) => a + p[0], 0) / best.length, my = best.reduce((a, p) => a + p[1], 0) / best.length;
    let sxx = 0, syy = 0, sxy = 0;
    for (const p of best) { sxx += (p[0] - mx) ** 2; syy += (p[1] - my) ** 2; sxy += (p[0] - mx) * (p[1] - my); }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    let ux = Math.cos(th), uy = Math.sin(th);
    if (ux * dx + uy * dy < 0) { ux = -ux; uy = -uy; }
    lines.push({ px: mx, py: my, dx: ux, dy: uy, ok: true, nx: uy, ny: -ux });
  }
  const meet = (a, b) => {
    const den = a.dx * b.dy - a.dy * b.dx;
    if (Math.abs(den) < 1e-6) return null;
    const t = ((b.px - a.px) * b.dy - (b.py - a.py) * b.dx) / den;
    return [a.px + a.dx * t, a.py + a.dy * t];
  };
  // encolhe cada reta `inset` px (hi-res) para dentro: tira o fio de mesa que o antialias deixa na borda
  for (const l of lines) if (l.ok) { l.px -= l.nx * inset; l.py -= l.ny * inset; }
  const out = [0, 1, 2, 3].map(i => meet(lines[(i + 3) % 4], lines[i]));
  if (out.some(p => !p)) return raw;
  const tol = R * 1.6;   // cada canto fica perto de onde estava (senão o ajuste "fugiu")
  if (out.some((p, i) => Math.hypot(p[0] - q[i][0], p[1] - q[i][1]) > tol + inset * 2)) return raw;
  if (!angleOk(out) || polyArea(out) < polyArea(q) * 0.9 || polyArea(out) > polyArea(q) * 1.1) return raw;
  const used = lines.filter(l => l.ok).length;
  if (cvFindQuad.log) cvFindQuad.log.push({ fine: used });
  return out.map(([x, y]) => [x / W, y / H]);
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
