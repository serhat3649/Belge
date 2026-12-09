/* PDF: görüntüleme, arama, yazı/kalem notu, imza ve kaşe, sayfa döndürme/silme/taşıma,
   PDF ve fotoğraf ekleme, sayfa ayırma, küçültme. */
'use strict';

pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';

const COLORS = ['#d32f2f', '#1565c0', '#000000', '#2e7d32'];
const ASCENT = 0.946;   // DejaVu Sans, satır yüksekliği 1.2 iken ilk taban çizgisi (em)
const LINE = 1.2;
const A4 = [595.28, 841.89];

App.editors.pdf = {
  async open(bytes) {
    const ed = new PdfEditor();
    await ed.append(bytes);
    ed.mount();
    return ed;
  },
};

/* Kanvas listesinden her biri bir A4 sayfa olan PDF üretir (fotoğraf/tarama için). */
async function canvasesToPdf(canvases) {
  const out = await PDFLib.PDFDocument.create();
  for (const c of canvases) {
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    const img = await out.embedJpg(await blob.arrayBuffer());
    const [pw, ph] = c.width > c.height ? [A4[1], A4[0]] : A4;
    const k = Math.min(pw / c.width, ph / c.height);
    const w = c.width * k;
    const h = c.height * k;
    out.addPage([pw, ph]).drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  }
  return out.save();
}

/* İmza ve kaşe kitaplığı (telefonda saklanır). */
const Stamps = {
  KEY: 'stamps',
  list() { try { return JSON.parse(localStorage.getItem(this.KEY)) || []; } catch { return []; } },
  store(l) { localStorage.setItem(this.KEY, JSON.stringify(l)); },
  add(s) {
    try { this.store([s, ...this.list()].slice(0, 8)); return true; } catch { return false; }
  },
  remove(i) { const l = this.list(); l.splice(i, 1); this.store(l); },
};

/* Kanvasın boş (saydam) kenarlarını kırpar. */
function trimCanvas(c) {
  const { data, width, height } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (data[(y * width + x) * 4 + 3] > 0) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  if (x1 < 0) return null;
  const pad = 4;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
  const o = el('canvas');
  o.width = x1 - x0 + 1;
  o.height = y1 - y0 + 1;
  o.getContext('2d').drawImage(c, x0, y0, o.width, o.height, 0, 0, o.width, o.height);
  return o;
}

/* PDF baytlarını sayfa sayfa beyaz zeminli kanvaslara çizer → [{canvas, size: [genişlik, yükseklik] (pt)}] */
async function renderPdf(bytes, dpi) {
  const doc = await pdfjsLib.getDocument({ data: bytes.slice(), cMapUrl: 'lib/cmaps/', cMapPacked: true, standardFontDataUrl: 'lib/standard_fonts/' }).promise;
  const out = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const v1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: dpi / 72 });
      const c = el('canvas');
      c.width = Math.ceil(vp.width);
      c.height = Math.ceil(vp.height);
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      out.push({ canvas: c, size: [v1.width, v1.height] });
    }
  } finally { doc.destroy(); }
  return out;
}

/* "1-3, 5" → [0,1,2,4] (sayfa sayısı içinde kalanlar) */
function parsePages(text, count) {
  const out = new Set();
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return null;
    const a = +m[1];
    const b = m[2] ? +m[2] : a;
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= count) out.add(i - 1);
  }
  return [...out].sort((x, y) => x - y);
}

class PdfEditor {
  constructor() {
    this.mime = MIME.pdf;
    this.dirty = false;
    this.sources = [];      // {bytes, doc}
    this.pages = [];        // {src, idx, pp, rot, deleted, texts[], strokes[], images[], hits[], el, vp}
    this.zoom = 1;
    this.mode = 'view';
    this.color = COLORS[0];
    this.size = 12;
    this.stamp = null;      // yerleştirilecek imza/kaşe {src, ratio, w}
    // Geri/ileri: sayfa sırası, döndürme, silme ve notların kopyası
    this.history = new History(
      () => this.pages.map((p) => ({ p, rot: p.rot, deleted: p.deleted, texts: p.texts.map((t) => ({ ...t })),
        strokes: p.strokes.map((k) => ({ ...k, pts: k.pts.slice() })), images: p.images.map((i) => ({ ...i })) })),
      (snap) => {
        this.pages = snap.map(({ p, ...st }) => Object.assign(p, st));
        this.layout();
      });
  }

