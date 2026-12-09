/* Belge tarama: kamera/galeri fotoğrafları → sayfa otomatik bulunur ve düzleştirilir (elle düzeltilebilir),
   döndür, görünüm (renkli / siyah-beyaz / orijinal) →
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
    this.look = 'color';     // color: renkli iyileştirme, bw: siyah-beyaz, raw: orijinal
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
    const LOOKS = { color: 'Renkli', bw: 'Siyah-beyaz', raw: 'Orijinal' };
    const b = App.tool('color-filter', LOOKS[this.look], () => {
      this.look = { color: 'bw', bw: 'raw', raw: 'color' }[this.look];
      b.querySelector('.lb').textContent = LOOKS[this.look];
      this.render();
    });
    App.menuItem('PDF düzenleyicide aç', () => this.toPdfEditor(), 'file-type-pdf');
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
        this.items.push({ bmp, rot: 0, quad: detectQuad(bmp) });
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
    if (this.look === 'color') enhanceColor(c);
    if (this.look === 'bw') enhanceDoc(c);
    return c;
  }

  async cropUi(it) {
    const c = el('canvas', { class: 'cropper' });
    const full = () => fullQuad(it.bmp);
    let q = it.quad.map((p) => [...p]);
    const body = el('div', {}, el('label', { text: 'Dört köşeyi kâğıdın köşelerine sürükle' }), c,
      el('div', { class: 'row' },
        el('button', { onclick: () => { q = detectQuad(it.bmp); paint(); } }, ic('scan'), el('span', { text: 'Otomatik bul' })),
        el('button', { onclick: () => { q = full(); paint(); } }, ic('maximize'), el('span', { text: 'Tüm fotoğraf' }))));
    let ci = -1;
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
      if (ci >= 0) loupe(g, it.bmp, q[ci], k, c.width);
    };
    setTimeout(() => {
      k = Math.min(c.clientWidth / it.bmp.width, (window.innerHeight * 0.6) / it.bmp.height);
      c.width = Math.round(it.bmp.width * k);
      c.height = Math.round(it.bmp.height * k);
      c.style.width = c.width + 'px';
      c.style.height = c.height + 'px';
      paint();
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
      c.onpointerup = () => { ci = -1; paint(); };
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

/* Sürüklenen köşenin çevresini 3 kat büyütüp parmağın üstünde gösterir. */
function loupe(g, bmp, [px, py], k, W) {
  const R = 56;
  const Z = 3;
  const x = px * k;
  const y = py * k;
  const cx = Math.min(Math.max(R, x), W - R);
  const cy = y - R - 40 < R ? y + R + 40 : y - R - 40;
  const hs = R / (k * Z);   // fotoğraf pikselinde yarım genişlik
  g.save();
  g.beginPath();
  g.arc(cx, cy, R, 0, 7);
  g.clip();
  g.fillStyle = '#000';
  g.fillRect(cx - R, cy - R, 2 * R, 2 * R);
  g.drawImage(bmp, px - hs, py - hs, 2 * hs, 2 * hs, cx - R, cy - R, 2 * R, 2 * R);
  g.strokeStyle = '#ff3b30';
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(cx - 14, cy); g.lineTo(cx + 14, cy); g.moveTo(cx, cy - 14); g.lineTo(cx, cy + 14);
  g.stroke();
  g.restore();
  g.strokeStyle = '#fff';
  g.lineWidth = 3;
  g.beginPath();
  g.arc(cx, cy, R, 0, 7);
  g.stroke();
}

/* Kâğıdı bulur: parlaklık eşiği (Otsu) → en büyük açık bölge → dört köşesi.
   Bulunamazsa (kâğıt zeminle aynı tonda vb.) fotoğrafın tamamı. */
function detectQuad(bmp) {
  const c = toCanvas(bmp, 360);
  const w = c.width;
  const h = c.height;
  const d = c.getContext('2d').getImageData(0, 0, w, h).data;
  const lum = new Uint8Array(w * h);
  const hist = new Uint32Array(256);
  for (let i = 0; i < w * h; i++) { lum[i] = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000; hist[lum[i]]++; }
  // Otsu eşiği
  let sum = 0;
  for (let v = 0; v < 256; v++) sum += v * hist[v];
  let sB = 0, wB = 0, best = 0, t = 128;
  for (let v = 0; v < 256; v++) {
    wB += hist[v];
    if (!wB || wB === w * h) continue;
    sB += v * hist[v];
    const mB = sB / wB;
    const mF = (sum - sB) / (w * h - wB);
    const between = wB * (w * h - wB) * (mB - mF) ** 2;
    if (between > best) { best = between; t = v; }
  }
  // En büyük açık bölge (4 komşuluk)
  const seen = new Uint8Array(w * h);
  let top = null;
  for (let s0 = 0; s0 < w * h; s0++) {
    if (seen[s0] || lum[s0] <= t) continue;
    const stack = [s0];
    const pix = [];
    seen[s0] = 1;
    while (stack.length) {
      const i = stack.pop();
      pix.push(i);
      const x = i % w;
      for (const j of [i - 1, i + 1, i - w, i + w]) {
        if (j < 0 || j >= w * h || seen[j] || lum[j] <= t || (j === i - 1 && x === 0) || (j === i + 1 && x === w - 1)) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    if (!top || pix.length > top.length) top = pix;
  }
  const full = fullQuad(bmp);
  if (!top || top.length < w * h * 0.15 || top.length > w * h * 0.97) return full;
  // Köşeler: x+y ve x−y uç değerleri
  let tl, tr, br, bl;
  for (const i of top) {
    const x = i % w;
    const y = (i / w) | 0;
    if (!tl || x + y < tl[0] + tl[1]) tl = [x, y];
    if (!br || x + y > br[0] + br[1]) br = [x, y];
    if (!tr || x - y > tr[0] - tr[1]) tr = [x, y];
    if (!bl || x - y < bl[0] - bl[1]) bl = [x, y];
  }
  const s = bmp.width / w;
  const q = [tl, tr, br, bl].map(([x, y]) => [x * s, y * s]);
  return polyArea(q) > bmp.width * bmp.height * 0.12 ? q : full;
}

/* Renkli iyileştirme: renkler korunur, kâğıt beyazlar, yazı netleşir. */
function enhanceColor(c) {
  const g = c.getContext('2d');
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) hist[(d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0]++;
  const n = d.length / 4;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.02) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.3) { hi = v; break; } }
  const span = Math.max(1, hi - lo);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = ((v - lo) * 255) / span;
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  g.putImageData(img, 0, 0);
}

/* Siyah-beyaz: gri ton + seviye germe; kâğıt beyazlar, yazı koyulaşır. */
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
