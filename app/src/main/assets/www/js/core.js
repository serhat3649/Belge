/* Belge — ortak altyapı: Android köprüsü, dosya açma/kaydetme, son açılanlar, arayüz yardımcıları. */
'use strict';

const MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  images: ['image/jpeg', 'image/png', 'image/webp'],
  zip: ['application/zip', 'application/x-zip-compressed'],
  cad: ['image/vnd.dwg', 'image/x-dwg', 'application/acad', 'application/dwg', 'application/x-dwg', 'image/vnd.dxf', 'application/dxf', 'application/octet-stream'],
};
const OPENABLE = [MIME.pdf, MIME.docx, MIME.xlsx, MIME.xlsm, ...MIME.zip, ...MIME.cad];
const ICON = { pdf: 'file-type-pdf', docx: 'file-type-docx', xlsx: 'file-spreadsheet', dwg: 'vector', zip: 'file-zip' };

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
  files: true,
  hasFileAccess: () => Android.hasFileAccess(),
  requestFileAccess: () => Android.requestFileAccess(),
  findFiles: (token, q) => Android.findFiles(token, q),
  openPath: (path) => Android.openPath(path),
  lockOrientation: (on) => Android.lockOrientation(on),
  navBar: (color, light) => Android.navBar(color, light),
  nightMode: () => Android.nightMode(),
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
  files: false,
  lockOrientation: () => {},
  navBar: () => {},
  nightMode: () => matchMedia('(prefers-color-scheme: dark)').matches,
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
  if (ext === 'zip' || MIME.zip.includes(info.mime)) return 'zip';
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

/* Düğmeye basılı tutunca fn çalışır (ardından gelen tıklama yutulur). */
function onHold(button, fn, ms = 500) {
  let t = 0;
  let fired = false;
  button.addEventListener('pointerdown', () => { fired = false; t = setTimeout(() => { fired = true; navigator.vibrate?.(15); fn(); }, ms); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => button.addEventListener(ev, () => clearTimeout(t)));
  button.addEventListener('click', (e) => { if (fired) { e.stopImmediatePropagation(); fired = false; } }, true);
}

/* Nokta çokgenin içinde mi? (q: [[x,y]…]) */
function inPoly(q, x, y) {
  let c = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    if ((q[i][1] > y) !== (q[j][1] > y) && x < ((q[j][0] - q[i][0]) * (y - q[i][1])) / (q[j][1] - q[i][1]) + q[i][0]) c = !c;
  }
  return c;
}

/* Geri al / ileri al: take() o anki durumu (hızlıca) kopyalar, apply(durum) geri yükler.
   Her değişiklikten ÖNCE push() çağrılır. */
class History {
  constructor(take, apply, limit = 40) {
    this.take = take;
    this.apply = apply;
    this.limit = limit;
    this.back = [];
    this.fwd = [];
  }

  push() {
    this.back.push(this.take());
    if (this.back.length > this.limit) this.back.shift();
    this.fwd = [];
  }

  async undo() {
    if (!this.back.length) return App.toast('Geri alınacak işlem yok');
    this.fwd.push(this.take());
    await this.apply(this.back.pop());
  }

  async redo() {
    if (!this.fwd.length) return App.toast('İleri alınacak işlem yok');
    this.back.push(this.take());
    await this.apply(this.fwd.pop());
  }
}

const Recent = {
  KEY: 'recent',
  list() { try { return JSON.parse(localStorage.getItem(this.KEY)) || []; } catch { return []; } },
  store(l) { try { localStorage.setItem(this.KEY, JSON.stringify(l.slice(0, 5))); } catch { /* yer yoksa geç */ } },
  add(info) {
    if (!info || !info.uri) return;
    this.store([{ uri: info.uri, name: info.name, mime: info.mime, t: Date.now() }, ...this.list().filter((r) => r.uri !== info.uri)]);
  },
  remove(uri) { this.store(this.list().filter((r) => r.uri !== uri)); },
};

