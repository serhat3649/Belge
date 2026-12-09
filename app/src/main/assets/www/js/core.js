/* Belge — ortak altyapı: Android köprüsü, dosya açma/kaydetme, son açılanlar, arayüz yardımcıları. */
'use strict';

const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  images: ['image/jpeg', 'image/png', 'image/webp'],
  cad: ['image/vnd.dwg', 'image/x-dwg', 'application/acad', 'application/dwg', 'application/x-dwg', 'image/vnd.dxf', 'application/dxf', 'application/octet-stream'],
};
const OPENABLE = [MIME.pdf, MIME.docx, MIME.xlsx, MIME.xlsm, ...MIME.cad];
const ICON = { pdf: 'file-type-pdf', docx: 'file-type-docx', xlsx: 'file-spreadsheet', dwg: 'vector' };

const $ = (s) => document.querySelector(s);

/* Çizgi simge (Tabler): ic('trash') → <i class="ti ti-trash"> */
const ic = (name) => el('i', { class: 'ti ti-' + name, 'aria-hidden': 'true' });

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
  camera: (purpose) => Android.camera(purpose),
  reopen: (uri) => Android.reopen(uri),
  save(name, mime, bytes, mode, docId) {
    Android.saveBegin(name, mime);
    const CH = 3 * 256 * 1024;
    for (let i = 0; i < bytes.length; i += CH) Android.saveChunk(toB64(bytes.subarray(i, i + CH)));
    Android.saveEnd(mode, docId || '');
  },
  incoming: () => Android.takeIncoming(),
  print: (name) => Android.print(name),
} : {
  blobs: {}, n: 1,
  url(id) { return this.blobs[id]; },
  pick(purpose, mimes, multiple) {
    const inp = el('input', { type: 'file', accept: mimes.join(',') });
    inp.multiple = multiple;
    inp.onchange = () => App.onPicked(purpose, [...inp.files].map((f) => {
      const id = String(this.n++);
      this.blobs[id] = URL.createObjectURL(f);
      return { id, name: f.name, mime: f.type };
    }));
    inp.click();
  },
  camera(purpose) { this.pick(purpose, MIME.images, false); },
  reopen: () => '',
  save(name, mime, bytes) {
    const a = el('a', { href: URL.createObjectURL(new Blob([bytes], { type: mime })), download: name });
    a.click();
    setTimeout(() => App.onSaved(true, 'İndirildi', null), 0);
  },
  incoming: () => '',
  print: () => window.print(),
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
  if (ext === 'dwg' || ext === 'dxf' || /dwg|dxf|acad/.test(info.mime)) return 'dwg';
  return null;
}

/* Dosya adını uzantısız döndürür: "Teklif.pdf" → "Teklif" */
const baseName = (name) => name.replace(/\.[^.]+$/, '');

function fmtSize(n) {
  return n > 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}

/* Seçilen resim dosyasını (EXIF yönüyle) ImageBitmap olarak yükler. */
async function loadBitmap(info) {
  const blob = await (await fetch(Bridge.url(info.id))).blob();
  return createImageBitmap(blob, { imageOrientation: 'from-image' });
}

/* Resmi en uzun kenarı max olacak şekilde kanvasa çizer. */
function toCanvas(src, max) {
  const k = Math.min(1, max / Math.max(src.width, src.height));
  const c = el('canvas');
  c.width = Math.round(src.width * k);
  c.height = Math.round(src.height * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}

/* Noktanın doğru parçasına uzaklığı */
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/* Nokta çokgenin içinde mi? (q: [[x,y]…]) */
function inPoly(q, x, y) {
  let c = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    if ((q[i][1] > y) !== (q[j][1] > y) && x < ((q[j][0] - q[i][0]) * (y - q[i][1])) / (q[j][1] - q[i][1]) + q[i][0]) c = !c;
  }
  return c;
}

