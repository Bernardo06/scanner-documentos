const MAX = 2800;          // lado maior em px; ~240 dpi numa folha A4
const pages = [];          // {src: foto, quad: cantos, rot, crop: recortada, out: com filtro}
// shortcut: cada página guarda a foto inteira na memória (~20 MB); em dezenas de páginas o iOS pode fechar o app.
let mode = 'doc';
const $ = id => document.getElementById(id);
const say = t => { $('msg').textContent = t; };

function canvasFrom(img, scale) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * scale));
  c.height = Math.max(1, Math.round(img.height * scale));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}

const FULL = [[0, 0], [1, 0], [1, 1], [0, 1]];

let CV = null;   // OpenCV pronto (ou null se não carregou: aí vale o detector simples de lib.js)
const VERSION = 12;
const setVer = t => { $('ver').textContent = `Versão ${VERSION} · ${t}`; };
// nunca devolver o cv dentro do .then: ele tem .then próprio e travaria a página
const cvReady = () => loadCV().then(w => { CV = w.cv; setVer('leitor de documentos: pronto'); })
  .catch(e => setVer('leitor simples (OpenCV não carregou: ' + (e && e.message || e) + ')'));

async function autoQuad(c) {
  if (!CV) { say('Preparando o leitor de documentos (só na 1ª vez)…'); await cvReady(); }
  if (CV) {
    try {
      const sm = canvasFrom(c, 500 / Math.max(c.width, c.height));
      return cvFindQuad(CV, sm.getContext('2d').getImageData(0, 0, sm.width, sm.height).data, sm.width, sm.height) || FULL;
    } catch (err) { console.error(err); }
  }
  const small = canvasFrom(c, 320 / Math.max(c.width, c.height));
  const d = small.getContext('2d').getImageData(0, 0, small.width, small.height).data;
  return findQuad(d, small.width, small.height) || FULL;
}

// Recorta o documento pelos 4 cantos e "desentorta" a perspectiva: a saída é só o papel, do tamanho dele.
function warpCrop(src, q) {
  if (CV) { try { return trimDark(cvWarp(CV, src, q, MAX)); } catch (err) { console.error(err); } }
  const P = q.map(([x, y]) => [x * src.width, y * src.height]);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let W = (dist(P[0], P[1]) + dist(P[3], P[2])) / 2, H = (dist(P[0], P[3]) + dist(P[1], P[2])) / 2;
  const s = Math.min(1, MAX / Math.max(W, H));
  W = Math.max(1, Math.round(W * s)); H = Math.max(1, Math.round(H * s));
  const sd = src.getContext('2d').getImageData(0, 0, src.width, src.height);
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const m = solveHomography([[0, 0], [W, 0], [W, H], [0, H]], P);
  out.getContext('2d').putImageData(new ImageData(warpPixels(sd.data, src.width, src.height, m, W, H), W, H), 0, 0);
  return out;
}

// Refaz a página a partir da foto original + cantos + giro.
function rebuild(p) {
  let c = JSON.stringify(p.quad) === JSON.stringify(FULL) ? p.src : warpCrop(p.src, p.quad);
  for (let i = 0; i < p.rot; i++) c = rotate(c);
  p.crop = c; p.out = applyMode(c);
}

