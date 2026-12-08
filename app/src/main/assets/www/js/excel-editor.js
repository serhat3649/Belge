/* Excel (.xlsx): hücre değeri/formül düzeltme. Değişiklikler doğrudan sayfa XML'ine
   yazılır; biçim, renk, kenarlık, grafik ve diğer her şey olduğu gibi kalır. */
'use strict';

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const ROWS_STEP = 500;
const MAX_COLS = 100;

App.editors.xlsx = {
  async open(bytes, info) {
    const ed = new ExcelEditor(info);
    await ed.load(bytes);
    return ed;
  },
};

class ExcelEditor {
  constructor(info) {
    this.mime = /\.xlsm$/i.test(info.name) ? MIME.xlsm : MIME.xlsx;
    this.dirty = false;
    this.edits = {};    // sayfa yolu → {adres: {val, old}} (henüz XML'e yazılmamış)
    this.xmlCache = {};
    this.changed = false;
  }

  async load(bytes) {
    this.bytes = bytes;
    this.zip = await JSZip.loadAsync(bytes);
    this.wb = XLSX.read(bytes, { type: 'array', cellFormula: true, cellNF: true });
    this.paths = await this.sheetPaths();

    App.tool('➕ Satır ekle', () => this.rowOp(1));
    App.tool('➖ Satır sil', () => this.rowOp(-1));

    const v = $('#view');
    this.refEl = el('div', { class: 'ref' });
    this.input = el('input', { placeholder: 'Hücre seç…', enterkeyhint: 'done' });
    this.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.commit(1); } });
    this.input.addEventListener('blur', () => this.commit(0));
    v.append(el('div', { class: 'xl-bar' }, this.refEl, this.input, el('button', { text: '✓', onmousedown: (e) => e.preventDefault(), onclick: () => this.commit(1) })));
    this.wrap = el('div', { class: 'xl-wrap' });
    this.tabs = el('div', { class: 'xl-tabs' });
    v.append(this.wrap, this.tabs);
    this.zoom = 1;
    App.pinch(this.wrap, (f) => { this.table.style.zoom = this.zoom * f; }, (f) => {
      this.zoom = Math.min(3, Math.max(0.4, this.zoom * f));
      this.table.style.zoom = this.zoom;
    });

    this.wb.SheetNames.forEach((name, i) => {
      this.tabs.append(el('button', { text: name, onclick: () => this.showSheet(i) }));
    });
    this.showSheet(0);
  }

  /* workbook.xml + ilişkilerden sayfa adı → XML dosya yolu */
  async sheetPaths() {
    const wbXml = xmlDoc(await this.zip.file('xl/workbook.xml').async('string'));
    const rels = xmlDoc(await this.zip.file('xl/_rels/workbook.xml.rels').async('string'));
    const target = {};
    for (const r of rels.getElementsByTagNameNS(PKG, 'Relationship')) {
      const t = r.getAttribute('Target');
      target[r.getAttribute('Id')] = t.startsWith('/') ? t.slice(1) : 'xl/' + t;
    }
    return [...wbXml.getElementsByTagNameNS(S, 'sheet')].map((s) => target[s.getAttributeNS(REL, 'id')]);
  }

  showSheet(i) {
    this.commit(0);
    this.si = i;
    this.ws = this.wb.Sheets[this.wb.SheetNames[i]];
    [...this.tabs.children].forEach((b, k) => b.classList.toggle('on', k === i));
    this.sel = null;
    this.refEl.textContent = '';
    this.input.value = '';
    const ref = this.ws['!ref'];
    this.range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: 20, c: 8 } };
    // Boş sayfada da yazabilmek için biraz boş alan bırak.
    this.range.e.r = Math.max(this.range.e.r + 10, 30);
    this.range.e.c = Math.min(Math.max(this.range.e.c + 2, 8), this.range.s.c + MAX_COLS);

    this.table = el('table', { class: 'xl' });
    this.table.style.zoom = this.zoom;
    const head = el('tr', {}, el('th', { class: 'rh' }));
    for (let c = this.range.s.c; c <= this.range.e.c; c++) head.append(el('th', { text: XLSX.utils.encode_col(c) }));
    this.table.append(head);
    this.table.addEventListener('click', (e) => { const td = e.target.closest('td'); if (td) this.select(td); });
    this.wrap.innerHTML = '';
    this.wrap.append(this.table);
    this.shown = this.range.s.r;
    this.moreRows();
    this.wrap.scrollTop = 0;
  }

  moreRows() {
    const end = Math.min(this.range.e.r, this.shown + ROWS_STEP - 1);
    const edits = this.edits[this.paths[this.si]] || {};
    for (let r = this.shown; r <= end; r++) {
      const tr = el('tr', {}, el('th', { class: 'rh', text: String(r + 1) }));
      for (let c = this.range.s.c; c <= this.range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const td = el('td');
        td.dataset.a = addr;
        this.paint(td, this.ws[addr]);
        if (addr in edits) td.classList.add('edited');
        tr.append(td);
      }
      this.table.append(tr);
    }
    this.shown = end + 1;
    this.wrap.querySelector('.xl-more')?.remove();
    if (this.shown <= this.range.e.r) {
      this.wrap.append(el('div', { class: 'xl-more' }, el('button', { text: `Sonraki ${ROWS_STEP} satır`, onclick: () => this.moreRows() })));
    }
  }

  paint(td, cell) {
    let s = '';
    if (cell) {
      s = cell.w ?? (cell.v !== undefined ? String(cell.v) : cell.f ? '=' + cell.f : '');
      // Sayılarda Türkçe ayraç: ondalık virgül, binlik nokta.
      if (cell.t === 'n' && !isDate(cell)) s = s.replace(/[.,]/g, (ch) => (ch === '.' ? ',' : '.'));
    }
    td.textContent = s;
    td.classList.toggle('num', !!cell && cell.t === 'n');
  }

  select(td) {
    this.commit(0);
    this.sel?.classList.remove('sel');
    this.sel = td;
    td.classList.add('sel');
    const cell = this.ws[td.dataset.a];
    this.refEl.textContent = td.dataset.a;
    this.input.value = this.shownValue(cell);
    this.orig = this.input.value;
    this.input.focus();
  }

  shownValue(cell) {
    if (!cell) return '';
    if (cell.f) return '=' + cell.f;
    if (cell.t === 'n' && !isDate(cell)) return String(cell.v).replace('.', ',');
    return cell.w ?? String(cell.v ?? '');
  }

  /* Girilen değeri uygula. move: 1 = alttaki hücreye geç. */
  commit(move) {
    const td = this.sel;
    if (!td) return;
    const text = this.input.value;
    if (text !== this.orig) {
      const addr = td.dataset.a;
      const old = this.ws[addr];
      const val = parseInput(text, old);
      const path = this.paths[this.si];
      (this.edits[path] ||= {})[addr] = { val, old };
      this.ws[addr] = val.kind === 'empty' ? undefined
        : val.kind === 'formula' ? { t: 'n', f: val.f, z: old?.z }
        : val.kind === 'num' ? { t: 'n', v: val.n, z: old?.z, w: old?.z ? XLSX.SSF.format(old.z, val.n) : String(val.n) }
        : { t: 's', v: val.s, w: val.s };
      recalc(this.wb);
      this.table.querySelectorAll('td').forEach((x) => this.paint(x, this.ws[x.dataset.a]));
      td.classList.add('edited');
      this.orig = text;
      this.dirty = true;
    }
    if (move) {
      const next = td.parentElement.nextElementSibling?.children[td.cellIndex];
      if (next) { this.select(next); next.scrollIntoView({ block: 'nearest' }); }
    }
  }

  async sheetDoc(path) {
    return (this.xmlCache[path] ||= xmlDoc(await this.zip.file(path).async('string')));
  }

  /* Bekleyen hücre değişikliklerini sayfa XML'lerine yaz. */
  async flush() {
    this.commit(0);
    for (const [path, cells] of Object.entries(this.edits)) {
      const doc = await this.sheetDoc(path);
      const wsName = this.wb.SheetNames[this.paths.indexOf(path)];
      for (const [addr, { val }] of Object.entries(cells)) setCell(doc, addr, val, this.wb.Sheets[wsName]);
      this.zip.file(path, serialize(doc));
      this.changed = true;
    }
    this.edits = {};
  }

  async build() {
    await this.flush();
    if (!this.changed) return this.bytes;
    await this.forceRecalc();
    return this.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: this.mime });
  }

  /* Seçili hücrenin satırına yeni satır ekler (dir=1) ya da o satırı siler (dir=-1).
     Formüller, birleştirilmiş hücreler, grafik aralıkları ve adlar da kaydırılır. */
  async rowOp(dir) {
    if (!this.sel) return App.toast('Önce bir hücre seç');
    const row = XLSX.utils.decode_cell(this.sel.dataset.a).r + 1;
    if (dir < 0 && !(await App.confirm(`${row}. satır silinsin mi?`))) return;
    const top = this.wrap.scrollTop;
    await App.busy(async () => {
      await this.flush();
      const name = this.wb.SheetNames[this.si];
      const sh = (f, own) => shiftFormula(f, name, own, row, dir);
      for (const [k, path] of this.paths.entries()) {
        const doc = await this.sheetDoc(path);
        if (k === this.si) shiftSheet(doc, row, dir);
        for (const f of doc.getElementsByTagNameNS(S, 'f')) f.textContent = sh(f.textContent, k === this.si);
        if (k === this.si) for (const tag of ['formula', 'formula1', 'formula2']) {
          for (const f of doc.getElementsByTagNameNS(S, tag)) f.textContent = sh(f.textContent, true);
        }
        this.zip.file(path, serialize(doc));
      }
      const wbDoc = xmlDoc(await this.zip.file('xl/workbook.xml').async('string'));
      for (const d of wbDoc.getElementsByTagNameNS(S, 'definedName')) d.textContent = sh(d.textContent, false);
      this.zip.file('xl/workbook.xml', serialize(wbDoc));
      for (const path of Object.keys(this.zip.files).filter((n) => /^xl\/charts\/chart\d*\.xml$/.test(n))) {
        const xml = await this.zip.file(path).async('string');
        this.zip.file(path, xml.replace(/<c:f>([^<]*)<\/c:f>/g, (m, f) => '<c:f>' + xmlEsc(sh(xmlUnesc(f), false)) + '</c:f>'));
      }
      this.changed = true;
      this.dirty = true;
      this.wb = XLSX.read(await this.zip.generateAsync({ type: 'uint8array' }), { type: 'array', cellFormula: true, cellNF: true });
      this.showSheet(this.si);
      this.wrap.scrollTop = top;
    });
    App.toast(dir > 0 ? `${row}. satıra boş satır eklendi` : `${row}. satır silindi`);
  }

  /* Formüller Excel'de açılınca yeniden hesaplansın; eski hesap zinciri silinsin. */
  async forceRecalc() {
    const wbPath = 'xl/workbook.xml';
    const doc = xmlDoc(await this.zip.file(wbPath).async('string'));
    const root = doc.documentElement;
    let calc = root.getElementsByTagNameNS(S, 'calcPr')[0];
    if (!calc) {
      calc = doc.createElementNS(S, qname(root, 'calcPr'));
      const after = ['definedNames', 'externalReferences', 'functionGroups', 'sheets']
        .map((n) => root.getElementsByTagNameNS(S, n)[0]).find(Boolean);
      root.insertBefore(calc, after ? after.nextSibling : null);
    }
    calc.setAttribute('fullCalcOnLoad', '1');
    this.zip.file(wbPath, serialize(doc));

    if (this.zip.file('xl/calcChain.xml')) {
      this.zip.remove('xl/calcChain.xml');
      const ct = xmlDoc(await this.zip.file('[Content_Types].xml').async('string'));
      [...ct.getElementsByTagNameNS(CT, 'Override')].filter((o) => /calcChain/.test(o.getAttribute('PartName'))).forEach((o) => o.remove());
      this.zip.file('[Content_Types].xml', serialize(ct));
      const relPath = 'xl/_rels/workbook.xml.rels';
      const rels = xmlDoc(await this.zip.file(relPath).async('string'));
      [...rels.getElementsByTagNameNS(PKG, 'Relationship')].filter((r) => /calcChain/.test(r.getAttribute('Target'))).forEach((r) => r.remove());
      this.zip.file(relPath, serialize(rels));
    }
  }
}

