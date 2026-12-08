const MAX = 2800;          // lado maior em px; ~240 dpi numa folha A4
const pages = [];          // {crop: canvas, out: canvas}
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

function autoCrop(c) {
  const s = 200 / Math.max(c.width, c.height);
  const small = canvasFrom(c, s);
  const d = small.getContext('2d').getImageData(0, 0, small.width, small.height).data;
  const g = new Uint8Array(small.width * small.height);
  for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
  const b = paperBox(g, small.width, small.height);
  if (!b) return c;
  const o = document.createElement('canvas');
  o.width = Math.round(b.w * c.width); o.height = Math.round(b.h * c.height);
  o.getContext('2d').drawImage(c, b.x * c.width, b.y * c.height, o.width, o.height, 0, 0, o.width, o.height);
  return o;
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
    for (const [label, fn] of [['Girar', () => { p.crop = rotate(p.crop); p.out = applyMode(p.crop); }],
                               ['Apagar', () => pages.splice(i, 1)]]) {
      const b = document.createElement('button'); b.textContent = label;
      b.onclick = () => { fn(); render(); };
      row.append(b);
    }
    d.append(img, row);
    return d;
  }));
}

$('new').onclick = () => { pages.length = 0; render(); say(''); show('scan'); $('in-cam').click(); };
$('cam').onclick = () => $('in-cam').click();
$('back').onclick = () => { if (!pages.length || confirm('Descartar esta digitalização?')) { show('home'); renderHome(); } };

$('in-cam').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) { if (!pages.length) { show('home'); } return; }   // cancelou a primeira foto: volta ao início
  say('Processando…');
  try {
    const img = new Image();
    img.src = URL.createObjectURL(f);
    await img.decode();
    const crop = autoCrop(canvasFrom(img, Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight))));
    URL.revokeObjectURL(img.src);
    pages.push({ crop, out: applyMode(crop) });
    say(`${pages.length} página(s)`);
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

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
show('home'); renderHome(); render();
