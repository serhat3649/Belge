/* Belge — ortak altyapı: Android köprüsü, dosya açma/kaydetme, arayüz yardımcıları. */
'use strict';

const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
};

const $ = (s) => document.querySelector(s);

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
}

/* Android yoksa (tarayıcıda deneme) dosya seçme ve indirme ile çalışır. */
const Bridge = window.Android ? {
  url: (id) => '/doc/' + id,
  pick: (purpose, mimes, multiple) => Android.pick(purpose, mimes.join(','), multiple),
  save(name, mime, bytes, mode, docId) {
    Android.saveBegin(name, mime);
    const CH = 3 * 256 * 1024;
    for (let i = 0; i < bytes.length; i += CH) Android.saveChunk(toB64(bytes.subarray(i, i + CH)));
    Android.saveEnd(mode, docId || '');
  },
  incoming: () => Android.takeIncoming(),
} : {
  blobs: {}, n: 1,
  url(id) { return this.blobs[id]; },
  pick(purpose, mimes, multiple) {
    const inp = el('input', { type: 'file', accept: '.pdf,.docx,.xlsx,.xlsm' });
    inp.multiple = multiple;
    inp.onchange = () => App.onPicked(purpose, [...inp.files].map((f) => {
      const id = String(this.n++);
      this.blobs[id] = URL.createObjectURL(f);
      return { id, name: f.name, mime: f.type };
    }));
    inp.click();
  },
  save(name, mime, bytes) {
    const a = el('a', { href: URL.createObjectURL(new Blob([bytes], { type: mime })), download: name });
    a.click();
    setTimeout(() => App.onSaved(true, 'İndirildi', null), 0);
  },
  incoming: () => '',
};

function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