/* ---------- formül hesabı (ekranda güncel sonuç için) ----------
   Dört işlem, karşılaştırma, hücre/aralık başvuruları ve sık kullanılan işlevler.
   Desteklenmeyen formülde Excel'in son kaydettiği değer gösterilmeye devam eder. */

const flat = (a) => a.flat(Infinity);
const nums = (a) => flat(a).filter((x) => typeof x === 'number');
const roundTo = (fn) => (x, d = 0) => { const k = 10 ** d; return Math.sign(x) * fn(Math.abs(x) * k + 1e-9) / k; };
const FN = {
  SUM: (...a) => nums(a).reduce((s, x) => s + x, 0),
  AVERAGE: (...a) => { const n = nums(a); return n.reduce((s, x) => s + x, 0) / n.length; },
  MIN: (...a) => Math.min(...nums(a)),
  MAX: (...a) => Math.max(...nums(a)),
  COUNT: (...a) => nums(a).length,
  COUNTA: (...a) => flat(a).filter((x) => x !== '' && x !== null).length,
  ROUND: roundTo(Math.round), ROUNDUP: roundTo(Math.ceil), ROUNDDOWN: roundTo(Math.floor),
  INT: Math.floor, ABS: Math.abs, SQRT: Math.sqrt, POWER: Math.pow, PI: () => Math.PI, MOD: (a, b) => a - b * Math.floor(a / b),
  IF: (c, a = true, b = false) => (c ? a : b),
  IFERROR: (a, b) => (typeof a === 'number' && !isFinite(a) ? b : a),
  AND: (...a) => flat(a).every(Boolean), OR: (...a) => flat(a).some(Boolean), NOT: (a) => !a,
};