const Recent = {
  KEY: 'recent',
  list() { try { return JSON.parse(localStorage.getItem(this.KEY)) || []; } catch { return []; } },
  store(l) { try { localStorage.setItem(this.KEY, JSON.stringify(l.slice(0, 15))); } catch { /* yer yoksa geç */ } },
  add(info) {
    if (!info || !info.uri) return;
    this.store([{ uri: info.uri, name: info.name, mime: info.mime, t: Date.now() }, ...this.list().filter((r) => r.uri !== info.uri)]);
  },
  remove(uri) { this.store(this.list().filter((r) => r.uri !== uri)); },
};

const App = {
  editors: {},      // pdf / docx / xlsx / scan modülleri kendini buraya kaydeder
  cur: null,        // açık düzenleyici
  info: null,       // açık dosya {id, name, mime, uri}
  picks: {},
  saving: null,     // 'doc' = açık belgeyi kaydetme, 'export' = ayrı dosya çıkarma

  init() {
    $('#btnOpen').onclick = () => this.pick('open', OPENABLE).then((f) => f[0] && this.openDoc(f[0]));
    $('#btnNewDocx').onclick = () => this.newDoc('docx');
    $('#btnNewXlsx').onclick = () => this.newDoc('xlsx');
    $('#btnScan').onclick = () => this.openWith('scan', null, { id: null, name: 'Tarama_' + new Date().toISOString().slice(0, 10) + '.pdf', mime: MIME.pdf });
    $('#btnMerge').onclick = () => this.mergeStart();
    $('#btnBack').onclick = () => this.back();
    $('#btnSave').onclick = () => this.save(this.info.id ? 'overwrite' : 'new');
    $('#btnMenu').onclick = (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; };
    document.addEventListener('click', () => { $('#menu').hidden = true; });
    this.renderRecent();
    const inc = Bridge.incoming();
    if (inc) this.openDoc(JSON.parse(inc));
  },

  renderRecent() {
    const box = $('#recent');
    box.innerHTML = '';
    const list = Recent.list();
    if (!list.length) return;
    box.append(el('h2', { text: 'Son açılanlar' }));
    for (const r of list) {
      box.append(el('div', { class: 'recent' },
        el('button', { class: 'open', onclick: () => this.openRecent(r) },
          ic(ICON[kindOf(r)] || 'file'),
          el('span', { class: 'nm', text: r.name }),
          el('small', { text: new Date(r.t).toLocaleDateString('tr-TR') })),
        el('button', { class: 'x', 'aria-label': 'Listeden kaldır', onclick: () => { Recent.remove(r.uri); this.renderRecent(); } }, ic('x'))));
    }
  },

  openRecent(r) {
    const info = Bridge.reopen(r.uri);
    if (!info) {
      Recent.remove(r.uri);
      this.renderRecent();
      return this.toast('Dosyaya ulaşılamadı (silinmiş ya da taşınmış olabilir)');
    }
    this.openDoc(JSON.parse(info));
  },

  pick(purpose, mimes, multiple = false) {
    return new Promise((res) => { this.picks[purpose] = res; Bridge.pick(purpose, mimes, multiple); });
  },

  camera(purpose) {
    return new Promise((res) => { this.picks[purpose] = res; Bridge.camera(purpose); });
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
    await this.openWith(kind, () => this.load(info), info);
  },

  async newDoc(kind) {
    const name = kind === 'docx' ? 'Yeni belge.docx' : 'Yeni tablo.xlsx';
    await this.openWith(kind, async () => new Uint8Array(await (await fetch('sablon/bos.' + kind)).arrayBuffer()), { id: null, name, mime: MIME[kind] });
  },

  /* Açık belge varsa kapatır, sonra verilen düzenleyiciyle açar. getBytes yoksa boş açılır. */
  async openWith(kind, getBytes, info) {
    if (this.cur && !(await this.close())) return;
    await this.busy(async () => {
      const bytes = getBytes ? await getBytes() : null;
      this.show(info);
      this.cur = await this.editors[kind].open(bytes, info);
      Recent.add(info);
    });
    if (!this.cur) this.close();
  },

  async mergeStart() {
    const files = await this.pick('merge', [MIME.pdf], true);
    if (!files.length) return;
    await this.openWith('pdf', () => this.load(files[0]), { id: null, name: 'birlesik.pdf', mime: MIME.pdf });
    if (!this.cur) return;
    await this.busy(async () => { for (const f of files.slice(1)) await this.cur.append(await this.load(f)); });
    this.cur.dirty = true;
  },

  show(info) {
    this.info = info;
    $('#docName').textContent = info.name;
    $('#home').hidden = true;
    $('#editor').hidden = false;
    $('#tools').innerHTML = '';
    $('#view').innerHTML = '';
    $('#view').className = '';
    $('#menu').innerHTML = '';
    this.menuItem('Farklı kaydet', () => this.save('new'));
    this.menuItem('Paylaş', () => this.save('share'));
  },

  /* Verilen içeriği yazdırma/PDF ekranına gönderir. */
  printHtml(node, landscape) {
    $('#print').innerHTML = '';
    $('#print').append(node);
    $('#pageStyle').textContent = `@page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 12mm; }`;
    setTimeout(() => Bridge.print(baseName(this.info.name)), 100);
  },

  menuItem(text, fn) { $('#menu').append(el('button', { text, onclick: fn })); },

  async close() {
    if (this.cur && this.cur.dirty && !(await this.confirm('Kaydedilmemiş değişiklikler var. Çıkılsın mı?'))) return false;
    if (this.cur && this.cur.destroy) this.cur.destroy();
    this.cur = null;
    this.info = null;
    $('#editor').hidden = true;
    $('#home').hidden = false;
    this.renderRecent();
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
      this.saving = 'doc';
      Bridge.save(this.info.name, this.cur.mime || this.info.mime, bytes, mode, this.info.id);
    });
  },

  /* Açık belgeyi değiştirmeden ayrı bir dosya kaydettirir (sayfa ayırma, küçültme). */
  exportFile(name, mime, bytes) {
    this.saving = 'export';
    Bridge.save(name, mime, bytes, 'new', null);
  },

  onSaved(ok, msg, info) {
    if (ok && this.cur && this.saving === 'doc') {
      this.cur.dirty = false;
      if (info) { this.info = info; $('#docName').textContent = info.name; }
      Recent.add(this.info);
    }
    this.saving = null;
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
    t.onclick = () => { t.hidden = true; };
    this._t = setTimeout(() => { t.hidden = true; }, msg.startsWith('Hata') ? 7000 : 4000);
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

  /* Tek satırlık metin sor; boş ya da vazgeçilirse null. */
  async ask(label, value = '', placeholder = '') {
    const inp = el('input', { placeholder });
    inp.value = value;
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.modalDone('ok'); });
    const r = await this.modal(el('div', {}, el('label', { text: label }), inp), [{ text: 'Vazgeç', value: null }, { text: 'Tamam', value: 'ok', primary: true }]);
    return r === 'ok' && inp.value.trim() ? inp.value.trim() : null;
  },

  /* Seçenek listesi göster; seçilenin value'su döner. options: [{icon?, text, value}] */
  choose(title, options) {
    const body = el('div', { class: 'choices' }, el('label', { text: title }));
    for (const o of options) body.append(el('button', { onclick: () => this.modalDone(o.value) }, ...(o.icon ? [ic(o.icon)] : []), el('span', { text: o.text })));
    return this.modal(body, [{ text: 'Vazgeç', value: null }]);
  },

  /* Alt çubuk düğmesi: simge + kısa yazı. group verilirse aynı gruptan yalnız biri seçili olur. */
  tool(icon, label, onclick, group) {
    const b = el('button', { class: 'tb', onclick: () => {
      if (group) App.select(group, b);
      onclick(b);
    } }, el('span', { class: 'pill' }, ic(icon)), el('span', { class: 'lb', text: label }));
    if (group) b.dataset.g = group;
    $('#tools').append(b);
    return b;
  },

  select(group, b) {
    document.querySelectorAll(`#tools [data-g="${group}"]`).forEach((x) => x.classList.toggle('on', x === b));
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