// Filtro "documento": divide pelo fundo borrado (tira sombra) e clareia o papel.
function applyMode(crop) {
  if (mode === 'color') return crop;
  const w = crop.width, h = crop.height;
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const ctx = out.getContext('2d');
  ctx.drawImage(crop, 0, 0);
  const img = ctx.getImageData(0, 0, w, h), p = img.data;
  let bg = null;
  if (mode === 'doc') {
    // Fundo = máximo local (papel sem tinta), não média: a média escurecia o fundo onde há muito texto e deixava o texto "falhado".
    const k = canvasFrom(crop, 1 / 8);
    const kd = k.getContext('2d').getImageData(0, 0, k.width, k.height), kp = kd.data;
    const kg = new Uint8Array(k.width * k.height);
    for (let i = 0; i < kg.length; i++) kg[i] = (kp[i * 4] * 77 + kp[i * 4 + 1] * 150 + kp[i * 4 + 2] * 29) >> 8;
    const m = localMax(kg, k.width, k.height, 3);
    for (let i = 0; i < kg.length; i++) kp[i * 4] = kp[i * 4 + 1] = kp[i * 4 + 2] = m[i];
    k.getContext('2d').putImageData(kd, 0, 0);
    const t = document.createElement('canvas'); t.width = w; t.height = h;
    const tc = t.getContext('2d'); tc.imageSmoothingQuality = 'high'; tc.drawImage(k, 0, 0, w, h);
    bg = tc.getImageData(0, 0, w, h).data;
  }
  for (let i = 0; i < p.length; i += 4) {
    let v = (p[i] * 77 + p[i + 1] * 150 + p[i + 2] * 29) >> 8;
    if (bg) {
      const r = v / (bg[i] || 1);                       // 1 = papel, <1 = tinta
      const t = Math.max(0, Math.min(1, (r - 0.4) / 0.5));
      v = 255 * t * t * (3 - 2 * t);                    // curva suave: mantém borda lisa do texto, sem serrilhado
    }
    p[i] = p[i + 1] = p[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

function rotate(c) {
  const o = document.createElement('canvas');
  o.width = c.height; o.height = c.width;
  const x = o.getContext('2d');
  x.translate(o.width, 0); x.rotate(Math.PI / 2); x.drawImage(c, 0, 0);
  return o;
}


// ---------- Histórico (IndexedDB): guarda o PDF pronto + miniatura ----------
const db = new Promise((res, rej) => {
  const r = indexedDB.open('scanner', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id', autoIncrement: true });
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const store = async (mode, fn) => {
  const d = await db;
  return new Promise((res, rej) => {
    const t = d.transaction('docs', mode), q = fn(t.objectStore('docs'));
    t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error);
  });
};
const allDocs = async () => (await store('readonly', s => s.getAll())).sort((a, b) => b.created - a.created);

function show(view) { $('home').hidden = view !== 'home'; $('scan').hidden = view !== 'scan'; }

async function renderHome() {
  const docs = await allDocs();
  $('empty').hidden = docs.length > 0;
  $('docs').replaceChildren(...docs.map(d => {
    const li = document.createElement('li');
    const img = new Image(); img.src = d.thumb;
    const info = document.createElement('div');
    info.innerHTML = '<b></b><small></small>';
    info.firstChild.textContent = d.name;
    info.lastChild.textContent = `${new Date(d.created).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} · ${d.pages} pág.`;
    const sh = document.createElement('button'); sh.textContent = 'Compartilhar';
    sh.onclick = () => share(new File([d.blob], d.name + '.pdf', { type: 'application/pdf' }));
    const del = document.createElement('button'); del.textContent = 'Apagar'; del.className = 'del';
    del.onclick = async () => { if (confirm('Apagar este documento?')) { await store('readwrite', s => s.delete(d.id)); renderHome(); } };
    li.append(img, info, sh, del);
    return li;
  }));
}

// ---------- Tela de digitalização ----------
function render() {
  $('save').disabled = !pages.length;
  $('list').replaceChildren(...pages.map((p, i) => {
    const d = document.createElement('div'); d.className = 'page';
    const img = new Image(); img.src = p.out.toDataURL('image/jpeg', 0.5);
    const row = document.createElement('div');
    for (const [label, fn] of [['Girar', () => { p.rot = (p.rot + 1) % 4; p.crop = rotate(p.crop); p.out = applyMode(p.crop); }],
                               ['Ajustar', () => openEdit(p)],
                               ['Apagar', () => pages.splice(i, 1)]]) {
      const b = document.createElement('button'); b.textContent = label;
      b.onclick = () => { fn(); render(); };
      row.append(b);
    }
    d.append(img, row);
    return d;
  }));
}

// ---------- Câmera ao vivo: contorna o documento na hora; bate a foto sozinha quando o contorno firma ----------
const live = { on: false, stream: null, q: null, still: 0, busy: false };
const QSTEADY = 0.02, STILL_N = 3;   // contorno firme = cantos mexendo < 2% da foto por 3 leituras seguidas
const lcv = document.createElement('canvas'), lctx = lcv.getContext('2d', { willReadFrequently: true });

function drawLive() {
  const o = $('ovl'), x = o.getContext('2d'), v = $('vid');
  o.width = o.clientWidth; o.height = o.clientHeight;
  if (!live.q || !v.videoWidth) return;
  const s = Math.min(o.width / v.videoWidth, o.height / v.videoHeight), w = v.videoWidth * s, h = v.videoHeight * s, ox = (o.width - w) / 2, oy = (o.height - h) / 2;
  const ok = live.still >= STILL_N - 1;
  x.beginPath();
  live.q.forEach(([a, b], i) => x[i ? 'lineTo' : 'moveTo'](ox + a * w, oy + b * h));
  x.closePath();
  x.fillStyle = ok ? 'rgba(34,197,94,.22)' : 'rgba(37,99,235,.18)'; x.fill();
  x.lineWidth = 4; x.lineJoin = 'round'; x.strokeStyle = ok ? '#22c55e' : '#3b82f6'; x.stroke();
}

async function liveLoop() {
  const v = $('vid');
  while (live.on) {
    if (CV && v.videoWidth && !live.busy) {
      const s = 500 / Math.max(v.videoWidth, v.videoHeight);
      lcv.width = Math.round(v.videoWidth * s); lcv.height = Math.round(v.videoHeight * s);
      lctx.drawImage(v, 0, 0, lcv.width, lcv.height);
      let q = null;
      try { q = cvFindQuad(CV, lctx.getImageData(0, 0, lcv.width, lcv.height).data, lcv.width, lcv.height); } catch (e) { console.error(e); }
      if (!live.on) break;
      const moved = q && live.q ? Math.max(...q.map((p, i) => Math.hypot(p[0] - live.q[i][0], p[1] - live.q[i][1]))) : 1;
      live.still = q && moved < QSTEADY ? live.still + 1 : 0;
      live.q = q;
      $('lhint').textContent = !q ? 'Aponte para o documento' : live.still >= STILL_N - 1 ? ($('lauto').classList.contains('on') ? 'Segure firme…' : 'Toque no botão para fotografar') : 'Enquadrando…';
      drawLive();
      if (q && live.still >= STILL_N && $('lauto').classList.contains('on')) { shoot(); break; }
    }
    await new Promise(r => setTimeout(r, 60));
  }
}

async function openLive() {
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return $('in-cam').click();
  try {
    live.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
  } catch (err) { return $('in-cam').click(); }   // sem permissão/câmera: cai na câmera nativa
  $('vid').srcObject = live.stream;
  $('live').hidden = false;
  Object.assign(live, { on: true, q: null, still: 0, busy: false });
  $('lhint').textContent = 'Aponte para o documento';
  try { await $('vid').play(); } catch (e) { /* autoplay já cuida */ }
  if (!CV) cvReady();
  liveLoop();
}

function closeLive() {
  live.on = false;
  if (live.stream) live.stream.getTracks().forEach(t => t.stop());
  live.stream = null; $('vid').srcObject = null; $('live').hidden = true;
}

async function shoot() {
  if (!live.on) return;
  const v = $('vid'), q = live.q;
  live.on = false;                       // pára a leitura ao vivo
  $('lhint').textContent = 'Processando…';
  const s = Math.min(1, MAX / Math.max(v.videoWidth, v.videoHeight));
  const src = document.createElement('canvas');
  src.width = Math.round(v.videoWidth * s); src.height = Math.round(v.videoHeight * s);
  src.getContext('2d').drawImage(v, 0, 0, src.width, src.height);
  closeLive();
  show('scan'); say('Processando…');
  try {
    const quad = q || await autoQuad(src);   // o contorno que o usuário viu na tela é o que vale; sem contorno, lê a foto
    const p = { src, quad, rot: 0 };
    rebuild(p); pages.push(p);
    say(`${pages.length} página(s)`);
  } catch (err) { console.error(err); say('Não consegui processar a foto.'); }
  render();
}

document.addEventListener('visibilitychange', () => { if (document.hidden && live.on) { closeLive(); if (!pages.length) show('home'); } });   // app em segundo plano: solta a câmera
$('shot').onclick = shoot;
$('lauto').onclick = () => $('lauto').classList.toggle('on');
$('lclose').onclick = () => { closeLive(); if (!pages.length) show('home'); };
$('new').onclick = () => { pages.length = 0; render(); say(''); show('scan'); openLive(); };
$('cam').onclick = openLive;
$('back').onclick = () => { if (!pages.length || confirm('Descartar esta digitalização?')) { show('home'); renderHome(); } };

$('in-cam').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) { if (!pages.length) { show('home'); } return; }   // cancelou a primeira foto: volta ao início
  say('Processando…');
  try {
    const img = new Image();
    img.src = URL.createObjectURL(f);
    await img.decode();
    const src = canvasFrom(img, Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight)));
    URL.revokeObjectURL(img.src);
    const p = { src, quad: await autoQuad(src), rot: 0 };
    rebuild(p); pages.push(p);
    say(JSON.stringify(p.quad) === JSON.stringify(FULL) ? 'Não achei bordas para recortar (ou o documento já ocupa a foto). Toque em Ajustar se precisar.' : `${pages.length} página(s)`);
  } catch (err) { say('Não consegui abrir a foto.'); }
  render();
};

document.querySelectorAll('#modes button').forEach(b => b.onclick = () => {
  mode = b.dataset.m;
  document.querySelectorAll('#modes button').forEach(x => x.classList.toggle('on', x === b));
  pages.forEach(p => { p.out = applyMode(p.crop); });
  render();
});

async function makePdf() {
  const parts = [];
  for (const p of pages) {
    const blob = await new Promise(r => p.out.toBlob(r, 'image/jpeg', 0.92));
    parts.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), w: p.out.width, h: p.out.height });
  }
  return new Blob([buildPdf(parts)], { type: 'application/pdf' });
}