  async append(bytes) {
    const doc = await pdfjsLib.getDocument({
      data: bytes.slice(),
      cMapUrl: 'lib/cmaps/', cMapPacked: true,
      standardFontDataUrl: 'lib/standard_fonts/',
    }).promise;
    const src = this.sources.push({ bytes, doc }) - 1;
    for (let i = 0; i < doc.numPages; i++) {
      this.pages.push({ src, idx: i, pp: await doc.getPage(i + 1), rot: 0, deleted: false, texts: [], strokes: [], images: [], hits: [] });
    }
    if (this.box) this.layout();
  }

  mount() {
    const T = (icon, label, m) => App.tool(icon, label, () => this.setMode(m), 'mode');
    this.btnView = T('hand-move', 'Gez', 'view');
    this.btnView.classList.add('on');
    T('text-size', 'Yazı', 'text');
    T('pencil', 'Kalem', 'pen');
    App.tool('signature', 'İmza', () => this.chooseStamp(), 'mode');
    T('eraser', 'Sil', 'erase');

    App.menuItem('Sayfaları düzenle (döndür, taşı, sil)', () => this.setModeButton('pages'), 'files');
    App.menuItem('PDF ya da fotoğraf ekle', () => this.addMore(), 'plus');
    App.menuItem('Ara', () => this.search(), 'search');
    App.menuItem('Yazı ve kalem rengi', () => this.pickColor(), 'palette');
    App.menuItem('Sayfa ayır', () => this.split(), 'scissors');
    App.menuItem('Küçült', () => this.compress(), 'arrows-minimize');
    App.menuItem('Yazı tanı (OCR)', () => this.ocr(), 'file-search');

    this.box = el('div', { class: 'pdf' });
    $('#view').append(this.box);
    App.pinchZoom($('#view'), this.box, { get: () => this.zoom, set: (z) => this.setZoom(z), min: 0.5, max: 4, relative: true });
    this.obs = new IntersectionObserver((ents) => ents.forEach((e) => e.isIntersecting && this.draw(e.target.page)), { root: $('#view'), rootMargin: '600px' });
    this.layout();
  }

  destroy() {
    this.obs.disconnect();
    this.sources.forEach((s) => s.doc.destroy());
  }

  setMode(m) {
    this.mode = m;
    if (m === 'erase') App.hint('pdfsil', 'Silmek istediğin yazıya, çizime ya da imzaya dokun');
    if (m === 'pages') App.hint('pdfsayfa', 'Sayfanın sağ üstündeki düğmelerle döndür, taşı ya da sil. Bitince Gez\'e dokun.');
    $('#view').className = 'mode-' + m;
    this.layout();
  }

  setZoom(z) {
    const v = $('#view');
    const ratio = v.scrollTop / (v.scrollHeight || 1);
    this.zoom = Math.min(4, Math.max(0.5, z));
    this.layout();
    v.scrollTop = ratio * v.scrollHeight;
  }

  /* Tüm sayfaların kutularını boyutlarıyla kurar; çizim görünür oldukça yapılır. */
  layout() {
    this.obs.disconnect();
    this.box.innerHTML = '';
    const width = $('#view').clientWidth - 16;
    let no = 0;
    this.pages.forEach((p, i) => {
      const rotation = (p.pp.rotate + p.rot) % 360;
      const base = p.pp.getViewport({ scale: 1, rotation });
      p.vp = p.pp.getViewport({ scale: (width / base.width) * this.zoom, rotation });
      const box = el('div', { class: 'page' + (p.deleted ? ' deleted' : '') });
      box.style.width = p.vp.width + 'px';
      box.style.height = p.vp.height + 'px';
      box.page = p;
      p.el = box;
      p.drawn = false;
      box.append(el('span', { class: 'no', text: p.deleted ? 'silinecek' : String(++no) }));
      const layer = el('div', { class: 'layer' });
      box.append(layer);
      this.bindLayer(p, layer);
      if (this.mode === 'pages') box.append(this.pageOps(p, i));
      this.box.append(box);
      this.obs.observe(box);
    });
  }