/* Yıldızlı dosyalar: ana ekranın en üstünde, sayı sınırı yok. key = uri (son açılanlar) ya da yol (indirilenler) */
const Stars = {
  KEY: 'yildiz',
  list() { try { return JSON.parse(localStorage.getItem(this.KEY)) || []; } catch { return []; } },
  has(key) { return this.list().some((x) => x.key === key); },
  toggle(item) {
    const l = this.list();
    const on = !l.some((x) => x.key === item.key);
    localStorage.setItem(this.KEY, JSON.stringify(on ? [item, ...l] : l.filter((x) => x.key !== item.key)));
    return on;
  },
};

/* Dosya satırına basılı tutunca yıldızla / yıldızı kaldır */
function starHold(button, item) {
  onHold(button, async () => {
    const on = Stars.has(item.key);
    const v = await App.choose(item.name, [{ icon: on ? 'star-off' : 'star', text: on ? 'Yıldızı kaldır' : 'Yıldızla (en üstte dursun)', value: 1 }]);
    if (!v) return;
    App.toast(Stars.toggle(item) ? 'Yıldızlandı' : 'Yıldız kaldırıldı');
    App.renderRecent();
  });
}

const App = {
  editors: {},      // pdf / docx / xlsx / scan modülleri kendini buraya kaydeder
  cur: null,        // açık düzenleyici
  info: null,       // açık dosya {id, name, mime, uri}
  picks: {},
  saving: null,     // 'doc' = açık belgeyi kaydetme, 'export' = ayrı dosya çıkarma

  init() {
    $('#btnOpen').onclick = () => this.pick('open', OPENABLE).then((f) => f[0] && this.openDoc(f[0]));
    $('#btnNew').onclick = async () => {
      const k = await this.choose('Yeni belge', [{ icon: 'file-type-docx', text: 'Word', value: 'docx' }, { icon: 'file-spreadsheet', text: 'Excel', value: 'xlsx' }]);
      if (k) this.newDoc(k);
    };
    $('#btnScan').onclick = () => this.openWith('scan', null, { id: null, name: 'Tarama_' + new Date().toISOString().slice(0, 10) + '.pdf', mime: MIME.pdf });
    $('#btnBack').onclick = () => this.back();
    $('#btnSave').onclick = () => this.save(this.info.id ? 'overwrite' : 'new');
    $('#btnMenu').onclick = (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; };
    $('#btnMenu').addEventListener('mousedown', (e) => e.preventDefault());
    document.addEventListener('click', () => { $('#menu').hidden = true; });
    $('#btnSettings').onclick = () => this.settingsUi();
    this.applyTheme();
    if (localStorage.getItem('ekranKilit')) Bridge.lockOrientation(true);
    this.renderRecent();
    Files.init();
    const inc = Bridge.incoming();
    if (inc) this.openDoc(JSON.parse(inc));
  },

  renderRecent() {
    this.renderStars();
    const box = $('#recent');
    box.innerHTML = '';
    const list = Recent.list().filter((r) => !Stars.has(r.uri));
    if (!list.length) return;
    box.append(el('h2', { text: 'Son açılanlar' }));
    for (const r of list) {
      const open = el('button', { class: 'open', onclick: () => this.openRecent(r) },
        ic(ICON[kindOf(r)] || 'file'),
        el('span', { class: 'nm', text: r.name }),
        el('small', { text: new Date(r.t).toLocaleDateString('tr-TR') }));
      starHold(open, { key: r.uri, uri: r.uri, name: r.name, mime: r.mime });
      box.append(el('div', { class: 'recent' }, open,
        el('button', { class: 'x', 'aria-label': 'Listeden kaldır', onclick: () => { Recent.remove(r.uri); this.renderRecent(); } }, ic('x'))));
    }
  },

  renderStars() {
    const box = $('#stars');
    box.innerHTML = '';
    const list = Stars.list();
    if (!list.length) return;
    box.append(el('h2', { text: 'Yıldızlılar' }));
    for (const s of list) {
      const open = el('button', {
        class: 'open',
        onclick: () => (s.path ? this.openDoc(JSON.parse(Bridge.openPath(s.path))) : this.openRecent({ uri: s.uri })),
      }, ic(ICON[kindOf(s)] || 'file'), el('span', { class: 'nm', text: s.name }), ic('star'));
      starHold(open, s);
      box.append(el('div', { class: 'recent star' }, open));
    }
  },

  /* ---------- ayarlar: tema, ekran döndürme ---------- */

  async settingsUi() {
    const th = localStorage.getItem('tema') || 'light';
    const lock = !!localStorage.getItem('ekranKilit');
    const mark = (on) => (on ? '  ✓' : '');
    const v = await this.choose('Ayarlar', [
      { icon: 'sun', text: 'Açık tema' + mark(th === 'light'), value: 'light' },
      { icon: 'moon', text: 'Koyu tema' + mark(th === 'dark'), value: 'dark' },
      { icon: 'device-mobile', text: 'Telefona göre' + mark(th === 'auto'), value: 'auto' },
      { icon: 'device-mobile-rotated', text: lock ? 'Ekran döndürme kilidini aç' : 'Ekran döndürmeyi kilitle', value: 'lock' },
    ]);
    if (!v) return;
    if (v === 'lock') return this.toggleOrientationLock();
    localStorage.setItem('tema', v);
    this.applyTheme();
  },

  applyTheme() {
    const th = localStorage.getItem('tema') || 'light';
    const dark = th === 'dark' || (th === 'auto' && Bridge.nightMode());
    document.documentElement.dataset.theme = dark ? 'dark' : '';
    Bridge.navBar(dark ? '#1d2229' : '#ffffff', !dark);
  },

  toggleOrientationLock() {
    const on = !localStorage.getItem('ekranKilit');
    localStorage.setItem('ekranKilit', on ? '1' : '');
    Bridge.lockOrientation(on);
    this.toast(on ? 'Ekran bu yönde kilitlendi' : 'Ekran yeniden dönebilir');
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
    if (kind === 'zip') return this.openZip(info);
    await this.openWith(kind, () => this.load(info), info);
  },

  /* Zip içindeki açılabilir dosyaları listeler; seçileni açar (kaydederken yeni dosya olarak). */
  async openZip(info) {
    let entries = [];
    await this.busy(async () => {
      const zip = await JSZip.loadAsync(await this.load(info));
      entries = Object.values(zip.files).filter((f) => !f.dir && !/(^|\/)(__MACOSX|\.)/.test(f.name) && ['pdf', 'docx', 'xlsx', 'dwg'].includes(kindOf({ name: f.name, mime: '' })));
    });
    if (!entries.length) return this.toast('Zip içinde açılabilir dosya yok');
    Recent.add(info);
    const f = entries.length === 1 ? entries[0] : await this.choose(`${info.name} — ${entries.length} dosya`,
      entries.map((e) => ({ icon: ICON[kindOf({ name: e.name, mime: '' })], text: e.name, value: e })));
    if (!f) return;
    const name = f.name.split('/').pop();
    await this.openWith(kindOf({ name, mime: '' }), () => f.async('uint8array'), { id: null, name, mime: '' });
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
      if (this.cur.history) this.historyTools();
      // Menünün en altında (başparmağa en yakın) kaydetme seçenekleri
      if (!this.cur.readOnly) this.menuItem('Farklı kaydet', () => this.save('new'), 'device-floppy');
      this.menuItem('Paylaş', () => this.save('share'), 'share');
      Recent.add(info);
    });
    if (!this.cur) this.close();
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
  },

  /* Verilen içeriği yazdırma/PDF ekranına gönderir. */
  printHtml(node, landscape) {
    $('#print').innerHTML = '';
    $('#print').append(node);
    $('#pageStyle').textContent = `@page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 12mm; }`;
    setTimeout(() => Bridge.print(baseName(this.info.name)), 100);
  },

  /* Her düzenleyicide alt çubuğun başına Geri / İleri */
  historyTools() {
    const h = () => this.cur.history;
    const run = (fn) => this.busy(async () => { await fn(); if (!this.cur.readOnly) this.cur.dirty = true; });
    const undo = this.tool('arrow-back-up', 'Geri', () => run(() => h().undo()));
    const redo = this.tool('arrow-forward-up', 'İleri', () => run(() => h().redo()));
    // Word'de düğmeye basınca yazı seçimi kaybolmasın
    [undo, redo].forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
    const sep = el('span', { class: 'sep' });
    $('#tools').prepend(undo, redo, sep);
  },

  /* Diğer menüsüne seçenek (simgeli). Basınca Word'deki yazı seçimi kaybolmasın. */
  menuItem(text, fn, icon = 'point') {
    const b = el('button', { onclick: fn, onmousedown: (e) => e.preventDefault() }, ic(icon), el('span', { text }));
    $('#menu').append(b);
    return b;
  },

  /* İpucu: her konu için yalnız ilk seferde gösterilir. */
  hint(key, msg) {
    try {
      if (localStorage.getItem('ipucu:' + key)) return;
      localStorage.setItem('ipucu:' + key, '1');
    } catch { /* yer yoksa yine göster */ }
    this.toast(msg);
  },

  async close() {
    if (this.cur && this.cur.dirty && !(await this.confirm('Kaydedilmemiş değişiklikler var. Çıkılsın mı?'))) return false;
    if (this.cur && this.cur.destroy) this.cur.destroy();
    this.cur = null;
    this.info = null;
    $('#editor').hidden = true;
    $('#home').hidden = false;
    this.renderRecent();
    Files.refresh();
    return true;
  },

  /* Android'den: izin ekranından dönüldü ya da uygulama öne geldi. */
  onResume() { if (!this.cur) Files.refresh(); },

  onFiles(token, list) { Files.onFiles(token, list); },

  /* Android geri tuşu: true = işlendi, false = uygulamadan çık. */
  back() {
    if (!$('#modal').hidden) { this.modalDone(null); return true; }
    if (!this.cur && Files.query) { Files.clear(); return true; }
    if (!this.cur) return false;
    this.close();
    return true;
  },

  async save(mode) {
    if (!this.cur) return;
    if (this.cur.prepareSave) {   // düzenleyici kaydetmeden önce soru sorabilir (ör. taramada biçim)
      mode = await this.cur.prepareSave(mode);
      if (!mode) return;
    }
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
    try { await fn(); } catch (e) { console.error(e); this.toast('Hata: ' + e.message); } finally { $('#busy').hidden = true; this.progress(''); }
  },

  /* Bekleme ekranında ilerleme yazısı */
  progress(text) { $('#busyText').textContent = text; },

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

  /* İki parmakla yakınlaştırma; parmakların ortasındaki nokta yerinde kalır.
     scroller: kaydırılan kutu, content: CSS zoom ile büyüyen öğe (ya da onu veren işlev), get/set: kalıcı yakınlık.
     relative: içerik bırakınca set() ile yeniden çiziliyorsa (PDF), canlı önizleme göreli büyütülür. */
  pinchZoom(scroller, content, { get, set, min = 0.4, max = 4, relative = false }) {
    let d0 = 0;
    let z0 = 1;
    let z = 1;
    let ax = 0;
    let ay = 0;
    let px = 0;
    let py = 0;
    const target = () => (typeof content === 'function' ? content() : content);
    const two = (t) => [Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY), (t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];
    const place = () => {
      const k = relative ? z / z0 : z;
      scroller.scrollLeft = ax * k - px;
      scroller.scrollTop = ay * k - py;
    };
    scroller.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 2) return;
      const [d, cx, cy] = two(e.touches);
      const r = scroller.getBoundingClientRect();
      d0 = d;
      z0 = z = get();
      px = cx - r.left;
      py = cy - r.top;
      const k = relative ? 1 : z0;
      ax = (scroller.scrollLeft + px) / k;
      ay = (scroller.scrollTop + py) / k;
    }, { passive: true });
    scroller.addEventListener('touchmove', (e) => {
      if (!d0 || e.touches.length !== 2) return;
      e.preventDefault();
      z = Math.min(max, Math.max(min, (z0 * two(e.touches)[0]) / d0));
      target().style.zoom = relative ? z / z0 : z;
      place();
    }, { passive: false });
    const end = () => {
      if (!d0) return;
      d0 = 0;
      if (relative) target().style.zoom = '';
      set(z);
      place();
    };
    scroller.addEventListener('touchend', end);
    scroller.addEventListener('touchcancel', end);
  },
};

window.App = App;
