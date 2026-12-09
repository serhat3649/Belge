/* Yazı tanıma (OCR): Tesseract, Türkçe, internetsiz. Kanvastan metin ve kelime konumları çıkarır;
   aranabilir PDF ve Word belgesi üretir. */
'use strict';

const Ocr = {
  worker: null,

  async get() {
    if (this.worker) return this.worker;
    const base = new URL('lib/ocr/', document.baseURI).href;
    if (!window.Tesseract) await new Promise((res, rej) => document.head.append(el('script', { src: base + 'tesseract.min.js', onload: res, onerror: () => rej(new Error('Yazı tanıma yüklenemedi')) })));
    // Cihaz WebAssembly SIMD destekliyorsa hızlı motor, yoksa normal motor.
    const simd = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    this.worker = await Tesseract.createWorker('tur', 1, {
      workerPath: base + 'worker.min.js', corePath: base + (simd ? 'tesseract-core-simd-lstm.js' : 'tesseract-core-lstm.js'),
      langPath: base, gzip: true, cacheMethod: 'none', workerBlobURL: false,
    });
    return this.worker;
  },

  /* Kanvastaki yazıyı tanır → {text, words: [{text, x0, y0, x1, y1}]} (piksel) */
  async read(canvas) {
    const w = await this.get();
    const { data } = await w.recognize(canvas, {}, { text: true, blocks: true });
    const words = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs) for (const l of p.lines) for (const wd of l.words) {
      if (wd.text.trim()) words.push({ text: wd.text, ...wd.bbox });
    }
    return { text: data.text.trim(), words };
  },

  /* Kanvas listesini tanır; ilerlemeyi gösterir. */
  async readAll(canvases) {
    const out = [];
    for (let i = 0; i < canvases.length; i++) {
      App.progress(`Yazı tanınıyor… sayfa ${i + 1}/${canvases.length}`);
      out.push(await this.read(canvases[i]));
    }
    App.progress('');
    return out;
  },

  /* Her sayfası resim + görünmez (seçilebilir, aranabilir) yazı katmanı olan PDF.
     sizes verilmezse sayfalar A4 olur. */
  async searchablePdf(canvases, results, sizes) {
    const { PDFDocument, rgb } = PDFLib;
    const out = await PDFDocument.create();
    out.registerFontkit(fontkit);
    const font = await out.embedFont(await (await fetch('lib/DejaVuSans.ttf')).arrayBuffer(), { subset: true });
    for (let i = 0; i < canvases.length; i++) {
      const c = canvases[i];
      const img = await out.embedJpg(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85))).arrayBuffer());
      const [pw, ph] = sizes ? sizes[i] : c.width > c.height ? [A4[1], A4[0]] : A4;
      const k = Math.min(pw / c.width, ph / c.height);
      const ox = (pw - c.width * k) / 2;
      const oy = (ph - c.height * k) / 2;
      const page = out.addPage([pw, ph]);
      page.drawImage(img, { x: ox, y: oy, width: c.width * k, height: c.height * k });
      for (const w of results[i].words) {
        const h = (w.y1 - w.y0) * k;
        page.drawText(w.text, { x: ox + w.x0 * k, y: oy + (c.height - w.y1) * k + h * 0.15, size: Math.max(4, h * 0.9), font, color: rgb(0, 0, 0), opacity: 0 });
      }
    }
    return out.save();
  },

  /* Düz metinden Word belgesi (boş şablon üstüne paragraflar). */
  async docx(text) {
    const zip = await JSZip.loadAsync(await (await fetch('sablon/bos.docx')).arrayBuffer());
    const doc = new DOMParser().parseFromString(await zip.file('word/document.xml').async('string'), 'application/xml');
    const body = doc.getElementsByTagNameNS(W, 'body')[0];
    const sectPr = child(body, 'sectPr');
    while (body.firstChild) body.firstChild.remove();
    for (const line of text.split('\n')) {
      const p = doc.createElementNS(W, 'w:p');
      if (line) {
        const r = doc.createElementNS(W, 'w:r');
        const t = doc.createElementNS(W, 'w:t');
        t.setAttributeNS(XMLNS, 'xml:space', 'preserve');
        t.textContent = line;
        r.append(t);
        p.append(r);
      }
      body.append(p);
    }
    if (sectPr) body.append(sectPr);
    const xml = new XMLSerializer().serializeToString(doc);
    zip.file('word/document.xml', xml.startsWith('<?xml') ? xml : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + xml);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: MIME.docx });
  },

  /* Tanınan metni gösterir: kopyala ya da Word olarak kaydet. */
  async showText(text, name) {
    const ta = el('textarea', { rows: 12, class: 'ocr-text' });
    ta.value = text || '(Yazı bulunamadı)';
    const r = await App.modal(el('div', {}, el('label', { text: 'Tanınan yazı (düzeltebilirsin)' }), ta), [
      { text: 'Kapat', value: null }, { text: 'Kopyala', value: 'copy' }, { text: 'Word olarak kaydet', value: 'docx', primary: true },
    ]);
    if (r === 'copy') {
      ta.select();
      try { await navigator.clipboard.writeText(ta.value); } catch { document.execCommand('copy'); }
      App.toast('Kopyalandı');
    }
    if (r === 'docx') App.exportFile(name + '.docx', MIME.docx, await this.docx(ta.value));
  },
};
