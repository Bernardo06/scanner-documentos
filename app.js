const MAX = 2200;          // lado maior em px; ~190 dpi numa folha A4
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
    const k = canvasFrom(crop, 1 / 16);                 // reduzir e ampliar = desfoque barato
    const t = document.createElement('canvas'); t.width = w; t.height = h;
    const tc = t.getContext('2d'); tc.imageSmoothingQuality = 'high'; tc.drawImage(k, 0, 0, w, h);
    bg = tc.getImageData(0, 0, w, h).data;
  }
  for (let i = 0; i < p.length; i += 4) {
    let v = (p[i] * 77 + p[i + 1] * 150 + p[i + 2] * 29) >> 8;
    if (bg) {
      const b = ((bg[i] * 77 + bg[i + 1] * 150 + bg[i + 2] * 29) >> 8) || 1;
      const r = v / b;                                  // 1 = papel, <1 = tinta
      v = Math.max(0, Math.min(255, ((r - 0.55) / 0.35) * 255));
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

function render() {
  $('empty').hidden = pages.length > 0;
  $('share').disabled = $('dl').disabled = !pages.length;
  $('list').replaceChildren(...pages.map((p, i) => {
    const d = document.createElement('div'); d.className = 'page';
    const img = new Image(); img.src = p.out.toDataURL('image/jpeg', 0.5);
    const row = document.createElement('div');
    for (const [label, fn] of [['⟳', () => { p.crop = rotate(p.crop); p.out = applyMode(p.crop); }],
                               ['🗑', () => pages.splice(i, 1)]]) {
      const b = document.createElement('button'); b.textContent = label;
      b.onclick = () => { fn(); render(); };
      row.append(b);
    }
    d.append(img, row);
    return d;
  }));
}

$('cam').onclick = () => $('in-cam').click();
$('in-cam').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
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

async function makeFile() {
  say('Gerando PDF…');
  const parts = [];
  for (const p of pages) {
    const blob = await new Promise(r => p.out.toBlob(r, 'image/jpeg', 0.85));
    parts.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), w: p.out.width, h: p.out.height });
  }
  const t = new Date(), z = n => String(n).padStart(2, '0');
  const name = `Documento-${t.getFullYear()}-${z(t.getMonth() + 1)}-${z(t.getDate())}-${z(t.getHours())}${z(t.getMinutes())}.pdf`;
  say('');
  return new File([buildPdf(parts)], name, { type: 'application/pdf' });
}

function download(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

$('dl').onclick = async () => download(await makeFile());
$('share').onclick = async () => {
  const file = await makeFile();
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file] });
    else download(file);
  } catch (err) { if (err.name !== 'AbortError') download(file); }  // AbortError = usuário fechou a folha
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
render();
