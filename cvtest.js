// Teste do detector com OpenCV no Node (sem navegador). Uso: node cvtest.js  (DBG=1 mostra os candidatos)
const assert = require('assert'), fs = require('fs');
const vm = require('vm');
const lib = require('./lib.js');
global.cv = require('./opencv.js');
Object.assign(global, lib, { document: {} });
vm.runInThisContext(fs.readFileSync('docscan.js', 'utf8').replace(/^let cvPromise[\s\S]*?\n}\n\n\/\/ Pontos/, '// Pontos'));
const W = 500, H = 667;
const side = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function scene(o) {
  seed = 7;   // cena determinística
  const px = new Uint8ClampedArray(W * H * 4), Q = o.q.map(([a, b]) => [a * W, b * H]);
  const cx0 = Q.reduce((s, p) => s + p[0], 0) / 4, cy0 = Q.reduce((s, p) => s + p[1], 0) / 4;
  const Qi = Q.map(([a, b]) => [cx0 + (a - cx0) * .85, cy0 + (b - cy0) * .85]);   // texto só na parte de dentro: margem em branco, como num papel de verdade
  const lines = o.grain ? Array.from({ length: 40 }, () => [rnd() * H, (rnd() - .5) * 40, 1 + rnd() * 2, 30 + rnd() * 90]) : [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const inside = [0, 1, 2, 3].every(i => side(Q[i], Q[(i + 1) % 4], [x + .5, y + .5]) >= 0);
    // sombra: faixa à direita/abaixo do papel
    const sh = !inside && [0, 1, 2, 3].every(i => side(Q[i], Q[(i + 1) % 4], [x - 6, y - 8]) >= 0);
    let c = inside ? o.paper.map((v, k) => v + (o.paper2[k] - v) * x / W) : o.table.slice();
    if (!inside) for (const [y0, sl, wd, dk] of lines) if (Math.abs(y - (y0 + sl * x / W)) < wd) c = c.map(v => v - dk * .5);
    if (sh) c = c.map(v => v * .6);
    for (const [eq, col] of o.extra || []) if (eq.map(([a, b]) => [a * W, b * H]).every((p, i, E) => side(p, E[(i + 1) % 4], [x + .5, y + .5]) >= 0)) c = col;
    const inner = [0, 1, 2, 3].every(i => side(Qi[i], Qi[(i + 1) % 4], [x + .5, y + .5]) >= 0);
    if (inner && (y % 11 < 3) && (x % 40 < 30)) c = [35, 35, 35];
    const n = (rnd() - .5) * 8;
    px.set([c[0] + n, c[1] + n, c[2] + n, 255], (y * W + x) * 4);
  }
  return px;
}
const cases = [
  ['madeira com veios', { table: [154, 116, 73], grain: 1, paper: [246, 245, 240], paper2: [232, 230, 220], q: [[.17, .12], [.84, .15], [.80, .86], [.12, .83]] }],
  ['perspectiva forte', { table: [109, 91, 73], paper: [244, 243, 238], paper2: [220, 217, 207], q: [[.22, .10], [.80, .14], [.93, .88], [.07, .84]] }],
  ['mesa clara, papel branco', { table: [207, 198, 180], paper: [253, 253, 251], paper2: [236, 236, 230], q: [[.14, .15], [.86, .11], [.83, .88], [.18, .84]] }],
  ['mesa cinza clara', { table: [184, 184, 184], paper: [255, 255, 255], paper2: [240, 240, 240], q: [[.20, .09], [.88, .17], [.78, .91], [.10, .80]] }],
  ['mesa branca', { table: [230, 230, 230], paper: [255, 255, 255], paper2: [243, 243, 243], q: [[.16, .12], [.85, .14], [.82, .86], [.14, .84]] }],
  ['cupom estreito', { table: [60, 50, 40], paper: [250, 250, 246], paper2: [236, 236, 230], q: [[.37, .05], [.63, .06], [.61, .95], [.39, .94]] }],
  ['girado 35 graus', { table: [120, 100, 80], paper: [248, 247, 242], paper2: [225, 224, 215], q: [[0.418, 0.137], [0.869, 0.453], [0.582, 0.863], [0.131, 0.547]] }],
  ['objeto claro ao lado', { table: [90, 80, 70], paper: [248, 247, 242], paper2: [228, 227, 218], q: [[.08, .10], [.62, .12], [.60, .88], [.10, .86]], extra: [[[[.70, .30], [.96, .30], [.96, .70], [.70, .70]], [235, 235, 235]]] }],
  ['enche a foto', { table: [68, 68, 68], paper: [244, 244, 240], paper2: [233, 233, 228], q: [[.005, .005], [.995, .005], [.995, .995], [.005, .995]] }],
];
const full = 'enche a foto';
(async () => {
  while (!global.cv.Mat) await new Promise(r => setTimeout(r, 50));
  for (const [name, o] of cases) {
    if (process.env.ONLY && !name.includes(process.env.ONLY)) continue;
  cvFindQuad.log = process.env.DBG ? [] : null;
  const t = Date.now(), q = cvFindQuad(global.cv, scene(o), W, H), ms = Date.now() - t;
  if (cvFindQuad.log) console.log('   ', name, JSON.stringify(cvFindQuad.log));
  if (name === full) { console.log(name.padEnd(26), q ? 'recortou (errado)' : 'não corta (certo)', ms + 'ms'); assert(!q, full + ': não deve cortar'); continue; }
  if (q && o.table) {   // recorte sem franja: nas 4 bordas da saída quase nenhum pixel pode ser cor de mesa
    const px = scene(o), dw = 300, dh = 400;
    const out = warpPixels(px, W, H, solveHomography([[0, 0], [dw, 0], [dw, dh], [0, dh]], q.map(([x, y]) => [x * W, y * H])), dw, dh);
    const dist = (i, c) => Math.hypot(out[i * 4] - c[0], out[i * 4 + 1] - c[1], out[i * 4 + 2] - c[2]);
    let bad = 0, n = 0; const bs = { top: 0, bottom: 0, left: 0, right: 0 };
    // mesa colorida: franja = pixel "colorido" (texto e papel são cinza); mesa cinza: pixel mais perto da mesa que do papel, ignorando o quase preto (texto)
    const tSat = Math.max(...o.table) - Math.min(...o.table);
    const edge = i => {
      const r = out[i * 4], g = out[i * 4 + 1], b = out[i * 4 + 2];
      n++;
      if (tSat >= 40 ? Math.max(r, g, b) - Math.min(r, g, b) > tSat * 0.5 : (r >= 60 && dist(i, o.table) < dist(i, o.paper) * 0.7)) bad++;
    };
    const b0 = () => bad;
    let s0 = b0(); for (let x = 0; x < dw; x++) edge(x); bs.top = b0() - s0;
    s0 = b0(); for (let x = 0; x < dw; x++) edge((dh - 1) * dw + x); bs.bottom = b0() - s0;
    s0 = b0(); for (let y = 0; y < dh; y++) edge(y * dw); bs.left = b0() - s0;
    s0 = b0(); for (let y = 0; y < dh; y++) edge(y * dw + dw - 1); bs.right = b0() - s0;
    if (process.env.DBG) console.log('   franja por lado (px):', JSON.stringify(bs));
    if (!process.env.NOFRINGE) assert(bad / n < 0.01, name + ': franja de mesa na borda (' + (100 * bad / n).toFixed(1) + '%)');
  }
  if (process.env.ONLY && q) console.log("   cantos px:", JSON.stringify(q.map(([x, y]) => [Math.round(x * W), Math.round(y * H)])), "verdade:", JSON.stringify(o.q.map(([x, y]) => [Math.round(x * W), Math.round(y * H)])));
  const err = q ? Math.max(...q.map(([a, b], k) => Math.hypot((a - o.q[k][0]) * W, (b - o.q[k][1]) * H))) / Math.hypot(W, H) * 100 : null;
  assert(q && err < 3, name + ': cantos fora do lugar (' + err + '%)');
  const pxs = scene(o), f = fineQuad(global.cv, pxs, W, H, q.raw, 0.5);
  const errF = Math.max(...f.map(([a, b], k) => Math.hypot((a - o.q[k][0]) * W, (b - o.q[k][1]) * H))) / Math.hypot(W, H) * 100;
  assert(errF < 3, name + ': ajuste fino piorou (' + errF + '%)');
  console.log(name.padEnd(26), q ? 'erro máx. do canto: ' + err.toFixed(1) + '% -> fino ' + errF.toFixed(2) + '% (' + (f === q.raw ? 'recusou' : 'aplicou') + ')' : 'NÃO ACHOU', ms + 'ms');
}
})();
