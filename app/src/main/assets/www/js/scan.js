/* Belge tarama: kamera/galeri fotoğrafları → köşelerden düzleştir, döndür, belge modu →
   kaydederken seçilen biçim: PDF, aranabilir PDF, Word (yazı tanıma), JPG. */
'use strict';

App.editors.scan = {
  async open() {
    const ed = new ScanEditor();
    ed.mount();
    return ed;
  },
};

class ScanEditor {
  constructor() {
    this.mime = MIME.pdf;
    this.items = [];        // {bmp, rot, quad: [sol üst, sağ üst, sağ alt, sol alt]}
    this.enhance = true;
    this.format = 'pdf';
    this.history = new History(
      () => this.items.map((it) => ({ it, rot: it.rot, quad: it.quad.map((q) => [...q]) })),
      (snap) => {
        this.items = snap.map(({ it, rot, quad }) => Object.assign(it, { rot, quad }));
        this.saved = false;
        this.render();
      });
  }

  get dirty() { return this.items.length > 0 && !this.saved; }
  set dirty(v) { this.saved = !v; }

  mount() {
    App.tool('camera', 'Kamera', () => this.add('camera'));
    App.tool('photo', 'Galeri', () => this.add('gallery'));
    const b = App.tool('file-text', 'Belge modu', () => { this.enhance = !this.enhance; b.classList.toggle('on', this.enhance); this.render(); });
    b.classList.add('on');
    App.menuItem('PDF düzenleyicide aç', () => this.toPdfEditor());
    this.list = el('div', { class: 'scan' });
    $('#view').append(this.list);
    this.render();
  }

  async add(src) {
    const files = src === 'camera' ? await App.camera('scan') : await App.pick('scan', MIME.images, true);
    if (!files.length) return;
    this.history.push();
    await App.busy(async () => {
      for (const f of files) {
        const bmp = await createImageBitmap(toCanvas(await loadBitmap(f), 2400));
        this.items.push({ bmp, rot: 0, quad: fullQuad(bmp) });
      }
      this.saved = false;
      this.render();
    });
    this.list.lastElementChild?.scrollIntoView({ block: 'end' });
  }

  render() {
    this.list.innerHTML = '';
    if (!this.items.length) {
      this.list.append(el('p', { class: 'hint', text: 'Kamera ya da galeriden fotoğraf ekle. Her fotoğraf bir sayfa olur; kaydedince PDF oluşur.' }));
      return;
    }
    this.items.forEach((it, i) => {
      const act = (fn) => () => { this.history.push(); fn(); this.saved = false; this.render(); };
      const c = this.process(it, 900);
      c.className = 'shot';
      this.list.append(el('div', { class: 'scan-item' },
        el('span', { class: 'no', text: String(i + 1) }), c,
        el('div', { class: 'row' },
          el('button', { 'aria-label': 'Döndür', onclick: act(() => { it.rot = (it.rot + 90) % 360; }) }, ic('rotate-clockwise')),
          el('button', { onclick: () => this.cropUi(it) }, ic('crop'), el('span', { text: 'Kırp/Düzelt' })),
          el('button', { 'aria-label': 'Yukarı', onclick: act(() => i > 0 && this.items.splice(i - 1, 0, ...this.items.splice(i, 1))) }, ic('arrow-up')),
          el('button', { 'aria-label': 'Aşağı', onclick: act(() => i < this.items.length - 1 && this.items.splice(i + 1, 0, ...this.items.splice(i, 1))) }, ic('arrow-down')),
          el('button', { 'aria-label': 'Sil', onclick: act(() => this.items.splice(i, 1)) }, ic('trash')))));
    });
  }

  /* Köşelerden düzleştir → döndür → (belge modu) → kanvas */
  process(it, max) {
    const [tl, tr, br, bl] = it.quad;
    const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const W = Math.max(d(tl, tr), d(bl, br));
    const H = Math.max(d(tl, bl), d(tr, br));
    const k = Math.min(1, max / Math.max(W, H));
    const w = Math.round(W * k);
    const h = Math.round(H * k);
    const flat = el('canvas');
    flat.width = w;
    flat.height = h;
    if (isFull(it)) flat.getContext('2d').drawImage(it.bmp, 0, 0, w, h);
    else warp(srcData(it), it.quad, flat);

    const c = el('canvas');
    const side = it.rot % 180 !== 0;
    c.width = side ? h : w;
    c.height = side ? w : h;
    const g = c.getContext('2d');
    g.translate(c.width / 2, c.height / 2);
    g.rotate(it.rot * Math.PI / 180);
    g.drawImage(flat, -w / 2, -h / 2);
    if (this.enhance) enhanceDoc(c);
    return c;
  }