const TOKEN = /\s+|"(?:[^"]|"")*"|(?:'(?:[^']|'')+'|[A-Za-z0-9_.\u00C0-\u024F]+)!\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?|\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?(?![A-Za-z(])|[A-Za-z][A-Za-z0-9.]*\(|TRUE|FALSE|\d+(?:\.\d+)?(?:E[-+]?\d+)?%?|<>|<=|>=|[-+*/^(),<>=]/gy;

/* Excel formülünü JavaScript ifadesine çevirir; tanımadığı bir şey görürse hata atar. */
function toJs(f, sheet) {
  let out = '';
  let pos = 0;
  TOKEN.lastIndex = 0;
  while (pos < f.length) {
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(f);
    if (!m || !m[0]) throw new Error('desteklenmiyor');
    const t = m[0];
    pos = TOKEN.lastIndex;
    if (/^\s+$/.test(t)) continue;
    if (t[0] === '"') out += JSON.stringify(t.slice(1, -1).replace(/""/g, '"'));
    else if (/[A-Z]{1,3}\$?\d/.test(t) && !t.endsWith('(')) {
      let sh = sheet;
      let ref = t;
      if (t.includes('!')) { [sh, ref] = [t.slice(0, t.lastIndexOf('!')), t.slice(t.lastIndexOf('!') + 1)]; sh = sh.replace(/^'|'$/g, '').replace(/''/g, "'"); }
      ref = ref.replace(/\$/g, '');
      out += (ref.includes(':') ? 'R(' : 'C(') + JSON.stringify(sh) + ',' + JSON.stringify(ref) + ')';
    } else if (t.endsWith('(')) {
      const name = t.slice(0, -1).toUpperCase().replace(/^_XLFN\./, '');
      if (!FN[name]) throw new Error('desteklenmiyor');
      out += 'F.' + name + '(';
    } else if (t === 'TRUE' || t === 'FALSE') out += t.toLowerCase();
    else if (t.endsWith('%')) out += '(' + t.slice(0, -1) + '/100)';
    else out += { '^': '**', '=': '==', '<>': '!=' }[t] || t;
  }
  return out;
}