async function share(file) {
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); }
  } catch (err) { if (err.name !== 'AbortError') say('Não foi possível compartilhar.'); }  // AbortError = usuário fechou a folha
}

$('save').onclick = async () => {
  say('Gerando PDF…');
  const blob = await makePdf();
  const t = new Date(), z = n => String(n).padStart(2, '0');
  const name = `Documento ${z(t.getDate())}-${z(t.getMonth() + 1)}-${t.getFullYear()} ${z(t.getHours())}h${z(t.getMinutes())}`;
  const thumb = pages[0].out.toDataURL('image/jpeg', 0.4);
  await store('readwrite', s => s.add({ name, created: Date.now(), pages: pages.length, thumb, blob }));
  pages.length = 0; render(); say('');
  show('home'); renderHome();
  await share(new File([blob], name + '.pdf', { type: 'application/pdf' }));
};

// ---------- Ajuste manual dos cantos ----------
let ed = null;
function drawEdit() {
  const cv = $('ecv'), x = cv.getContext('2d');
  x.drawImage(ed.p.src, 0, 0, cv.width, cv.height);
  x.beginPath();
  ed.q.forEach(([a, b], i) => x[i ? 'lineTo' : 'moveTo'](a * cv.width, b * cv.height));
  x.closePath(); x.lineWidth = 3; x.strokeStyle = '#2563eb'; x.stroke();
  ed.q.forEach(([a, b]) => { x.beginPath(); x.arc(a * cv.width, b * cv.height, 16, 0, 7); x.fillStyle = 'rgba(37,99,235,.35)'; x.fill(); x.stroke(); });
}
function openEdit(p) {
  ed = { p, q: p.quad.map(a => [...a]), drag: -1 };
  $('edit').hidden = false;
  const cv = $('ecv'), s = Math.min((innerWidth - 24) / p.src.width, (innerHeight - 190) / p.src.height);
  cv.width = Math.round(p.src.width * s); cv.height = Math.round(p.src.height * s);
  drawEdit();
}
const at = e => { const r = $('ecv').getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
$('ecv').onpointerdown = e => {
  const [px, py] = at(e), r = $('ecv').getBoundingClientRect();
  const d = ed.q.map(([a, b]) => Math.hypot((a - px) * r.width, (b - py) * r.height));
  const m = Math.min(...d);
  if (m < 48) { ed.drag = d.indexOf(m); $('ecv').setPointerCapture(e.pointerId); }
};
$('ecv').onpointermove = e => {
  if (ed.drag < 0) return;
  const [px, py] = at(e);
  ed.q[ed.drag] = [Math.min(1, Math.max(0, px)), Math.min(1, Math.max(0, py))];
  drawEdit();
};
$('ecv').onpointerup = () => { if (ed) ed.drag = -1; };
$('ecancel').onclick = () => { $('edit').hidden = true; ed = null; };
$('eauto').onclick = async () => { ed.q = await autoQuad(ed.p.src); say(''); drawEdit(); };
$('eok').onclick = () => { ed.p.quad = ed.q; rebuild(ed.p); $('edit').hidden = true; ed = null; render(); };

if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;           // só recarrega quando é uma atualização, não na 1ª instalação
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && $('scan').hidden && $('edit').hidden && $('live').hidden) location.reload(); });
  navigator.serviceWorker.register('sw.js');
}
show('home'); renderHome(); render();
setVer('leitor de documentos: carregando…');
setTimeout(cvReady, 1500);   // já baixa o OpenCV em segundo plano, antes da 1ª foto