  async cropUi(it) {
    const c = el('canvas', { class: 'cropper' });
    const full = () => fullQuad(it.bmp);
    let q = it.quad.map((p) => [...p]);
    const body = el('div', {}, el('label', { text: 'Dört köşeyi kâğıdın köşelerine sürükle' }), c,
      el('div', { class: 'row' }, el('button', { text: 'Sıfırla', onclick: () => { q = full(); paint(); } })));
    let k = 1;
    const paint = () => {
      const g = c.getContext('2d');
      g.drawImage(it.bmp, 0, 0, c.width, c.height);
      g.fillStyle = '#0008';
      g.beginPath();
      g.rect(0, 0, c.width, c.height);
      q.forEach(([x, y], i) => (i ? g.lineTo(x * k, y * k) : g.moveTo(x * k, y * k)));
      g.closePath();
      g.fill('evenodd');
      g.strokeStyle = '#4a9eff';
      g.lineWidth = 2;
      g.beginPath();
      q.forEach(([x, y], i) => (i ? g.lineTo(x * k, y * k) : g.moveTo(x * k, y * k)));
      g.closePath();
      g.stroke();
      g.fillStyle = '#4a9eff';
      for (const [x, y] of q) { g.beginPath(); g.arc(x * k, y * k, 10, 0, 7); g.fill(); }
    };
    setTimeout(() => {
      k = Math.min(c.clientWidth / it.bmp.width, (window.innerHeight * 0.6) / it.bmp.height);
      c.width = Math.round(it.bmp.width * k);
      c.height = Math.round(it.bmp.height * k);
      c.style.width = c.width + 'px';
      c.style.height = c.height + 'px';
      paint();
      let ci = -1;
      const pos = (e) => { const b = c.getBoundingClientRect(); return [(e.clientX - b.left) / k, (e.clientY - b.top) / k]; };
      c.onpointerdown = (e) => {
        const [x, y] = pos(e);
        let best = 40 / k;
        ci = -1;
        q.forEach(([px, py], i) => { const dd = Math.hypot(px - x, py - y); if (dd < best) { best = dd; ci = i; } });
        if (ci >= 0) c.setPointerCapture(e.pointerId);
      };
      c.onpointermove = (e) => {
        if (ci < 0) return;
        const [x, y] = pos(e);
        q[ci] = [Math.min(Math.max(0, x), it.bmp.width), Math.min(Math.max(0, y), it.bmp.height)];
        paint();
      };
      c.onpointerup = () => { ci = -1; };
    }, 0);
    if ((await App.modal(body, [{ text: 'Vazgeç', value: null }, { text: 'Tamam', value: 'ok', primary: true }])) !== 'ok') return;
    this.history.push();
    it.quad = q;
    this.saved = false;
    this.render();
  }

  /* Kaydetmeden önce biçimi sorar; dosya adı ve türü buna göre değişir. */
  async prepareSave(mode) {
    if (!this.items.length) { App.toast('Önce fotoğraf ekle'); return null; }
    if (mode === 'share' && this.format && this.asked) return mode;
    const f = await App.choose('Hangi biçimde kaydedilsin?', [
      { icon: 'file-type-pdf', text: 'PDF', value: 'pdf' },
      { icon: 'file-search', text: 'Aranabilir PDF (yazı tanıma)', value: 'ocrpdf' },
      { icon: 'file-type-docx', text: 'Word — yazıya çevir (yazı tanıma)', value: 'docx' },
      { icon: 'photo', text: this.items.length > 1 ? 'JPG resimler (zip içinde)' : 'JPG resim', value: 'jpg' },
    ]);
    if (!f) return null;
    this.format = f;
    this.asked = true;
    const ext = { pdf: 'pdf', ocrpdf: 'pdf', docx: 'docx', jpg: this.items.length > 1 ? 'zip' : 'jpg' }[f];
    this.mime = { pdf: MIME.pdf, docx: MIME.docx, zip: 'application/zip', jpg: 'image/jpeg' }[ext];
    const name = baseName(App.info.name) + '.' + ext;
    // Biçim değiştiyse eski dosyanın üstüne yazma: yeni dosya oluştur.
    if (name !== App.info.name) { App.info = { id: null, name, mime: this.mime }; $('#docName').textContent = name; if (mode === 'overwrite') mode = 'new'; }
    return mode;
  }