function recalc(wb) {
  const done = new Map();
  const busy = new Set();
  const val = (sh, addr) => {
    const ws = wb.Sheets[sh];
    const cell = ws && ws[addr];
    if (!cell) return 0;
    if (!cell.f) return cell.v ?? 0;
    const key = sh + '!' + addr;
    if (done.has(key)) return done.get(key);
    if (busy.has(key)) throw new Error('döngü');
    busy.add(key);
    try {
      const js = cell._js ??= (() => { try { return toJs(cell.f, sh); } catch { return null; } })();
      if (js === null) return cell.v ?? 0;
      let v = new Function('C', 'R', 'F', 'return (' + js + ');')(val, range, FN);
      if (typeof v === 'boolean') v = v ? 1 : 0;
      cell.v = v;
      cell.t = typeof v === 'number' ? 'n' : 's';
      cell.w = typeof v === 'number' ? (!isFinite(v) ? '#SAYI!' : XLSX.SSF.format(cell.z || 'General', v)) : String(v);
      done.set(key, v);
      return v;
    } finally { busy.delete(key); }
  };
  const range = (sh, ref) => {
    const r = XLSX.utils.decode_range(ref);
    const out = [];
    for (let y = r.s.r; y <= r.e.r; y++) for (let x = r.s.c; x <= r.e.c; x++) {
      const c = wb.Sheets[sh]?.[XLSX.utils.encode_cell({ r: y, c: x })];
      if (c) out.push(c.f ? val(sh, XLSX.utils.encode_cell({ r: y, c: x })) : c.v);
    }
    return out;
  };
  for (const sh of wb.SheetNames) {
    for (const addr of Object.keys(wb.Sheets[sh])) {
      if (addr[0] !== '!' && wb.Sheets[sh][addr].f) { try { val(sh, addr); } catch { /* Excel'deki değer kalsın */ } }
    }
  }
}