function kindOf(info) {
  const ext = (info.name.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf' || info.mime === MIME.pdf) return 'pdf';
  if (ext === 'docx' || info.mime === MIME.docx) return 'docx';
  if (ext === 'xlsx' || ext === 'xlsm' || info.mime === MIME.xlsx || info.mime === MIME.xlsm) return 'xlsx';
  return null;
}

const App = {
  editors: {},      // pdf / docx / xlsx modülleri kendini buraya kaydeder
  cur: null,        // açık düzenleyici
  info: null,       // açık dosya {id, name, mime}
  picks: {},

  init() {
    $('#btnOpen').onclick = () => this.pick('open', [MIME.pdf, MIME.docx, MIME.xlsx, MIME.xlsm]).then((f) => f[0] && this.openDoc(f[0]));
    $('#btnMerge').onclick = () => this.mergeStart();
    $('#btnBack').onclick = () => this.back();
    $('#btnSave').onclick = () => this.save(this.info.id ? 'overwrite' : 'new');
    $('#btnMenu').onclick = (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; };
    document.addEventListener('click', () => { $('#menu').hidden = true; });
    $('#menu').onclick = (e) => {
      const act = e.target.dataset.act;
      if (act === 'saveas') this.save('new');
      if (act === 'share') this.save('share');
    };
    const inc = Bridge.incoming();
    if (inc) this.openDoc(JSON.parse(inc));
  },

  pick(purpose, mimes, multiple = false) {
    return new Promise((res) => { this.picks[purpose] = res; Bridge.pick(purpose, mimes, multiple); });
  },

  onPicked(purpose, files) {
    const res = this.picks[purpose];
    delete this.picks[purpose];
    if (res) res(files);
  },

  async load(info) {
    const r = await fetch(Bridge.url(info.id));
    if (!r.ok) throw new Error('Dosya okunamadı');
    return new Uint8Array(await r.arrayBuffer());
  },

  async openDoc(info) {
    const kind = kindOf(info);
    if (!kind) return this.toast('Bu dosya türü desteklenmiyor');
    if (this.cur && !(await this.close())) return;
    await this.busy(async () => {
      const bytes = await this.load(info);
      this.show(info);
      this.cur = await this.editors[kind].open(bytes, info);
    });
  },

  async mergeStart() {
    const files = await this.pick('merge', [MIME.pdf], true);
    if (!files.length) return;
    if (this.cur && !(await this.close())) return;
    await this.busy(async () => {
      const info = { id: null, name: 'birlesik.pdf', mime: MIME.pdf };
      this.show(info);
      this.cur = await this.editors.pdf.open(await this.load(files[0]), info);
      for (const f of files.slice(1)) await this.cur.append(await this.load(f));
      this.cur.dirty = true;
    });
  },

  show(info) {
    this.info = info;
    $('#docName').textContent = info.name;
    $('#home').hidden = true;
    $('#editor').hidden = false;
    $('#tools').innerHTML = '';
    $('#view').innerHTML = '';
    $('#view').className = '';
  },

  async close() {
    if (this.cur && this.cur.dirty && !(await this.confirm('Kaydedilmemiş değişiklikler var. Çıkılsın mı?'))) return false;
    if (this.cur && this.cur.destroy) this.cur.destroy();
    this.cur = null;
    this.info = null;
    $('#editor').hidden = true;
    $('#home').hidden = false;
    return true;
  },

  /* Android geri tuşu: true = işlendi, false = uygulamadan çık. */
  back() {
    if (!$('#modal').hidden) { this.modalDone(null); return true; }
    if (!this.cur) return false;
    this.close();
    return true;
  },

  async save(mode) {
    if (!this.cur) return;
    await this.busy(async () => {
      const bytes = await this.cur.build();
      const mime = this.cur.mime || this.info.mime;
      this.saving = true;
      Bridge.save(this.info.name, mime, bytes, mode, this.info.id);
    });
  },

  onSaved(ok, msg, info) {
    if (ok && this.cur && this.saving) {
      this.cur.dirty = false;
      if (info) { this.info = info; $('#docName').textContent = info.name; }
    }
    this.saving = false;
    if (msg) this.toast(msg);
  },

  async busy(fn) {
    $('#busy').hidden = false;
    try { await fn(); } catch (e) { console.error(e); this.toast('Hata: ' + e.message); } finally { $('#busy').hidden = true; }
  },

  toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(this._t);
    this._t = setTimeout(() => { t.hidden = true; }, 2500);
  },

  /* Alttan açılan pencere. buttons: [{text, value, primary}] → seçilen değerle çözülür. */
  modal(body, buttons) {
    $('#modalBody').innerHTML = '';
    $('#modalBody').append(body);
    $('#modalBtns').innerHTML = '';
    for (const b of buttons) {
      $('#modalBtns').append(el('button', { class: b.primary ? 'on' : '', text: b.text, onclick: () => this.modalDone(b.value) }));
    }
    $('#modal').hidden = false;
    const f = $('#modalBody').querySelector('textarea, input');
    if (f) setTimeout(() => f.focus(), 50);
    return new Promise((res) => { this._modal = res; });
  },

  modalDone(v) {
    $('#modal').hidden = true;
    if (this._modal) this._modal(v);
    this._modal = null;
  },

  confirm(msg) {
    return this.modal(el('div', { text: msg }), [{ text: 'Vazgeç', value: false }, { text: 'Evet', value: true, primary: true }]);
  },

  /* Araç çubuğu düğmesi; group verilirse aynı gruptan yalnız biri seçili olur. */
  tool(text, onclick, group) {
    const b = el('button', { text, onclick: () => {
      if (group) document.querySelectorAll(`#tools [data-g="${group}"]`).forEach((x) => x.classList.toggle('on', x === b));
      onclick(b);
    } });
    if (group) b.dataset.g = group;
    $('#tools').append(b);
    return b;
  },

  sep() { $('#tools').append(el('span', { class: 'sep' })); },

  /* İki parmakla yakınlaştırma: live(oran) parmaklar hareket ederken, done(oran) bırakınca çağrılır. */
  pinch(target, live, done) {
    let d0 = 0;
    let f = 1;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    target.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) { d0 = dist(e.touches); f = 1; }
    }, { passive: true });
    target.addEventListener('touchmove', (e) => {
      if (!d0 || e.touches.length !== 2) return;
      e.preventDefault();
      f = dist(e.touches) / d0;
      live(f);
    }, { passive: false });
    const end = () => { if (d0) { d0 = 0; done(f); } };
    target.addEventListener('touchend', end);
    target.addEventListener('touchcancel', end);
  },
};

window.App = App;
