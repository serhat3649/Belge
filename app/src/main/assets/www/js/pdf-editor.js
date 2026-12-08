/* PDF: görüntüleme, yazı ve kalem notu, sayfa döndürme/silme/taşıma, birleştirme. */
'use strict';

pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';

const COLORS = ['#d32f2f', '#1565c0', '#000000', '#2e7d32'];
const ASCENT = 0.946;   // DejaVu Sans, satır yüksekliği 1.2 iken ilk taban çizgisi (em)
const LINE = 1.2;

App.editors.pdf = {
  async open(bytes, info) {
    const ed = new PdfEditor();
    await ed.append(bytes);
    ed.mount();
    return ed;
  },
};

class PdfEditor {
  constructor() {
    this.mime = MIME.pdf;
    this.dirty = false;
    this.sources = [];      // {bytes, doc}
    this.pages = [];        // {src, idx, pp, rot, deleted, texts[], strokes[], el, vp}
    this.zoom = 1;
    this.mode = 'view';
    this.color = COLORS[0];
    this.size = 12;
    this.history = [];      // geri al için: {page, list}
  }

  async append(bytes) {
    const doc = await pdfjsLib.getDocument({
      data: bytes.slice(),
      cMapUrl: 'lib/cmaps/', cMapPacked: true,
      standardFontDataUrl: 'lib/standard_fonts/',
    }).promise;
    const src = this.sources.push({ bytes, doc }) - 1;
    for (let i = 0; i < doc.numPages; i++) {
      this.pages.push({ src, idx: i, pp: await doc.getPage(i + 1), rot: 0, deleted: false, texts: [], strokes: [] });
    }
    if (this.box) this.layout();
  }

  mount() {
    const T = (t, m) => App.tool(t, () => this.setMode(m), 'mode');
    T('👁 Gez', 'view').classList.add('on');
    T('✎ Yazı', 'text');
    T('🖊 Kalem', 'pen');
    T('📄 Sayfalar', 'pages');
    App.sep();
    App.tool('🎨', () => this.pickColor());
    App.tool('↶', () => this.undo());
    App.tool('−', () => this.setZoom(this.zoom / 1.25));
    App.tool('+', () => this.setZoom(this.zoom * 1.25));
    App.sep();
    App.tool('➕ PDF ekle', async () => {
      const files = await App.pick('pdfadd', [MIME.pdf], true);
      await App.busy(async () => { for (const f of files) await this.append(await App.load(f)); });
      if (files.length) this.dirty = true;
    });

    this.box = el('div', { class: 'pdf' });
    $('#view').append(this.box);
    App.pinch(this.box, (f) => { this.box.style.zoom = f; }, (f) => { this.box.style.zoom = ''; this.setZoom(this.zoom * f); });
    this.obs = new IntersectionObserver((ents) => ents.forEach((e) => e.isIntersecting && this.draw(e.target.page)), { root: $('#view'), rootMargin: '600px' });
    this.layout();
  }

  destroy() {
    this.obs.disconnect();
    this.sources.forEach((s) => s.doc.destroy());
  }

  setMode(m) {
    this.mode = m;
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
    const act = (fn) => () => { fn(); this.dirty = true; this.layout(); };
    return el('div', { class: 'ops' },
      el('button', { text: '⟳', onclick: act(() => { p.rot = (p.rot + 90) % 360; }) }),
      el('button', { text: '↑', onclick: act(() => i > 0 && this.pages.splice(i - 1, 0, ...this.pages.splice(i, 1))) }),
      el('button', { text: '↓', onclick: act(() => i < this.pages.length - 1 && this.pages.splice(i + 1, 0, ...this.pages.splice(i, 1))) }),
      el('button', { text: p.deleted ? '↺' : '🗑', onclick: act(() => { p.deleted = !p.deleted; }) }));
  }

  async draw(p) {
    if (p.drawn) return;
    p.drawn = true;
    const box = p.el;
    const vp = p.vp;
    const dpr = window.devicePixelRatio || 1;
    const c = el('canvas');
    c.width = Math.floor(vp.width * dpr);
    c.height = Math.floor(vp.height * dpr);
    box.prepend(c);
    await p.pp.render({ canvasContext: c.getContext('2d'), viewport: vp, transform: [dpr, 0, 0, dpr, 0, 0] }).promise;
    this.paintNotes(p);
  }

  /* Notları sayfa üstüne çizer (PDF koordinatından ekran koordinatına). */
  paintNotes(p) {
    const box = p.el;
    const vp = p.vp;
    box.querySelectorAll('.ann, svg').forEach((x) => x.remove());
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
    const layer = box.querySelector('.layer');
    for (const t of p.texts) {
      const [x, y] = vp.convertToViewportPoint(t.x, t.y);
      const d = el('div', { class: 'ann', text: t.text });
      Object.assign(d.style, {
        left: x + 'px', top: y + 'px', color: t.color,
        fontSize: t.size * vp.scale + 'px',
        transform: `rotate(${vp.rotation - t.rot}deg)`,
      });
      d.onclick = (e) => { if (this.mode === 'text') { e.stopPropagation(); this.editText(p, t); } };
      layer.append(d);
    }
  }