  pageOps(p, i) {
    const act = (fn) => () => { this.history.push(); fn(); this.dirty = true; this.layout(); };
    return el('div', { class: 'ops' },
      el('button', { 'aria-label': 'Döndür', onclick: act(() => { p.rot = (p.rot + 90) % 360; }) }, ic('rotate-clockwise')),
      el('button', { 'aria-label': 'Yukarı', onclick: act(() => i > 0 && this.pages.splice(i - 1, 0, ...this.pages.splice(i, 1))) }, ic('arrow-up')),
      el('button', { 'aria-label': 'Aşağı', onclick: act(() => i < this.pages.length - 1 && this.pages.splice(i + 1, 0, ...this.pages.splice(i, 1))) }, ic('arrow-down')),
      el('button', { 'aria-label': p.deleted ? 'Geri getir' : 'Sil', onclick: act(() => { p.deleted = !p.deleted; }) }, ic(p.deleted ? 'restore' : 'trash')));
  }

  async draw(p) {
    if (p.drawn) return;
    p.drawn = true;
    const vp = p.vp;
    const dpr = window.devicePixelRatio || 1;
    const c = el('canvas');
    c.width = Math.floor(vp.width * dpr);
    c.height = Math.floor(vp.height * dpr);
    p.el.prepend(c);
    await p.pp.render({ canvasContext: c.getContext('2d'), viewport: vp, transform: [dpr, 0, 0, dpr, 0, 0] }).promise;
    this.paintNotes(p);
  }