/* ---------- satır kaydırma ---------- */

/* Satır numarası n, row satırına ekleme/silme sonrası ne olur? null = silindi. */
function shiftRow(n, row, dir) {
  if (dir > 0) return n >= row ? n + 1 : n;
  if (n === row) return null;
  return n > row ? n - 1 : n;
}

/* "A1" / "A1:C5" / "3:5" / "A:C" alanını kaydırır; tamamen silindiyse null. */
function shiftArea(a, row, dir) {
  const m = a.match(/^(\$?[A-Z]{0,3})(\$?)(\d*)(?::(\$?[A-Z]{0,3})(\$?)(\d*))?$/);
  if (!m || (!m[3] && !m[6])) return a;
  const one = (r) => shiftRow(+r, row, dir);
  if (m[4] === undefined) {
    const r = one(m[3]);
    return r === null ? null : m[1] + m[2] + r;
  }
  let s = +m[3];
  let e = +m[6];
  if (dir < 0 && s === row && e === row) return null;
  s = dir > 0 ? (s >= row ? s + 1 : s) : (s > row ? s - 1 : s);
  e = dir > 0 ? (e >= row ? e + 1 : e) : (e >= row ? e - 1 : e);
  return `${m[1]}${m[2]}${s}:${m[4]}${m[5]}${e}`;
}

const REF_RE = /(?<![A-Za-z0-9_.$!])((?:'(?:[^']|'')+'|[A-Za-z0-9_.\u00C0-\u024F]+)!)?(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)(?![A-Za-z0-9_(!])/g;

/* Formüldeki, değişen sayfaya ait başvuruları kaydırır (tırnak içi metinlere dokunmaz). */
function shiftFormula(f, sheetName, own, row, dir) {
  return f.split(/("(?:[^"]|"")*")/).map((part, i) => (i % 2 ? part : part.replace(REF_RE, (m, pre, ref) => {
    const target = pre ? pre.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'") : null;
    if (target ? target !== sheetName : !own) return m;
    const out = shiftArea(ref, row, dir);
    return out === null ? '#REF!' : (pre || '') + out;
  }))).join('');
}

/* Sayfa XML'inde satırları ve alan öznitelikli öğeleri (birleştirme, bağlantı, koşullu biçim…) kaydırır. */
function shiftSheet(doc, row, dir) {
  const sheetData = doc.getElementsByTagNameNS(S, 'sheetData')[0];
  for (const r of kids(sheetData, 'row')) {
    const n = shiftRow(+r.getAttribute('r'), row, dir);
    if (n === null) { r.remove(); continue; }
    r.setAttribute('r', n);
    for (const c of kids(r, 'c')) {
      const a = c.getAttribute('r');
      if (a) c.setAttribute('r', a.replace(/\d+$/, n));
    }
  }
  const removable = ['mergeCell', 'hyperlink', 'conditionalFormatting', 'dataValidation', 'autoFilter', 'protectedRange'];
  for (const e of [...doc.getElementsByTagNameNS(S, '*')]) {
    for (const at of ['ref', 'sqref']) {
      const v = e.getAttribute(at);
      if (!v) continue;
      const parts = v.split(' ').map((x) => shiftArea(x, row, dir)).filter(Boolean);
      if (parts.length) e.setAttribute(at, parts.join(' '));
      else if (removable.includes(e.localName)) e.remove();
      else e.setAttribute(at, 'A1');
    }
    if (e.localName === 'selection' && e.getAttribute('activeCell')) e.setAttribute('activeCell', 'A1');
  }
  for (const mc of doc.getElementsByTagNameNS(S, 'mergeCells')) mc.setAttribute('count', kids(mc, 'mergeCell').length);
}