  bindLayer(p, layer) {
    layer.addEventListener('click', (e) => {
      if (this.mode !== 'text' || p.deleted) return;
      const r = layer.getBoundingClientRect();
      const [x, y] = p.vp.convertToPdfPoint(e.clientX - r.left, e.clientY - r.top);
      this.editText(p, { x, y, rot: p.vp.rotation, text: '', size: this.size, color: this.color }, true);
    });

    let cur = null;
    layer.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'pen' || p.deleted) return;
      layer.setPointerCapture(e.pointerId);
      cur = { pts: [], w: 2, color: this.color };
      p.strokes.push(cur);
      this.history.push({ list: p.strokes, item: cur, p });
      add(e);
    });
    layer.addEventListener('pointermove', (e) => cur && add(e));
    const end = () => { if (cur) { cur = null; this.dirty = true; } };
    layer.addEventListener('pointerup', end);
    layer.addEventListener('pointercancel', end);
    const add = (e) => {
      const r = layer.getBoundingClientRect();
      cur.pts.push(p.vp.convertToPdfPoint(e.clientX - r.left, e.clientY - r.top));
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
      p.texts.splice(p.texts.indexOf(t), 1);
    } else if (r === 'ok' && ta.value.trim()) {
      t.text = ta.value.replace(/\s+$/, '');
      t.size = this.size = +size.value;
      if (isNew) { p.texts.push(t); this.history.push({ list: p.texts, item: t, p }); }
    } else return;
    this.dirty = true;
    this.paintNotes(p);
  }

  async pickColor() {
    const row = el('div', { class: 'row' });
    COLORS.forEach((c) => {
      const b = el('button', { class: 'swatch' + (c === this.color ? ' on' : ''), style: 'background:' + c, onclick: () => App.modalDone(c) });
      row.append(b);
    });
    const c = await App.modal(el('div', {}, el('label', { text: 'Renk' }), row), [{ text: 'Kapat', value: null }]);
    if (c) this.color = c;
  }

  undo() {
    const h = this.history.pop();
    if (!h) return App.toast('Geri alınacak not yok');
    const i = h.list.indexOf(h.item);
    if (i >= 0) h.list.splice(i, 1);
    this.paintNotes(h.p);
  }

  /* Yeni PDF üretir: sayfa sırası, döndürme, silme ve notlar uygulanır. */
  async build() {
    const { PDFDocument, degrees, rgb } = PDFLib;
    const out = await PDFDocument.create();
    out.registerFontkit(fontkit);
    const live = this.pages.filter((p) => !p.deleted);
    if (!live.length) throw new Error('Hiç sayfa kalmadı');

    const srcDocs = await Promise.all(this.sources.map((s) => PDFDocument.load(s.bytes, { ignoreEncryption: true })));
    const copied = new Map();
    for (let s = 0; s < srcDocs.length; s++) {
      const idx = live.filter((p) => p.src === s).map((p) => p.idx);
      const got = await out.copyPages(srcDocs[s], idx);
      idx.forEach((ix, k) => copied.set(s + ':' + ix, got[k]));
    }

    let font = null;
    if (live.some((p) => p.texts.length)) {
      const fb = await (await fetch('lib/DejaVuSans.ttf')).arrayBuffer();
      font = await out.embedFont(fb, { subset: true });
    }
    const col = (hex) => rgb(...[1, 3, 5].map((i) => parseInt(hex.substr(i, 2), 16) / 255));

    for (const p of live) {
      const page = out.addPage(copied.get(p.src + ':' + p.idx));
      page.setRotation(degrees((page.getRotation().angle + p.rot) % 360));
      for (const s of p.strokes) {
        for (let i = 1; i < s.pts.length; i++) {
          page.drawLine({
            start: { x: s.pts[i - 1][0], y: s.pts[i - 1][1] }, end: { x: s.pts[i][0], y: s.pts[i][1] },
            thickness: s.w, color: col(s.color), lineCap: 2,
          });
        }
      }
      for (const t of p.texts) {
        const a = t.rot * Math.PI / 180;
        const down = [Math.sin(a), -Math.cos(a)];   // metnin "aşağı" yönü (PDF uzayında)
        t.text.split('\n').forEach((line, i) => {
          const k = (ASCENT + LINE * i) * t.size;
          page.drawText(line, { x: t.x + down[0] * k, y: t.y + down[1] * k, size: t.size, font, color: col(t.color), rotate: degrees(t.rot) });
        });
      }
    }
    return out.save();
  }
}