  /* Notları, imzaları ve arama vurgularını sayfa üstüne çizer (PDF → ekran koordinatı). */
  paintNotes(p) {
    const box = p.el;
    const vp = p.vp;
    box.querySelectorAll('.ann, .hit, svg').forEach((x) => x.remove());
    const layer = box.querySelector('.layer');
    const rotate = (o) => `rotate(${vp.rotation - o.rot}deg)`;

    for (const h of p.hits) {
      const pts = h.map(([x, y]) => vp.convertToViewportPoint(x, y));
      const xs = pts.map((q) => q[0]);
      const ys = pts.map((q) => q[1]);
      const d = el('div', { class: 'hit' });
      Object.assign(d.style, { left: Math.min(...xs) + 'px', top: Math.min(...ys) + 'px', width: Math.max(...xs) - Math.min(...xs) + 'px', height: Math.max(...ys) - Math.min(...ys) + 'px' });
      layer.append(d);
    }
    for (const im of p.images) {
      const [x, y] = vp.convertToViewportPoint(im.x, im.y);
      const d = el('img', { class: 'ann', src: im.src });
      Object.assign(d.style, { left: x + 'px', top: y + 'px', width: im.w * vp.scale + 'px', height: im.h * vp.scale + 'px', transform: rotate(im) });
      d.onclick = (e) => { if (this.mode === 'sign') { e.stopPropagation(); this.editImage(p, im); } };
      layer.append(d);
    }
    for (const t of p.texts) {
      const [x, y] = vp.convertToViewportPoint(t.x, t.y);
      const d = el('div', { class: 'ann', text: t.text });
      Object.assign(d.style, { left: x + 'px', top: y + 'px', color: t.color, fontSize: t.size * vp.scale + 'px', transform: rotate(t) });
      d.onclick = (e) => { if (this.mode === 'text') { e.stopPropagation(); this.editText(p, t); } };
      layer.append(d);
    }
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const s of p.strokes) {
      const pl = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      pl.setAttribute('points', s.pts.map(([x, y]) => vp.convertToViewportPoint(x, y).join(',')).join(' '));
      pl.setAttribute('fill', 'none');
      pl.setAttribute('stroke', s.color);
      pl.setAttribute('stroke-width', s.w * vp.scale);
      pl.setAttribute('stroke-linecap', 'round');
      pl.setAttribute('stroke-linejoin', 'round');
      svg.append(pl);
    }
    box.append(svg);
  }

  bindLayer(p, layer) {
    const at = (e) => {
      const r = layer.getBoundingClientRect();
      return p.vp.convertToPdfPoint(e.clientX - r.left, e.clientY - r.top);
    };
    layer.addEventListener('click', (e) => {
      if (p.deleted) return;
      const [x, y] = at(e);
      if (this.mode === 'text') this.editText(p, { x, y, rot: p.vp.rotation, text: '', size: this.size, color: this.color }, true);
      if (this.mode === 'sign' && this.stamp) this.placeStamp(p, x, y);
      if (this.mode === 'erase') { const r = layer.getBoundingClientRect(); this.erase(p, e.clientX - r.left, e.clientY - r.top); }
    });

    let cur = null;
    layer.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'pen' || p.deleted || !e.isPrimary) return;
      layer.setPointerCapture(e.pointerId);
      cur = { pts: [], w: 2, color: this.color };
      this.history.push();
      p.strokes.push(cur);
      add(e);
    });
    layer.addEventListener('pointermove', (e) => cur && e.isPrimary && add(e));
    const end = () => { if (cur) { cur = null; this.dirty = true; } };
    layer.addEventListener('pointerup', end);
    layer.addEventListener('pointercancel', end);
    const add = (e) => {
      cur.pts.push(at(e));
      this.paintNotes(p);
    };
  }

  async editText(p, t, isNew) {
    const ta = el('textarea', { rows: 3, placeholder: 'Not yaz…' });
    ta.value = t.text;
    const size = el('select');
    [8, 10, 12, 14, 18, 24, 32].forEach((s) => size.append(el('option', { value: s, text: s + ' pt' })));
    size.value = t.size;
    const body = el('div', {}, ta, el('div', { class: 'row', style: 'margin-top:10px' }, el('label', { text: 'Boyut' }), size));
    const btns = [{ text: 'Vazgeç', value: null }, { text: 'Tamam', value: 'ok', primary: true }];
    if (!isNew) btns.unshift({ text: 'Sil', value: 'del' });
    const r = await App.modal(body, btns);
    if (r === 'del') {
      this.history.push();
      p.texts.splice(p.texts.indexOf(t), 1);
    } else if (r === 'ok' && ta.value.trim()) {
      this.history.push();
      t.text = ta.value.replace(/\s+$/, '');
      t.size = this.size = +size.value;
      if (isNew) p.texts.push(t);
    } else return;
    this.dirty = true;
    this.paintNotes(p);
  }

  /* ---------- imza ve kaşe ---------- */

  async chooseStamp() {
    for (;;) {
      const list = Stamps.list();
      const grid = el('div', { class: 'stamps' });
      list.forEach((s, i) => grid.append(el('div', { class: 'stamp' },
        el('img', { src: s.src, onclick: () => App.modalDone('use:' + i) }),
        el('button', { class: 'x', 'aria-label': 'Sil', onclick: () => App.modalDone('del:' + i) }, ic('x')))));
      const body = el('div', {}, el('label', { text: list.length ? 'Koymak istediğini seç' : 'Henüz kayıtlı imza ya da kaşe yok' }), grid);
      const r = await App.modal(body, [
        { text: 'Kapat', value: null },
        { text: 'Resimden', value: 'pick' },
        { text: 'İmza çiz', value: 'draw', primary: true },
      ]);
      if (!r) return this.setModeButton('view');
      if (r.startsWith('del:')) { Stamps.remove(+r.slice(4)); continue; }
      let s = r.startsWith('use:') ? list[+r.slice(4)] : r === 'draw' ? await this.drawSignature() : await this.pickStampImage();
      if (!s) continue;
      if (!r.startsWith('use:') && !Stamps.add(s)) App.toast('Kitaplığa sığmadı, yalnız bu belgede kullanılacak');
      this.stamp = s;
      this.setMode('sign');
      App.hint('pdfimza', 'Koymak istediğin yere dokun (her dokunuş bir tane koyar)');
      return;
    }
  }

  /* Modu menüden ya da koddan değiştirirken alt çubukta doğru düğme seçili görünsün. */
  setModeButton(m) {
    App.select('mode', m === 'view' ? this.btnView : null);
    this.setMode(m);
  }

  async drawSignature() {
    const c = el('canvas', { class: 'sigpad' });
    const body = el('div', {}, el('label', { text: 'Parmağınla imzanı at' }), c,
      el('div', { class: 'row' }, el('button', { text: 'Temizle', onclick: () => c.getContext('2d').clearRect(0, 0, c.width, c.height) })));
    setTimeout(() => {
      c.width = c.clientWidth * 2;
      c.height = c.clientHeight * 2;
      const g = c.getContext('2d');
      g.lineWidth = 5; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#0d2a6b';
      let last = null;
      const pos = (e) => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * 2, (e.clientY - r.top) * 2]; };
      c.onpointerdown = (e) => { c.setPointerCapture(e.pointerId); last = pos(e); };
      c.onpointermove = (e) => { if (!last) return; const q = pos(e); g.beginPath(); g.moveTo(...last); g.lineTo(...q); g.stroke(); last = q; };
      c.onpointerup = () => { last = null; };
    }, 0);
    const r = await App.modal(body, [{ text: 'Vazgeç', value: null }, { text: 'Kaydet', value: 'ok', primary: true }]);
    const t = r === 'ok' && trimCanvas(c);
    if (!t) return null;
    return { src: t.toDataURL('image/png'), ratio: t.width / t.height, w: 120 };
  }

  async pickStampImage() {
    const [f] = await App.pick('stamp', MIME.images);
    if (!f) return null;
    const c = toCanvas(await loadBitmap(f), 800);
    const png = /png|webp/.test(f.mime);
    return { src: png ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.85), ratio: c.width / c.height, w: 150 };
  }

  placeStamp(p, x, y) {
    const s = this.stamp;
    const im = { x, y, w: s.w, h: s.w / s.ratio, rot: p.vp.rotation, src: s.src };
    // Dokunulan nokta resmin ortası olsun.
    const a = im.rot * Math.PI / 180;
    const right = [Math.cos(a), Math.sin(a)];
    const down = [Math.sin(a), -Math.cos(a)];
    im.x -= right[0] * im.w / 2 + down[0] * im.h / 2;
    im.y -= right[1] * im.w / 2 + down[1] * im.h / 2;
    this.history.push();
    p.images.push(im);
    this.dirty = true;
    this.paintNotes(p);
  }

  async editImage(p, im) {
    const range = el('input', { type: 'range', min: 30, max: 400, value: Math.round(im.w) });
    const r = await App.modal(el('div', {}, el('label', { text: 'Boyut' }), range), [
      { text: 'Sil', value: 'del' }, { text: 'Vazgeç', value: null }, { text: 'Tamam', value: 'ok', primary: true },
    ]);
    if (!r) return;
    this.history.push();
    if (r === 'del') p.images.splice(p.images.indexOf(im), 1);
    else { const k = +range.value / im.w; im.w *= k; im.h *= k; }
    this.dirty = true;
    this.paintNotes(p);
  }

  /* ---------- arama ---------- */

  async search() {
    const q = await App.ask('PDF içinde ara', this.lastQuery || '', 'Aranacak kelime');
    this.pages.forEach((p) => { p.hits = []; });
    this.lastQuery = q;
    if (!q) { this.pages.forEach((p) => p.drawn && this.paintNotes(p)); return; }
    const needle = q.toLocaleLowerCase('tr');
    const found = [];
    await App.busy(async () => {
      let no = 0;
      for (const p of this.pages) {
        if (!p.deleted) no++;
        const tc = await p.pp.getTextContent();
        for (const it of tc.items) {
          if (!it.str || !it.str.toLocaleLowerCase('tr').includes(needle)) continue;
          const t = it.transform;
          const fs = Math.hypot(t[2], t[3]);
          const dir = [t[0] / Math.hypot(t[0], t[1]), t[1] / Math.hypot(t[0], t[1])];
          const up = [t[2] / fs, t[3] / fs];
          const o = [t[4] - up[0] * fs * 0.25, t[5] - up[1] * fs * 0.25];
          const w = it.width;
          p.hits.push([o, [o[0] + dir[0] * w, o[1] + dir[1] * w], [o[0] + dir[0] * w + up[0] * fs * 1.2, o[1] + dir[1] * w + up[1] * fs * 1.2], [o[0] + up[0] * fs * 1.2, o[1] + up[1] * fs * 1.2]]);
        }
        if (p.hits.length) found.push({ p, no: p.deleted ? '-' : no });
        if (p.drawn) this.paintNotes(p);
      }
    });
    if (!found.length) return App.toast('Bulunamadı');
    const pick = found.length === 1 ? found[0] : await App.choose(`"${q}" ${found.length} sayfada bulundu`,
      found.map((f) => ({ text: `Sayfa ${f.no} — ${f.p.hits.length} yerde`, value: f })));
    if (pick) pick.p.el.scrollIntoView({ block: 'start' });
  }

  /* ---------- ekleme, ayırma, küçültme ---------- */

  async addMore() {
    const r = await App.choose('Sona ekle', [
      { icon: 'file-type-pdf', text: 'PDF dosyası', value: 'pdf' },
      { icon: 'photo', text: 'Galeriden fotoğraf', value: 'gallery' },
      { icon: 'camera', text: 'Kamerayla çek', value: 'camera' },
    ]);
    if (!r) return;
    const files = r === 'pdf' ? await App.pick('pdfadd', [MIME.pdf], true)
      : r === 'gallery' ? await App.pick('imgadd', MIME.images, true) : await App.camera('imgadd');
    if (!files.length) return;
    this.history.push();
    await App.busy(async () => {
      if (r === 'pdf') for (const f of files) await this.append(await App.load(f));
      else {
        const canvases = [];
        for (const f of files) canvases.push(toCanvas(await loadBitmap(f), 2000));
        await this.append(await canvasesToPdf(canvases));
      }
    });
    this.dirty = true;
    this.pages[this.pages.length - 1].el.scrollIntoView({ block: 'start' });
  }

  async split() {
    const count = this.pages.filter((p) => !p.deleted).length;
    const text = await App.ask(`Ayrı dosya yapılacak sayfalar (toplam ${count})`, '', 'Örn: 1-3, 5');
    if (!text) return;
    const only = parsePages(text, count);
    if (!only || !only.length) return App.toast('Sayfa numaralarını anlayamadım');
    await App.busy(async () => {
      const bytes = await this.build(new Set(only));
      App.exportFile(`${baseName(App.info.name)}_sayfa_${text.replace(/\s/g, '')}.pdf`, MIME.pdf, bytes);
    });
  }

  async compress() {
    const dpi = await App.choose('Küçültme (sayfalar resme çevrilir, metin seçilemez olur)', [
      { text: 'Az — iyi kalite (150 dpi)', value: 150 },
      { text: 'Orta (110 dpi)', value: 110 },
      { text: 'Güçlü — en küçük (80 dpi)', value: 80 },
    ]);
    if (!dpi) return;
    await App.busy(async () => {
      const full = await this.build();
      const pages = await renderPdf(full, dpi);
      const out = await PDFLib.PDFDocument.create();
      for (const { canvas, size } of pages) {
        const img = await out.embedJpg(await (await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.6))).arrayBuffer());
        out.addPage(size).drawImage(img, { x: 0, y: 0, width: size[0], height: size[1] });
      }
      const small = await out.save();
      if (small.length >= full.length) return App.toast(`Küçülmedi (${fmtSize(full.length)}), dosya zaten küçük`);
      App.toast(`${fmtSize(full.length)} → ${fmtSize(small.length)}`);
      App.exportFile(baseName(App.info.name) + '_kucuk.pdf', MIME.pdf, small);
    });
  }

  /* Taranmış PDF'teki yazıyı tanır: metni göster/kopyala/Word ya da aranabilir PDF. */
  async ocr() {
    const r = await App.choose('Yazı tanıma (taranmış sayfalar için)', [
      { icon: 'file-text', text: 'Yazıyı göster, kopyala ya da Word yap', value: 'text' },
      { icon: 'file-search', text: 'Aranabilir PDF olarak kaydet', value: 'pdf' },
    ]);
    if (!r) return;
    let text = null;
    await App.busy(async () => {
      App.progress('Sayfalar hazırlanıyor…');
      const pages = await renderPdf(await this.build(), 220);
      const canvases = pages.map((p) => p.canvas);
      const res = await Ocr.readAll(canvases);
      if (r === 'pdf') App.exportFile(baseName(App.info.name) + '_aranabilir.pdf', MIME.pdf, await Ocr.searchablePdf(canvases, res, pages.map((p) => p.size)));
      else text = res.map((x) => x.text).join('\n\n');
    });
    if (text !== null) Ocr.showText(text, baseName(App.info.name));
  }

  async pickColor() {
    const row = el('div', { class: 'row' });
    COLORS.forEach((c) => {
      row.append(el('button', { class: 'swatch' + (c === this.color ? ' on' : ''), style: 'background:' + c, onclick: () => App.modalDone(c) }));
    });
    const c = await App.modal(el('div', {}, el('label', { text: 'Yazı ve kalem rengi' }), row), [{ text: 'Kapat', value: null }]);
    if (c) this.color = c;
  }

  /* Dokunulan sayfadaki en üstteki notu (yazı, imza/kaşe, kalem çizgisi) siler. */
  erase(p, X, Y) {
    const vp = p.vp;
    const V = (x, y) => vp.convertToViewportPoint(x, y);
    // Nesnenin dört köşesi (PDF uzayında sağ/aşağı yönleriyle) → ekran
    const box = (o, w, h) => {
      const a = o.rot * Math.PI / 180;
      const r = [Math.cos(a), Math.sin(a)];
      const d = [Math.sin(a), -Math.cos(a)];
      return [[0, 0], [w, 0], [w, h], [0, h]].map(([u, v]) => V(o.x + r[0] * u + d[0] * v, o.y + r[1] * u + d[1] * v));
    };
    const textBox = (t) => box(t, Math.max(...t.text.split('\n').map((l) => l.length)) * t.size * 0.6, t.text.split('\n').length * LINE * t.size);
    const lists = [
      [p.images, (im) => inPoly(box(im, im.w, im.h), X, Y)],
      [p.texts, (t) => inPoly(textBox(t), X, Y)],
      [p.strokes, (s) => s.pts.some((q, i) => i && segDist(X, Y, ...V(...s.pts[i - 1]), ...V(...q)) < 14)],
    ];
    for (const [list, hit] of lists) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (!hit(list[i])) continue;
        this.history.push();
        list.splice(i, 1);
        this.dirty = true;
        this.paintNotes(p);
        return;
      }
    }
    App.toast('Burada silinecek bir not yok');
  }

  /* Yeni PDF üretir: sayfa sırası, döndürme, silme, notlar ve imzalar uygulanır.
     only verilirse yalnız o sıradaki (silinmemiş) sayfalar alınır. */
  async build(only) {
    const { PDFDocument, degrees, rgb } = PDFLib;
    const out = await PDFDocument.create();
    out.registerFontkit(fontkit);
    const live = this.pages.filter((p) => !p.deleted).filter((p, i) => !only || only.has(i));
    if (!live.length) throw new Error('Hiç sayfa kalmadı');

    const srcDocs = await Promise.all(this.sources.map((s) => PDFDocument.load(s.bytes, { ignoreEncryption: true })));
    const copied = new Map();
    for (let s = 0; s < srcDocs.length; s++) {
      const idx = [...new Set(live.filter((p) => p.src === s).map((p) => p.idx))];
      const got = await out.copyPages(srcDocs[s], idx);
      idx.forEach((ix, k) => copied.set(s + ':' + ix, got[k]));
    }

    let font = null;
    if (live.some((p) => p.texts.length)) {
      const fb = await (await fetch('lib/DejaVuSans.ttf')).arrayBuffer();
      font = await out.embedFont(fb, { subset: true });
    }
    const embedded = new Map();
    const image = async (src) => {
      if (!embedded.has(src)) {
        const b = await (await fetch(src)).arrayBuffer();
        embedded.set(src, src.startsWith('data:image/png') ? await out.embedPng(b) : await out.embedJpg(b));
      }
      return embedded.get(src);
    };
    const col = (hex) => rgb(...[1, 3, 5].map((i) => parseInt(hex.substr(i, 2), 16) / 255));
    const downOf = (r) => { const a = r * Math.PI / 180; return [Math.sin(a), -Math.cos(a)]; };  // nesnenin "aşağı" yönü

    for (const p of live) {
      const page = out.addPage(copied.get(p.src + ':' + p.idx));
      page.setRotation(degrees((page.getRotation().angle + p.rot) % 360));
      for (const im of p.images) {
        const d = downOf(im.rot);
        page.drawImage(await image(im.src), { x: im.x + d[0] * im.h, y: im.y + d[1] * im.h, width: im.w, height: im.h, rotate: degrees(im.rot) });
      }
      for (const s of p.strokes) {
        for (let i = 1; i < s.pts.length; i++) {
          page.drawLine({
            start: { x: s.pts[i - 1][0], y: s.pts[i - 1][1] }, end: { x: s.pts[i][0], y: s.pts[i][1] },
            thickness: s.w, color: col(s.color), lineCap: 2,
          });
        }
      }
      for (const t of p.texts) {
        const d = downOf(t.rot);
        t.text.split('\n').forEach((line, i) => {
          const k = (ASCENT + LINE * i) * t.size;
          page.drawText(line, { x: t.x + d[0] * k, y: t.y + d[1] * k, size: t.size, font, color: col(t.color), rotate: degrees(t.rot) });
        });
      }
    }
    return out.save();
  }
}