const xmlEsc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlUnesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/* ---------- yardımcılar ---------- */

function isDate(cell) { return cell && cell.t === 'n' && cell.z && XLSX.SSF.is_date(cell.z); }

/* Kullanıcı girdisini türüne ayır: boş, formül, sayı (Türkçe virgül), tarih (gg.aa.yyyy), metin. */
function parseInput(text, old) {
  const t = text.trim();
  if (!t) return { kind: 'empty' };
  if (t.startsWith('=') && t.length > 1) return { kind: 'formula', f: t.slice(1) };
  let num = t.replace(/\s/g, '');
  if (num.includes('.') && num.includes(',')) num = num.replace(/\./g, '').replace(',', '.');
  else num = num.replace(',', '.');
  if (/^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(num)) return { kind: 'num', n: parseFloat(num) };
  const d = t.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  if (d && isDate(old)) return { kind: 'num', n: (Date.UTC(+d[3], d[2] - 1, +d[1]) - Date.UTC(1899, 11, 30)) / 86400000 };
  return { kind: 'text', s: text };
}

function xmlDoc(s) { return new DOMParser().parseFromString(s, 'application/xml'); }

function serialize(doc) {
  const s = new XMLSerializer().serializeToString(doc);
  return s.startsWith('<?xml') ? s : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + s;
}

/* Ad alanı önekini (varsa "x:") koruyarak eleman adı üret. */
function qname(ref, name) { return ref.prefix ? ref.prefix + ':' + name : name; }

function kids(n, name) { return [...n.children].filter((c) => c.namespaceURI === S && c.localName === name); }

function setCell(doc, addr, val, ws) {
  const sheetData = doc.getElementsByTagNameNS(S, 'sheetData')[0];
  const mk = (n) => doc.createElementNS(S, qname(sheetData, n));
  const { r, c } = XLSX.utils.decode_cell(addr);

  // Satırı bul ya da sırasına göre ekle.
  let row = kids(sheetData, 'row').find((x) => +x.getAttribute('r') === r + 1);
  if (!row) {
    row = mk('row');
    row.setAttribute('r', r + 1);
    const after = kids(sheetData, 'row').find((x) => +x.getAttribute('r') > r + 1);
    sheetData.insertBefore(row, after || null);
  }
  // r özniteliği olmayan hücrelere adres ver (sıralı yerleşim için).
  let col = 0;
  for (const x of kids(row, 'c')) {
    if (x.getAttribute('r')) col = XLSX.utils.decode_cell(x.getAttribute('r')).c;
    else x.setAttribute('r', XLSX.utils.encode_cell({ r, c: col }));
    col++;
  }
  let cell = kids(row, 'c').find((x) => x.getAttribute('r') === addr);
  if (!cell) {
    cell = mk('c');
    cell.setAttribute('r', addr);
    const after = kids(row, 'c').find((x) => XLSX.utils.decode_cell(x.getAttribute('r')).c > c);
    row.insertBefore(cell, after || null);
  }

  // Paylaşılan formülün ana hücresi değişiyorsa, gruptaki hücrelere açık formül yaz.
  const f0 = kids(cell, 'f')[0];
  if (f0 && f0.getAttribute('t') === 'shared' && f0.getAttribute('ref')) {
    const si = f0.getAttribute('si');
    for (const f of sheetData.getElementsByTagNameNS(S, 'f')) {
      if (f === f0 || f.getAttribute('t') !== 'shared' || f.getAttribute('si') !== si) continue;
      const a = f.parentNode.getAttribute('r');
      f.textContent = (ws[a] && ws[a].f) || f.textContent;
      ['t', 'si', 'ref'].forEach((k) => f.removeAttribute(k));
    }
  }

  for (const x of [...cell.children]) if (['f', 'v', 'is'].includes(x.localName)) x.remove();
  cell.removeAttribute('t');
  const ext = kids(cell, 'extLst')[0] || null;
  if (val.kind === 'formula') {
    const f = mk('f');
    f.textContent = val.f;
    cell.insertBefore(f, ext);
  } else if (val.kind === 'num') {
    const v = mk('v');
    v.textContent = String(val.n);
    cell.insertBefore(v, ext);
  } else if (val.kind === 'text') {
    cell.setAttribute('t', 'inlineStr');
    const is = mk('is');
    const t = mk('t');
    t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    t.textContent = val.s;
    is.append(t);
    cell.insertBefore(is, ext);
  }
}