  async build() {
    if (!this.items.length) throw new Error('Önce fotoğraf ekle');
    const pages = this.items.map((it) => this.process(it, 2000));
    if (this.format === 'pdf') return canvasesToPdf(pages);
    if (this.format === 'jpg') {
      const jpg = async (c) => new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer());
      if (pages.length === 1) return jpg(pages[0]);
      const zip = new JSZip();
      for (let i = 0; i < pages.length; i++) zip.file(`${baseName(App.info.name)}_${i + 1}.jpg`, await jpg(pages[i]));
      return zip.generateAsync({ type: 'uint8array' });
    }
    const results = await Ocr.readAll(pages);
    if (this.format === 'ocrpdf') return Ocr.searchablePdf(pages, results);
    return Ocr.docx(results.map((r) => r.text).join('\n\n'));
  }

  async toPdfEditor() {
    if (!this.items.length) return App.toast('Önce fotoğraf ekle');
    let bytes;
    this.format = 'pdf';
    await App.busy(async () => { bytes = await this.build(); });
    this.saved = true;
    const info = { ...App.info };
    await App.openWith('pdf', async () => bytes, info);
    if (App.cur) App.cur.dirty = !info.id;
  }

  destroy() { this.items.forEach((it) => it.bmp.close()); }
}

/* Belge modu: gri ton + seviye germe; kâğıt beyazlar, yazı koyulaşır. */
function enhanceDoc(c) {
  const g = c.getContext('2d');
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const v = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0;
    d[i] = v;
    hist[v]++;
  }
  const n = d.length / 4;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.25) { hi = v; break; } }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    let v = ((d[i] - lo) * 255) / span;
    v = v >= 235 ? 255 : v < 0 ? 0 : v;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  g.putImageData(img, 0, 0);
}

const fullQuad = (b) => [[0, 0], [b.width, 0], [b.width, b.height], [0, b.height]];
const isFull = (it) => fullQuad(it.bmp).every((p, i) => p[0] === it.quad[i][0] && p[1] === it.quad[i][1]);

function srcData(it) {
  if (!it.data) {
    const c = el('canvas');
    c.width = it.bmp.width;
    c.height = it.bmp.height;
    const g = c.getContext('2d');
    g.drawImage(it.bmp, 0, 0);
    it.data = g.getImageData(0, 0, c.width, c.height);
  }
  return it.data;
}

/* Hedef dikdörtgen (u,v) → kaynak dörtgen (x,y) izdüşüm matrisi (8 bilinmeyenli denklem). */
function homography(dst, src) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = dst[i];
    const [x, y] = src[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
  }
  for (let c = 0; c < 8; c++) {           // Gauss eleme
    let m = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[m][c])) m = r;
    [A[c], A[m]] = [A[m], A[c]];
    [b[c], b[m]] = [b[m], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return b.map((v, i) => v / A[i][i]);
}

/* Kaynak dörtgeni hedef kanvasa düz dikdörtgen olarak çizer (çift doğrusal örnekleme). */
function warp(src, quad, out) {
  const w = out.width;
  const h = out.height;
  const [a, b, c, d, e, f, g, hh] = homography([[0, 0], [w, 0], [w, h], [0, h]], quad);
  const g2 = out.getContext('2d');
  const img = g2.createImageData(w, h);
  const o = img.data;
  const s = src.data;
  const sw = src.width;
  const sh = src.height;
  for (let v = 0; v < h; v++) {
    for (let u = 0; u < w; u++) {
      const z = g * u + hh * v + 1;
      const x = Math.min(sw - 1.001, Math.max(0, (a * u + b * v + c) / z));
      const y = Math.min(sh - 1.001, Math.max(0, (d * u + e * v + f) / z));
      const x0 = x | 0;
      const y0 = y | 0;
      const fx = x - x0;
      const fy = y - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + sw * 4;
      const i11 = i01 + 4;
      const k = (v * w + u) * 4;
      for (let ch = 0; ch < 3; ch++) {
        o[k + ch] = (s[i00 + ch] * (1 - fx) + s[i10 + ch] * fx) * (1 - fy) + (s[i01 + ch] * (1 - fx) + s[i11 + ch] * fx) * fy;
      }
      o[k + 3] = 255;
    }
  }
  g2.putImageData(img, 0, 0);
}
