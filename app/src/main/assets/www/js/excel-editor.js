/* Excel (.xlsx): hücre değeri/formül düzeltme, kalın/dolgu, satır-sütun ekleme/silme, sıralama, PDF.
   Değişiklikler doğrudan sayfa XML'ine yazılır; biçim, kenarlık, grafik ve diğer her şey korunur. */
'use strict';

const S = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const ROWS_STEP = 500;
const MAX_COLS = 100;
const FILLS = [['Yok', null], ['Sarı', 'FFFFFF00'], ['Yeşil', 'FFC6EFCE'], ['Mavi', 'FFDDEBF7'], ['Turuncu', 'FFFCE4D6'], ['Kırmızı', 'FFFFC7CE'], ['Gri', 'FFD9D9D9']];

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
    this.edits = {};       // sayfa yolu → {adres: {val, old}} (henüz XML'e yazılmamış)
    this.xmlCache = {};    // sayfa yolu → XML belgesi
    this.changed = false;  // dosya içeriği değişti mi (kaydederken yeniden paketlenir)
    this.styleCache = {};  // "s|değişiklik" → yeni stil indeksi
  }

  async load(bytes) {
    this.bytes = bytes;
    this.zip = await JSZip.loadAsync(bytes);
    this.wb = XLSX.read(bytes, { type: 'array', cellFormula: true, cellNF: true, sheetStubs: true });
    this.paths = await this.sheetPaths();
    await this.loadStyles();
    recalc(this.wb);

    // Geri/ileri: zip girişleri (her değişiklikte yenisi oluşur, eskisi kopyada kalır) + bekleyen hücre değerleri
    this.history = new History(
      () => ({ files: { ...this.zip.files }, edits: JSON.parse(JSON.stringify(this.edits)) }),
      async (snap) => {
        this.zip.files = { ...snap.files };
        this.edits = snap.edits;
        this.xmlCache = {};
        this.styleCache = {};
        await this.loadStyles();
        await this.reload();
      });

    App.tool('sum', 'Topla', () => this.autoSum());
    App.tool('bold', 'Kalın', () => this.restyle({ bold: !this.isBold(this.selAddr()) }));
    this.fillColor = FILLS[1][1];
    this.btnFill = App.tool('bucket-droplet', 'Dolgu', () => this.fillTap());
    onHold(this.btnFill, () => this.fillUi());
    this.showFillColor();
    App.tool('eraser', 'Sil', () => this.clearUi());
    App.menuItem('Satır ekle', () => this.shiftOp('r', 1), 'row-insert-top');
    App.menuItem('Satır sil', () => this.shiftOp('r', -1), 'row-remove');
    App.menuItem('Sütun ekle', () => this.shiftOp('c', 1), 'column-insert-left');
    App.menuItem('Sütun sil', () => this.shiftOp('c', -1), 'column-remove');
    App.menuItem('Sırala', () => this.sortUi(), 'arrows-sort');
    App.menuItem('Filtre (seçili sütun)', () => (this.sel ? this.filterUi(XLSX.utils.decode_cell(this.sel.dataset.a).c) : App.toast('Önce filtrelenecek sütundan bir hücre seç')), 'filter');
    App.menuItem('Filtreyi kaldır', () => this.clearFilter(), 'filter-off');
    App.menuItem('Başlığı sabitle (dondur)', () => this.freezeUi(), 'pin');
    App.menuItem('Hücreleri birleştir / ayır', () => this.mergeToggle(), 'arrows-join');
    App.menuItem('Kenarlık', () => this.borderUi(), 'border-all');
    App.menuItem('PDF olarak kaydet', () => this.print(), 'file-type-pdf');

    const v = $('#view');
    this.refEl = el('div', { class: 'ref' });
    this.input = el('input', { placeholder: 'Hücre seç…', enterkeyhint: 'done' });
    this.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); this.commit(1); } });
    this.input.addEventListener('blur', () => this.commit(0));
    v.append(el('div', { class: 'xl-bar' }, this.refEl, this.input, el('button', { 'aria-label': 'Onayla', onmousedown: (e) => e.preventDefault(), onclick: () => this.commit(1) }, ic('check'))));
    this.wrap = el('div', { class: 'xl-wrap' });
    this.tabs = el('div', { class: 'xl-tabs' });
    v.append(this.wrap, this.tabs);
    this.zoom = 1;
    App.pinchZoom(this.wrap, () => this.table, { get: () => this.zoom, set: (z) => { this.zoom = z; }, min: 0.4, max: 3 });

    this.wb.SheetNames.forEach((name, i) => {
      this.tabs.append(el('button', { text: name, onclick: () => this.showSheet(i) }));
    });
    await this.showSheet(0);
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

  get path() { return this.paths[this.si]; }

  async sheetDoc(path) {
    return (this.xmlCache[path] ||= xmlDoc(await this.zip.file(path).async('string')));
  }

  /* ---------- görünüm ---------- */

  async showSheet(i) {
    this.commit(0);
    this.si = i;
    this.ws = this.wb.Sheets[this.wb.SheetNames[i]];
    [...this.tabs.children].forEach((b, k) => b.classList.toggle('on', k === i));
    this.sel = null;
    this.refEl.textContent = '';
    this.input.value = '';

    // Hücre stil indeksleri (s) sayfa XML'inden okunur.
    this.sMap = new Map();
    const doc = await this.sheetDoc(this.path);
    for (const c of doc.getElementsByTagNameNS(S, 'c')) {
      if (c.getAttribute('s')) this.sMap.set(c.getAttribute('r'), +c.getAttribute('s'));
    }
    this.readSheetView(doc);
    if (this.hiddenRows.size) recalc(this.wb);   // SUBTOTAL gizli satırları bilsin

    const ref = this.ws['!ref'];
    this.range = ref ? XLSX.utils.decode_range(ref) : { s: { r: 0, c: 0 }, e: { r: 20, c: 8 } };
    // Boş sayfada da yazabilmek için biraz boş alan bırak.
    this.range.e.r = Math.max(this.range.e.r + 10, 30);
    this.range.e.c = Math.min(Math.max(this.range.e.c + 2, 8), this.range.s.c + MAX_COLS);

    this.table = el('table', { class: 'xl' });
    this.table.style.zoom = this.zoom;
    const head = el('tr', {}, el('th', { class: 'rh' }));
    this.heads = new Map();
    this.trs = new Map();
    this.cells = new Map();
    for (let c = this.range.s.c; c <= this.range.e.c; c++) {
      const th = el('th', { text: XLSX.utils.encode_col(c) });
      onHold(th, () => this.filterUi(c));   // sütun harfine basılı tut: filtre
      this.heads.set(c, th);
      head.append(th);
    }
    this.table.append(head);
    this.markFilterHeads();
    this.table.addEventListener('click', (e) => {
      const td = e.target.closest('td');
      if (this.skipClick) { this.skipClick = false; return; }
      if (td && this.painting) return this.restyle({ fill: this.fillColor }, [td.dataset.a]);
      if (td) this.select(td);
    });
    this.bindRangeSelect();
    this.rng = null;
    this.wrap.innerHTML = '';
    this.wrap.append(this.table);
    this.shown = this.range.s.r;
    this.moreRows();
    this.wrap.scrollTop = 0;
    requestAnimationFrame(() => this.applyFreeze());
  }

  /* Sabitlenen bölme, gizli (filtrelenmiş) satırlar, filtre ve birleşik hücreler */
  readSheetView(doc) {
    const pane = doc.getElementsByTagNameNS(S, 'pane')[0];
    this.freeze = pane && (pane.getAttribute('state') || '').startsWith('frozen')
      ? { x: +(pane.getAttribute('xSplit') || 0), y: +(pane.getAttribute('ySplit') || 0) } : null;
    const rows = kids(doc.getElementsByTagNameNS(S, 'sheetData')[0], 'row');
    this.hiddenRows = new Set(rows.filter((r) => ['1', 'true'].includes(r.getAttribute('hidden'))).map((r) => +r.getAttribute('r') - 1));
    this.ws['!hidden'] = this.hiddenRows;   // SUBTOTAL yalnız görünen satırları toplasın
    const af = kids(doc.documentElement, 'autoFilter')[0];
    this.filter = af && af.getAttribute('ref') ? { ref: XLSX.utils.decode_range(af.getAttribute('ref')), cols: new Set(kids(af, 'filterColumn').map((f) => +f.getAttribute('colId'))) } : null;
    this.merges = this.ws['!merges'] || [];
    this.mStart = new Map();
    this.mCover = new Set();
    for (const m of this.merges) {
      if ((m.e.r - m.s.r + 1) * (m.e.c - m.s.c + 1) > 20000) continue;
      this.mStart.set(XLSX.utils.encode_cell(m.s), m);
      for (let r = m.s.r; r <= m.e.r; r++) for (let c = m.s.c; c <= m.e.c; c++) if (r !== m.s.r || c !== m.s.c) this.mCover.add(XLSX.utils.encode_cell({ r, c }));
    }
  }

  markFilterHeads() {
    for (const [c, th] of this.heads) th.classList.toggle('flt', !!this.filter && this.filter.cols.has(c - this.filter.ref.s.c));
  }

  /* Dondurulan satır/sütunlar kaydırınca yerinde kalır (yapışkan konum). */
  applyFreeze() {
    if (!this.table) return;
    this.table.querySelectorAll('.fz').forEach((x) => { x.classList.remove('fz', 'fzr', 'fzc', 'fzl'); x.style.top = x.style.left = ''; });
    const { x = 0, y = 0 } = this.freeze || {};
    if (!x && !y) return;
    const head = this.table.rows[0];
    let top = head.offsetHeight;
    const lefts = new Map();
    let left = head.cells[0].offsetWidth;
    for (let c = this.range.s.c; c < x; c++) { lefts.set(c, left); left += this.heads.get(c)?.offsetWidth || 0; }
    for (let r = this.range.s.r; r < y; r++) {
      const tr = this.trs.get(r);
      if (!tr) continue;
      tr.querySelectorAll('td').forEach((td) => { td.classList.add('fz', 'fzr'); td.style.top = top + 'px'; if (r === y - 1) td.classList.add('fzl'); });
      if (!tr.hidden) top += tr.offsetHeight;
    }
    if (x) {
      for (const [addr, td] of this.cells) {
        const c = XLSX.utils.decode_cell(addr).c;
        if (!lefts.has(c)) continue;
        td.classList.add('fz', 'fzc');
        td.style.left = lefts.get(c) + 'px';
      }
    }
  }

  moreRows() {
    const end = Math.min(this.range.e.r, this.shown + ROWS_STEP - 1);
    const edits = this.edits[this.path] || {};
    for (let r = this.shown; r <= end; r++) {
      const tr = el('tr', {}, el('th', { class: 'rh', text: String(r + 1) }));
      tr.hidden = this.hiddenRows.has(r);
      this.trs.set(r, tr);
      for (let c = this.range.s.c; c <= this.range.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (this.mCover.has(addr)) continue;   // birleşik hücrenin kapladığı yer
        const td = el('td');
        td.dataset.a = addr;
        const m = this.mStart.get(addr);
        if (m) { td.colSpan = Math.min(m.e.c, this.range.e.c) - c + 1; td.rowSpan = m.e.r - r + 1; td.classList.add('mrg'); }
        this.cells.set(addr, td);
        this.paint(td);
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

  paint(td) {
    const cell = this.ws[td.dataset.a];
    td.textContent = cellText(cell);
    td.classList.toggle('num', !!cell && cell.t === 'n');
    td.style.cssText = this.css[this.sMap.get(td.dataset.a)] || '';
  }

  select(td, focus = true) {
    this.commit(0);
    this.sel?.classList.remove('sel');
    this.sel = td;
    td.classList.add('sel');
    this.setRange(null);
    const cell = this.ws[td.dataset.a];
    this.refEl.textContent = td.dataset.a;
    this.input.value = editText(cell);
    this.orig = this.input.value;
    if (focus) this.input.focus();
  }

  selAddr() { return this.sel ? this.sel.dataset.a : null; }

  /* Seçili hücreler: aralık varsa hepsi, yoksa tek hücre */
  selAddrs() {
    if (!this.sel) return [];
    if (!this.rng) return [this.sel.dataset.a];
    const out = [];
    for (let r = this.rng.s.r; r <= this.rng.e.r; r++) for (let c = this.rng.s.c; c <= this.rng.e.c; c++) out.push(XLSX.utils.encode_cell({ r, c }));
    return out;
  }

  /* Basılı tutup kaydırınca aralık seçimi (dokunmatik). */
  bindRangeSelect() {
    let timer = 0;
    let selecting = false;
    let start = null;
    this.table.addEventListener('touchstart', (e) => {
      const td = e.touches.length === 1 && e.target.closest('td');
      if (!td) return;
      start = [e.touches[0].clientX, e.touches[0].clientY];
      timer = setTimeout(() => {
        selecting = true;
        this.skipClick = true;
        this.select(td, false);
        navigator.vibrate?.(15);
      }, 400);
    }, { passive: true });
    this.table.addEventListener('touchmove', (e) => {
      const t = e.touches[0];
      if (!selecting) {
        if (start && Math.hypot(t.clientX - start[0], t.clientY - start[1]) > 8) clearTimeout(timer);
        return;
      }
      e.preventDefault();
      const td = document.elementFromPoint(t.clientX, t.clientY)?.closest('.xl td');
      if (td) this.setRange(td);
    }, { passive: false });
    const end = () => { clearTimeout(timer); selecting = false; start = null; };
    this.table.addEventListener('touchend', end);
    this.table.addEventListener('touchcancel', end);
  }

  /* Seçili hücreden td'ye kadar aralık (td null ise aralık kalkar). */
  setRange(td) {
    this.table.querySelectorAll('td.rng').forEach((x) => x.classList.remove('rng'));
    const a = this.sel && XLSX.utils.decode_cell(this.sel.dataset.a);
    const b = td && XLSX.utils.decode_cell(td.dataset.a);
    this.rng = a && b && (a.r !== b.r || a.c !== b.c)
      ? { s: { r: Math.min(a.r, b.r), c: Math.min(a.c, b.c) }, e: { r: Math.max(a.r, b.r), c: Math.max(a.c, b.c) } } : null;
    this.input.readOnly = !!this.rng;
    this.input.placeholder = 'Hücre seç… (basılı tutup kaydır: çoklu seçim)';
    if (!this.rng) return;
    for (let r = this.rng.s.r; r <= this.rng.e.r; r++) {
      for (let c = this.rng.s.c; c <= this.rng.e.c; c++) this.cells.get(XLSX.utils.encode_cell({ r, c }))?.classList.add('rng');
    }
    // Aralık özeti: toplam, ortalama, sayı (filtreyle gizlenen satırlar hariç)
    const nums = this.selAddrs().filter((x) => !this.hiddenRows.has(XLSX.utils.decode_cell(x).r)).map((x) => this.ws[x]).filter((c) => c && c.t === 'n' && typeof c.v === 'number').map((c) => c.v);
    const sum = nums.reduce((x, y) => x + y, 0);
    const f = (v) => v.toLocaleString('tr-TR', { maximumFractionDigits: 2 });
    this.refEl.textContent = XLSX.utils.encode_range(this.rng);
    this.input.value = '';
    this.orig = '';
    this.input.placeholder = nums.length ? `Toplam ${f(sum)} · Ort. ${f(sum / nums.length)} · ${nums.length} sayı` : `${this.selAddrs().length} hücre seçili`;
  }

  /* Bir hücreye değer yazar (bekleyen değişikliklere ekler). */
  setValue(addr, text) {
    const old = this.ws[addr];
    const val = parseInput(text, old);
    (this.edits[this.path] ||= {})[addr] = { val, old };
    putCell(this.ws, addr, val, old);
    this.dirty = true;
  }

  /* Hesapları yenileyip tabloyu yeniden boyar; değişen hücreleri işaretler. */
  refresh() {
    recalc(this.wb);
    const edits = this.edits[this.path] || {};
    this.table.querySelectorAll('td').forEach((x) => { this.paint(x); if (x.dataset.a in edits) x.classList.add('edited'); });
  }

  /* Girilen değeri uygula. move: 1 = alttaki hücreye geç. */
  commit(move) {
    const td = this.sel;
    if (!td) return;
    const text = this.input.value;
    if (!this.rng && text !== this.orig) {
      this.history.push();
      this.setValue(td.dataset.a, text);
      this.refresh();
      this.orig = text;
    }
    if (move) {
      // Alttaki ilk görünen hücre (birleşik ve gizli satırlar atlanır)
      const { r, c } = XLSX.utils.decode_cell(td.dataset.a);
      for (let k = r + td.rowSpan; k < this.shown; k++) {
        const next = this.cells.get(XLSX.utils.encode_cell({ r: k, c }));
        if (next && !this.trs.get(k)?.hidden) { this.select(next); next.scrollIntoView({ block: 'nearest' }); break; }
      }
    }
  }

  /* ---------- biçim (kalın, dolgu) ---------- */

  async loadStyles() {
    const f = this.zip.file('xl/styles.xml');
    this.stDoc = f ? xmlDoc(await f.async('string')) : null;
    this.readStyles();
  }

  section(name) { return this.stDoc && this.stDoc.getElementsByTagNameNS(S, name)[0]; }

  readStyles() {
    const list = (sec, item) => (this.section(sec) ? kids(this.section(sec), item) : []);
    this.fonts = list('fonts', 'font');
    this.fills = list('fills', 'fill');
    this.xfs = list('cellXfs', 'xf');
    this.borders = list('borders', 'border');
    const W = { thin: '1px solid', hair: '1px solid', medium: '2px solid', thick: '3px solid', double: '3px double', dashed: '1px dashed', dotted: '1px dotted', mediumDashed: '2px dashed' };
    this.css = this.xfs.map((xf) => {
      const out = [];
      const bd = this.borders[+xf.getAttribute('borderId') || 0];
      if (bd) {
        for (const side of ['left', 'right', 'top', 'bottom']) {
          const e = kids(bd, side)[0];
          const st = e && e.getAttribute('style');
          if (st && st !== 'none') out.push(`border-${side}:${W[st] || '1px solid'} ${argb(kids(e, 'color')[0]) || '#000'}`);
        }
      }
      const font = this.fonts[+xf.getAttribute('fontId') || 0];
      if (font) {
        if (flagOn(font, 'b')) out.push('font-weight:700');
        if (flagOn(font, 'i')) out.push('font-style:italic');
        const col = argb(kids(font, 'color')[0]);
        if (col) out.push('color:' + col);
      }
      const pf = this.fills[+xf.getAttribute('fillId') || 0] && kids(this.fills[+xf.getAttribute('fillId') || 0], 'patternFill')[0];
      if (pf && pf.getAttribute('patternType') === 'solid') {
        const bg = argb(kids(pf, 'fgColor')[0]);
        if (bg) out.push('background:' + bg);
      }
      const al = kids(xf, 'alignment')[0];
      if (al && al.getAttribute('vertical') === 'center') out.push('vertical-align:middle');
      if (al && al.getAttribute('horizontal')) out.push('text-align:' + ({ centerContinuous: 'center', fill: 'left', justify: 'left', distributed: 'center' }[al.getAttribute('horizontal')] || al.getAttribute('horizontal')));
      return out.join(';');
    });
  }

  isBold(addr) {
    const xf = this.xfs[this.sMap.get(addr) || 0];
    return !!xf && !!this.fonts[+xf.getAttribute('fontId') || 0] && flagOn(this.fonts[+xf.getAttribute('fontId') || 0], 'b');
  }

  /* Dolgu: aralık seçiliyse onu boyar; değilse boyama modunu açar/kapatır (her dokunulan hücre boyanır). */
  fillTap() {
    if (this.rng) return this.restyle({ fill: this.fillColor });
    this.painting = !this.painting;
    this.btnFill.classList.toggle('on', this.painting);
    if (this.painting) App.hint('dolgu', 'Boyamak istediğin hücrelere dokun. Rengi değiştirmek için Dolgu\'ya basılı tut.');
  }

  /* Dolgu'ya basılı tutunca: renk seç, boyama modu açılır. */
  async fillUi() {
    const row = el('div', { class: 'row' });
    FILLS.forEach(([name, rgb]) => row.append(el('button', {
      class: 'swatch' + (rgb === this.fillColor ? ' on' : ''), 'aria-label': name, style: 'background:' + (rgb ? '#' + rgb.slice(2) : '#fff'), onclick: () => App.modalDone({ rgb }),
    })));
    const r = await App.modal(el('div', {}, el('label', { text: 'Dolgu rengi (beyaz = dolguyu kaldır)' }), row), [{ text: 'Kapat', value: null }]);
    if (!r) return;
    this.fillColor = r.rgb;
    this.showFillColor();
    if (this.rng) return this.restyle({ fill: this.fillColor });
    this.painting = true;
    this.btnFill.classList.add('on');
    App.toast('Boyamak istediğin hücrelere dokun');
  }

  showFillColor() {
    this.btnFill.querySelector('.pill').style.boxShadow = `inset 0 -4px 0 ${this.fillColor ? '#' + this.fillColor.slice(2) : '#ccc'}`;
  }

  /* Otomatik toplam: aralık seçiliyse her sütunun altına, tek hücrede üstündeki (yoksa solundaki) sayıların toplamı. */
  autoSum() {
    if (!this.sel) return App.toast('Önce bir hücre ya da aralık seç');
    const E = XLSX.utils.encode_cell;
    const num = (r, c) => { const x = this.ws[E({ r, c })]; return x && x.t === 'n' && typeof x.v === 'number'; };
    const targets = [];
    const SUM = this.hiddenRows.size ? 'SUBTOTAL(109,' : 'SUM(';   // filtre varken yalnız görünenler
    if (this.rng) {
      const { s: a, e: b } = this.rng;
      for (let c = a.c; c <= b.c; c++) {
        const t = E({ r: b.r + 1, c });
        if (!this.ws[t] || this.ws[t].v === undefined || this.ws[t].v === '') targets.push([t, `${SUM}${E({ r: a.r, c })}:${E({ r: b.r, c })})`]);
      }
    } else {
      const { r, c } = XLSX.utils.decode_cell(this.sel.dataset.a);
      let k = r - 1;
      while (k >= 0 && num(k, c)) k--;
      if (k < r - 1) targets.push([this.sel.dataset.a, `${SUM}${E({ r: k + 1, c })}:${E({ r: r - 1, c })})`]);
      else {
        k = c - 1;
        while (k >= 0 && num(r, k)) k--;
        if (k < c - 1) targets.push([this.sel.dataset.a, `${SUM}${E({ r, c: k + 1 })}:${E({ r, c: c - 1 })})`]);
      }
    }
    if (!targets.length) return App.toast('Toplanacak sayı bulunamadı');
    this.history.push();
    for (const [addr, f] of targets) this.setValue(addr, '=' + f);
    this.refresh();
    if (!this.rng) { this.input.value = editText(this.ws[this.sel.dataset.a]); this.orig = this.input.value; }
    App.toast(targets.length > 1 ? `${targets.length} sütuna toplam eklendi` : `=${targets[0][1]}`);
  }

  /* Seçili hücrenin içeriğini ve/veya biçimini siler. */
  async clearUi() {
    if (!this.sel) return App.toast('Önce bir hücre seç');
    const r = await App.choose(this.rng ? `${XLSX.utils.encode_range(this.rng)} (${this.selAddrs().length} hücre)` : `${this.selAddr()} hücresi`, [
      { text: 'İçeriği sil', value: 'content' },
      { text: 'Biçimi sil (kalın, renk…)', value: 'format' },
      { text: 'İkisini de sil', value: 'both' },
    ]);
    if (!r) return;
    if (r !== 'format') {
      this.history.push();
      for (const a of this.selAddrs()) if (this.ws[a]) this.setValue(a, '');
      this.refresh();
      if (!this.rng) { this.input.value = ''; this.orig = ''; }
    }
    if (r !== 'content') await this.restyle({ reset: true });
  }

  /* Seçili hücrenin stilini kopyalayıp değiştirir (kalın aç/kapa, dolgu ya da sıfırlama). */
  async restyle(change, addrs = this.selAddrs(), push = true) {
    if (!addrs.length) return App.toast('Önce bir hücre seç');
    if (addrs.length > 5000) return App.toast('En fazla 5000 hücre seçilebilir');
    if (!this.section('cellXfs')) return App.toast('Bu dosyada biçim bilgisi yok');
    if (push) this.history.push();
    const doc = await this.sheetDoc(this.path);
    let stylesChanged = false;
    for (const addr of addrs) {
      const cell = ensureCell(doc, addr);
      if (change.reset) { cell.removeAttribute('s'); this.sMap.delete(addr); continue; }
      const s = +(cell.getAttribute('s') || 0);
      const key = s + '|' + JSON.stringify(change);
      if (this.styleCache[key] === undefined) { this.styleCache[key] = this.newStyle(s, change); stylesChanged = true; }
      cell.setAttribute('s', this.styleCache[key]);
      this.sMap.set(addr, this.styleCache[key]);
    }
    if (stylesChanged) { this.zip.file('xl/styles.xml', serialize(this.stDoc)); this.readStyles(); }
    this.zip.file(this.path, serialize(doc));
    this.changed = true;
    this.dirty = true;
    const set = new Set(addrs);
    this.table.querySelectorAll('td').forEach((td) => set.has(td.dataset.a) && this.paint(td));
  }

  /* s stilinin kopyasını değişiklikle (kalın / dolgu) ekler; yeni indeksi döndürür. */
  newStyle(s, change) {
    const xf = (this.xfs[s] || this.xfs[0]).cloneNode(true);
    const mk = (parent, name) => this.stDoc.createElementNS(S, qname(parent, name));
    if ('bold' in change) {
      const font = this.fonts[+xf.getAttribute('fontId') || 0].cloneNode(true);
      kids(font, 'b').forEach((b) => b.remove());
      if (change.bold) font.insertBefore(mk(font, 'b'), font.firstChild);
      xf.setAttribute('fontId', appendCounted(this.section('fonts'), font));
      xf.setAttribute('applyFont', '1');
    }
    if ('fill' in change) {
      let id = 0;
      if (change.fill) {
        const fs = this.section('fills');
        const fill = mk(fs, 'fill');
        const pf = mk(fs, 'patternFill');
        pf.setAttribute('patternType', 'solid');
        const fg = mk(fs, 'fgColor');
        fg.setAttribute('rgb', change.fill);
        const bg = mk(fs, 'bgColor');
        bg.setAttribute('indexed', '64');
        pf.append(fg, bg);
        fill.append(pf);
        id = appendCounted(fs, fill);
      }
      xf.setAttribute('fillId', id);
      xf.setAttribute('applyFill', '1');
    }
    if (change.border && this.section('borders')) {
      const bs = this.section('borders');
      const base = this.borders[+xf.getAttribute('borderId') || 0];
      const b = base ? base.cloneNode(true) : mk(bs, 'border');
      const ORDER = ['start', 'end', 'left', 'right', 'top', 'bottom', 'diagonal', 'vertical', 'horizontal'];
      for (const [k, side] of [['l', 'left'], ['r', 'right'], ['t', 'top'], ['b', 'bottom']]) {
        if (!(k in change.border)) continue;
        let e = kids(b, side)[0];
        if (!e) {
          e = mk(bs, side);
          b.insertBefore(e, [...b.children].find((x) => ORDER.indexOf(x.localName) > ORDER.indexOf(side)) || null);
        }
        [...e.children].forEach((x) => x.remove());
        e.removeAttribute('style');
        if (change.border[k]) {
          e.setAttribute('style', change.border[k]);
          const col = mk(bs, 'color');
          col.setAttribute('indexed', '64');
          e.append(col);
        }
      }
      xf.setAttribute('borderId', appendCounted(bs, b));
      xf.setAttribute('applyBorder', '1');
    }
    if (change.center) {
      let al = kids(xf, 'alignment')[0];
      if (!al) { al = mk(xf, 'alignment'); xf.insertBefore(al, xf.firstChild); }
      al.setAttribute('horizontal', 'center');
      al.setAttribute('vertical', 'center');
      xf.setAttribute('applyAlignment', '1');
    }
    return appendCounted(this.section('cellXfs'), xf);
  }

  /* ---------- kenarlık, birleştirme, dondurma, filtre ---------- */

  async borderUi() {
    if (!this.sel) return App.toast('Önce bir hücre ya da aralık seç');
    if (!this.section('borders')) return App.toast('Bu dosyada kenarlık bilgisi yok');
    const v = await App.choose('Kenarlık', [
      { icon: 'border-all', text: 'Tüm kenarlar', value: 'all' },
      { icon: 'border-outer', text: 'Dış çerçeve', value: 'outer' },
      { icon: 'border-bottom', text: 'Alt çizgi', value: 'bottom' },
      { icon: 'border-outer', text: 'Kalın dış çerçeve', value: 'thick' },
      { icon: 'border-none', text: 'Kenarlıkları kaldır', value: 'none' },
    ]);
    if (!v) return;
    const g = this.rng || { s: XLSX.utils.decode_cell(this.selAddr()), e: XLSX.utils.decode_cell(this.selAddr()) };
    if ((g.e.r - g.s.r + 1) * (g.e.c - g.s.c + 1) > 5000) return App.toast('En fazla 5000 hücre seçilebilir');
    const groups = new Map();
    for (let r = g.s.r; r <= g.e.r; r++) {
      for (let c = g.s.c; c <= g.e.c; c++) {
        let b = {};
        if (v === 'all') b = { l: 'thin', r: 'thin', t: 'thin', b: 'thin' };
        else if (v === 'none') b = { l: '', r: '', t: '', b: '' };
        else if (v === 'bottom') { if (r === g.e.r) b.b = 'thin'; } else {
          const st = v === 'thick' ? 'medium' : 'thin';
          if (c === g.s.c) b.l = st;
          if (c === g.e.c) b.r = st;
          if (r === g.s.r) b.t = st;
          if (r === g.e.r) b.b = st;
        }
        if (!Object.keys(b).length) continue;
        const key = JSON.stringify(b);
        if (!groups.has(key)) groups.set(key, { b, addrs: [] });
        groups.get(key).addrs.push(XLSX.utils.encode_cell({ r, c }));
      }
    }
    this.history.push();
    for (const { b, addrs } of groups.values()) await this.restyle({ border: b }, addrs, false);
  }

  /* Seçili aralığı birleştirir; birleşik hücre seçiliyse ayırır. */
  async mergeToggle() {
    if (!this.sel) return App.toast('Önce bir hücre ya da aralık seç');
    const a = XLSX.utils.decode_cell(this.selAddr());
    const inside = (m, p) => p.r >= m.s.r && p.r <= m.e.r && p.c >= m.s.c && p.c <= m.e.c;
    const doc = await this.sheetDoc(this.path);
    const cur = this.merges.find((m) => inside(m, a));
    if (cur && !this.rng) {
      this.history.push();
      setMerge(doc, XLSX.utils.encode_range(cur), false);
      this.zip.file(this.path, serialize(doc));
      await this.reload();
      return App.toast('Hücreler ayrıldı');
    }
    if (!this.rng) return App.toast('Birleştirmek için basılı tutup kaydırarak aralık seç');
    const g = this.rng;
    if (this.merges.some((m) => m.s.r <= g.e.r && m.e.r >= g.s.r && m.s.c <= g.e.c && m.e.c >= g.s.c)) return App.toast('Seçim başka bir birleşik hücreyle çakışıyor');
    const others = this.selAddrs().slice(1).filter((x) => this.ws[x] && this.ws[x].v !== undefined && this.ws[x].v !== '');
    if (others.length && !(await App.confirm('Birleşince yalnız sol üst hücredeki değer kalır. Devam edilsin mi?'))) return;
    this.history.push();
    for (const x of others) this.setValue(x, '');
    setMerge(doc, XLSX.utils.encode_range(g), true);
    this.zip.file(this.path, serialize(doc));
    if (this.section('cellXfs')) await this.restyle({ center: true }, [XLSX.utils.encode_cell(g.s)], false);
    await this.reload();
    App.toast('Hücreler birleştirildi');
  }

  async freezeUi() {
    const opts = [];
    if (this.sel) {
      const { r, c } = XLSX.utils.decode_cell(this.selAddr());
      if (r || c) opts.push({ icon: 'table', text: `Seçili hücrenin ${[r && `üstündeki ${r} satır`, c && `solundaki ${c} sütun`].filter(Boolean).join(' ve ')}`, value: { x: c, y: r } });
    }
    opts.push({ icon: 'layout-rows', text: 'Yalnız ilk satır', value: { x: 0, y: 1 } }, { icon: 'layout-columns', text: 'Yalnız ilk sütun', value: { x: 1, y: 0 } });
    if (this.freeze) opts.push({ icon: 'x', text: 'Sabitlemeyi kaldır', value: { x: 0, y: 0 } });
    const v = await App.choose('Kaydırınca sabit kalsın', opts);
    if (!v) return;
    this.history.push();
    const doc = await this.sheetDoc(this.path);
    setFreeze(doc, v.x, v.y);
    this.zip.file(this.path, serialize(doc));
    this.changed = true;
    this.dirty = true;
    this.freeze = v.x || v.y ? v : null;
    this.applyFreeze();
  }

  /* Sütunun değerleri işaretli liste olarak; seçilenler görünür, diğer satırlar gizlenir. */
  async filterUi(c) {
    this.commit(0);
    const used = XLSX.utils.decode_range(this.ws['!ref'] || 'A1');
    let ref = this.filter ? { s: { ...this.filter.ref.s }, e: { ...this.filter.ref.e } } : null;
    if (!ref) {
      const hr = this.sel ? XLSX.utils.decode_cell(this.selAddr()).r : used.s.r;   // başlık satırı
      ref = { s: { r: hr, c: used.s.c }, e: { r: used.e.r, c: used.e.c } };
    }
    ref.e.r = Math.max(ref.e.r, used.e.r);
    ref.s.c = Math.min(ref.s.c, c);
    ref.e.c = Math.max(ref.e.c, c);
    if (ref.e.r <= ref.s.r) return App.toast('Filtrelenecek satır yok');
    const colId = c - ref.s.c;
    const vals = new Set();
    for (let r = ref.s.r + 1; r <= ref.e.r; r++) vals.add(cellText(this.ws[XLSX.utils.encode_cell({ r, c })]));
    if (vals.size > 500) return App.toast('Bu sütunda çok fazla farklı değer var (500\'den fazla)');
    const list = [...vals].sort((a, b) => a.localeCompare(b, 'tr', { numeric: true }));
    const doc = await this.sheetDoc(this.path);
    const cur = filterValues(doc, colId);
    const boxes = list.map((v) => {
      const cb = el('input', { type: 'checkbox' });
      cb.checked = !cur || cur.has(v);
      return [v, cb];
    });
    const all = el('input', { type: 'checkbox' });
    all.checked = boxes.every(([, cb]) => cb.checked);
    all.onchange = () => boxes.forEach(([, cb]) => { cb.checked = all.checked; });
    const body = el('div', {},
      el('label', { text: `${XLSX.utils.encode_col(c)} sütunu — başlık: ${cellText(this.ws[XLSX.utils.encode_cell({ r: ref.s.r, c })]) || (ref.s.r + 1) + '. satır'}` }),
      el('div', { class: 'flist' },
        el('label', { class: 'fall' }, all, el('span', { text: 'Tümünü seç' })),
        ...boxes.map(([v, cb]) => el('label', {}, cb, el('span', { text: v === '' ? '(Boş)' : v })))));
    const btns = [{ text: 'Vazgeç', value: null }];
    if (cur) btns.push({ text: 'Kaldır', value: 'clear' });
    btns.push({ text: 'Uygula', value: 'ok', primary: true });
    const r = await App.modal(body, btns);
    if (!r) return;
    let keep = r === 'clear' ? null : new Set(boxes.filter(([, cb]) => cb.checked).map(([v]) => v));
    if (keep && !keep.size) return App.toast('En az bir değer seç');
    if (keep && keep.size === list.length) keep = null;
    this.history.push();
    writeFilter(doc, ref, colId, keep);
    await this.afterFilter(doc);
    App.toast(keep ? `${this.hiddenRows.size} satır gizlendi` : 'Bu sütunun filtresi kaldırıldı');
  }

  async clearFilter() {
    const doc = await this.sheetDoc(this.path);
    if (!kids(doc.documentElement, 'autoFilter')[0]) return App.toast('Bu sayfada filtre yok');
    this.history.push();
    kids(doc.documentElement, 'autoFilter')[0].remove();
    await this.afterFilter(doc);
    App.toast('Filtre kaldırıldı');
  }

  /* Filtreye göre satırları gizler/gösterir, çalışma kitabındaki filtre adını günceller, ekranı tazeler. */
  async afterFilter(doc) {
    const af = kids(doc.documentElement, 'autoFilter')[0];
    const ref = af ? XLSX.utils.decode_range(af.getAttribute('ref')) : this.filter?.ref;
    if (ref) {
      const conds = af ? kids(af, 'filterColumn').map((f) => [ref.s.c + +f.getAttribute('colId'), filterValues(doc, +f.getAttribute('colId'))]).filter(([, v]) => v) : [];
      for (let r = ref.s.r + 1; r <= ref.e.r; r++) {
        const hide = conds.some(([c, set]) => !set.has(cellText(this.ws[XLSX.utils.encode_cell({ r, c })])));
        const row = hide ? ensureRow(doc, r) : kids(doc.getElementsByTagNameNS(S, 'sheetData')[0], 'row').find((x) => +x.getAttribute('r') === r + 1);
        if (hide) row.setAttribute('hidden', '1'); else row?.removeAttribute('hidden');
      }
    }
    if (af && !kids(af, 'filterColumn').length) af.remove();   // filtre kalmadıysa düğmeleri de kaldır
    this.zip.file(this.path, serialize(doc));
    await this.setFilterName(kids(doc.documentElement, 'autoFilter')[0]?.getAttribute('ref'));
    this.changed = true;
    this.dirty = true;
    this.readSheetView(doc);
    for (const [r, tr] of this.trs) tr.hidden = this.hiddenRows.has(r);
    this.markFilterHeads();
    this.refresh();
    this.applyFreeze();
  }

  /* Excel'in filtre için beklediği gizli ad: _xlnm._FilterDatabase */
  async setFilterName(ref) {
    const wb = xmlDoc(await this.zip.file('xl/workbook.xml').async('string'));
    const root = wb.documentElement;
    const mk = (n) => wb.createElementNS(S, qname(root, n));
    let names = kids(root, 'definedNames')[0];
    const old = names && kids(names, 'definedName').find((d) => d.getAttribute('name') === '_xlnm._FilterDatabase' && d.getAttribute('localSheetId') === String(this.si));
    if (old) old.remove();
    if (ref) {
      if (!names) {
        names = mk('definedNames');
        const LATER = ['calcPr', 'oleSize', 'customWorkbookViews', 'pivotCaches', 'smartTagPr', 'smartTagTypes', 'webPublishing', 'fileRecoveryPr', 'webPublishObjects', 'extLst'];
        root.insertBefore(names, [...root.children].find((x) => LATER.includes(x.localName)) || null);
      }
      const d = mk('definedName');
      d.setAttribute('name', '_xlnm._FilterDatabase');
      d.setAttribute('localSheetId', this.si);
      d.setAttribute('hidden', '1');
      d.textContent = `'${this.wb.SheetNames[this.si].replace(/'/g, "''")}'!` + ref.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2');
      names.append(d);
    } else if (names && !kids(names, 'definedName').length) names.remove();
    this.zip.file('xl/workbook.xml', serialize(wb));
  }

  /* ---------- kaydetme ---------- */

  /* Bekleyen hücre değişikliklerini sayfa XML'lerine yaz. */
  async flush() {
    this.commit(0);
    for (const [path, cells] of Object.entries(this.edits)) {
      const doc = await this.sheetDoc(path);
      const ws = this.wb.Sheets[this.wb.SheetNames[this.paths.indexOf(path)]];
      for (const [addr, { val }] of Object.entries(cells)) setCell(doc, addr, val, ws);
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

  /* Yapısal değişiklikten sonra çalışma kitabını yeniden okuyup ekranı tazeler. */
  async reload() {
    this.changed = true;
    this.dirty = true;
    const top = this.wrap.scrollTop;
    const left = this.wrap.scrollLeft;
    this.wb = XLSX.read(await this.zip.generateAsync({ type: 'uint8array' }), { type: 'array', cellFormula: true, cellNF: true, sheetStubs: true });
    // Henüz XML'e yazılmamış hücre değişiklikleri (geri alma sonrası) ekrana da uygulansın.
    for (const [path, cells] of Object.entries(this.edits)) {
      const ws = this.wb.Sheets[this.wb.SheetNames[this.paths.indexOf(path)]];
      for (const [addr, { val, old }] of Object.entries(cells)) putCell(ws, addr, val, old);
    }
    recalc(this.wb);
    await this.showSheet(this.si);
    this.wrap.scrollTop = top;
    this.wrap.scrollLeft = left;
  }

  /* ---------- satır / sütun ---------- */

  /* Seçili satır(lar)ın/sütun(lar)ın önüne boş satır/sütun ekler (dir=1) ya da onları siler (dir=-1).
     Formüller, birleştirmeler, sütun genişlikleri, grafik aralıkları ve adlar da kaydırılır. */
  async shiftOp(axis, dir) {
    const addr = this.selAddr();
    if (!addr) return App.toast('Önce bir hücre seç');
    const { r, c } = this.rng ? this.rng.s : XLSX.utils.decode_cell(addr);
    const at = axis === 'r' ? r + 1 : c + 1;
    const n = this.rng ? Math.min(50, axis === 'r' ? this.rng.e.r - this.rng.s.r + 1 : this.rng.e.c - this.rng.s.c + 1) : 1;
    const last = axis === 'r' ? `${at + n - 1}` : XLSX.utils.encode_col(c + n - 1);
    const label = axis === 'r' ? (n > 1 ? `${at}–${last}. satırlar` : `${at}. satır`) : (n > 1 ? `${XLSX.utils.encode_col(c)}–${last} sütunları` : `${XLSX.utils.encode_col(c)} sütunu`);
    if (dir < 0 && !(await App.confirm(`${label} silinsin mi?`))) return;
    this.history.push();
    await App.busy(async () => {
      await this.flush();
      for (let k = 0; k < n; k++) await this.shiftOnce(axis, at, dir);
      await this.reload();
    });
    App.toast(dir > 0 ? `${label} önüne ${n} boş ${axis === 'r' ? 'satır' : 'sütun'} eklendi` : `${label} silindi`);
  }

  /* Tek satır/sütun kaydırması: sayfalar, formüller, adlar ve grafik aralıkları */
  async shiftOnce(axis, at, dir) {
    const name = this.wb.SheetNames[this.si];
    const sh = (f, own) => shiftFormula(f, name, own, axis, at, dir);
    for (const [k, path] of this.paths.entries()) {
      const doc = await this.sheetDoc(path);
      if (k === this.si) shiftSheet(doc, axis, at, dir);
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
  }

  /* ---------- sıralama ---------- */

  async sortUi() {
    const addr = this.selAddr();
    if (!addr) return App.toast('Önce sıralanacak sütundan bir hücre seç');
    const { c } = XLSX.utils.decode_cell(addr);
    const used = XLSX.utils.decode_range(this.ws['!ref'] || 'A1');
    const first = this.ws[XLSX.utils.encode_cell({ r: used.s.r, c })];
    const head = el('input', { type: 'checkbox' });
    head.checked = !!first && first.t === 's';
    const body = el('div', {}, el('label', { text: `${XLSX.utils.encode_col(c)} sütununa göre satırları sırala` }),
      el('label', { class: 'row', style: 'margin-top:10px' }, head, el('span', { text: 'İlk satır başlık (sıralamaya katılmasın)' })));
    const dir = await App.modal(body, [{ text: 'Vazgeç', value: null }, { text: 'Z → A', value: -1 }, { text: 'A → Z', value: 1, primary: true }]);
    if (!dir) return;
    // Excel'deki gibi: başlangıçtan ilk tamamen boş satıra kadar olan blok sıralanır.
    const r0 = used.s.r + 1 + (head.checked ? 1 : 0);
    let r1 = r0;
    const filled = (r) => { for (let x = used.s.c; x <= used.e.c; x++) { const v = this.ws[XLSX.utils.encode_cell({ r: r - 1, c: x })]; if (v && v.v !== undefined && v.v !== '') return true; } return false; };
    while (r1 <= used.e.r && filled(r1 + 1)) r1++;
    const merges = (this.ws['!merges'] || []).some((m) => m.e.r + 1 >= r0 && m.s.r + 1 <= r1);
    if (merges) return App.toast('Sıralanacak bölümde birleştirilmiş hücre var; önce birleştirmeyi kaldır');
    this.history.push();
    await App.busy(async () => {
      await this.flush();
      const doc = await this.sheetDoc(this.path);
      sortRows(doc, this.ws, c, r0, r1, dir);
      this.zip.file(this.path, serialize(doc));
      await this.reload();
    });
    App.toast(`${r0}–${r1}. satırlar sıralandı`);
  }

  /* ---------- PDF ---------- */

  print() {
    this.commit(0);
    const used = XLSX.utils.decode_range(this.ws['!ref'] || 'A1');
    const t = el('table', { class: 'xl-print' });
    for (let r = used.s.r; r <= used.e.r; r++) {
      const tr = el('tr');
      for (let c = used.s.c; c <= used.e.c; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const cell = this.ws[addr];
        const td = el('td', { text: cellText(cell), class: cell && cell.t === 'n' ? 'num' : '' });
        td.style.cssText = this.css[this.sMap.get(addr)] || '';
        tr.append(td);
      }
      t.append(tr);
    }
    App.printHtml(t, used.e.c - used.s.c > 6);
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

/* Ayrıştırılmış değeri SheetJS hücresi olarak sayfaya koyar (ekranda gösterim için). */
function putCell(ws, addr, val, old) {
  if (val.kind === 'empty') delete ws[addr];
  else ws[addr] = val.kind === 'formula' ? { t: 'n', f: val.f, z: old?.z }
    : val.kind === 'num' ? { t: 'n', v: val.n, z: old?.z, w: old?.z ? XLSX.SSF.format(old.z, val.n) : String(val.n) }
    : { t: 's', v: val.s, w: val.s };
}

/* Ekranda gösterilecek metin (sayılarda Türkçe ayraç: ondalık virgül, binlik nokta). */
function cellText(cell) {
  if (!cell) return '';
  const s = cell.w ?? (cell.v !== undefined ? String(cell.v) : cell.f ? '=' + cell.f : '');
  return cell.t === 'n' && !isDate(cell) ? s.replace(/[.,]/g, (ch) => (ch === '.' ? ',' : '.')) : s;
}

/* Düzenleme çubuğunda gösterilecek değer. */
function editText(cell) {
  if (!cell) return '';
  if (cell.f) return '=' + cell.f;
  if (cell.t === 'n' && !isDate(cell)) return String(cell.v).replace('.', ',');
  return cell.w ?? String(cell.v ?? '');
}

/* <color rgb="FFRRGGBB"/> → #rrggbb (tema renkleri yok sayılır) */
function argb(c) {
  const v = c && c.getAttribute('rgb');
  return v && v.length === 8 ? '#' + v.slice(2) : null;
}

function flagOn(n, name) {
  const c = kids(n, name)[0];
  return !!c && !['0', 'false'].includes(c.getAttribute('val'));
}

/* Öğeyi listeye ekler, count özniteliğini günceller, yeni indeksi döndürür. */
function appendCounted(parent, node) {
  parent.append(node);
  const n = kids(parent, node.localName).length;
  parent.setAttribute('count', n);
  return n - 1;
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
  // Filtreyle gizlenen satırlar sayılmaz (aralıklar .vis ile görünen değerleri taşır)
  SUBTOTAL: (k, ...a) => { const f = { 1: 'AVERAGE', 2: 'COUNT', 3: 'COUNTA', 4: 'MAX', 5: 'MIN', 9: 'SUM' }[k % 100]; return f ? FN[f](...a.map((x) => x.vis || x)) : NaN; },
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
    const vis = [];
    const hid = wb.Sheets[sh]?.['!hidden'];
    for (let y = r.s.r; y <= r.e.r; y++) for (let x = r.s.c; x <= r.e.c; x++) {
      const c = wb.Sheets[sh]?.[XLSX.utils.encode_cell({ r: y, c: x })];
      if (!c) continue;
      const v = c.f ? val(sh, XLSX.utils.encode_cell({ r: y, c: x })) : c.v;
      out.push(v);
      if (!hid || !hid.has(y)) vis.push(v);
    }
    out.vis = vis;
    return out;
  };
  for (const sh of wb.SheetNames) {
    for (const addr of Object.keys(wb.Sheets[sh])) {
      if (addr[0] !== '!' && wb.Sheets[sh][addr]?.f) { try { val(sh, addr); } catch { /* Excel'deki değer kalsın */ } }
    }
  }
}

/* ---------- satır/sütun kaydırma ve sıralama ---------- */

const colNum = (L) => XLSX.utils.decode_col(L) + 1;
const colStr = (n) => XLSX.utils.encode_col(n - 1);

/* 1 tabanlı indeks n, "at" konumuna ekleme/silme sonrası ne olur? null = silindi. */
function shiftIdx(n, at, dir) {
  if (dir > 0) return n >= at ? n + 1 : n;
  if (n === at) return null;
  return n > at ? n - 1 : n;
}

/* [s, e] aralığını kaydırır; tamamen silindiyse null. */
function shiftSpan(s, e, at, dir) {
  if (dir < 0 && s === at && e === at) return null;
  return [dir > 0 ? (s >= at ? s + 1 : s) : (s > at ? s - 1 : s), dir > 0 ? (e >= at ? e + 1 : e) : (e >= at ? e - 1 : e)];
}

/* "A1", "A1:C5", "A:C", "3:5" alanını eksen boyunca kaydırır; silindiyse null. */
function shiftArea(a, axis, at, dir) {
  const m = a.match(/^(\$?)([A-Z]{0,3})(\$?)(\d*)(?::(\$?)([A-Z]{0,3})(\$?)(\d*))?$/);
  if (!m) return a;
  const get = (L, D) => (axis === 'r' ? (D ? +D : null) : (L ? colNum(L) : null));
  const s = get(m[2], m[4]);
  if (s === null) return a;
  const single = m[5] === undefined;
  const span = single ? (shiftIdx(s, at, dir) === null ? null : [shiftIdx(s, at, dir)]) : shiftSpan(s, get(m[6], m[8]), at, dir);
  if (!span) return null;
  const part = (D1, L, D2, N, v) => (axis === 'r' ? D1 + L + D2 + v : D1 + colStr(v) + D2 + N);
  return part(m[1], m[2], m[3], m[4], span[0]) + (single ? '' : ':' + part(m[5], m[6], m[7], m[8], span[1]));
}

const SHEET_PRE = "((?:'(?:[^']|'')+'|[A-Za-z0-9_.\\u00C0-\\u024F]+)!)?";
const REF_RE = new RegExp(`(?<![A-Za-z0-9_.$!])${SHEET_PRE}(\\$?[A-Z]{1,3}\\$?\\d+(?::\\$?[A-Z]{1,3}\\$?\\d+)?|\\$?[A-Z]{1,3}:\\$?[A-Z]{1,3})(?![A-Za-z0-9_(!])`, 'g');
const unquote = (pre) => pre.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'");

/* Formüldeki başvurulara fn uygular (tırnak içi metinlere dokunmaz). */
function mapRefs(f, fn) {
  return f.split(/("(?:[^"]|"")*")/).map((part, i) => (i % 2 ? part : part.replace(REF_RE, (m, pre, ref) => fn(m, pre, ref)))).join('');
}

/* Değişen sayfaya ait başvuruları kaydırır. */
function shiftFormula(f, sheetName, own, axis, at, dir) {
  return mapRefs(f, (m, pre, ref) => {
    if (pre ? unquote(pre) !== sheetName : !own) return m;
    const out = shiftArea(ref, axis, at, dir);
    return out === null ? '#REF!' : (pre || '') + out;
  });
}

/* Sayfa XML'inde satır/hücre adreslerini, sütun genişliklerini ve alan öznitelikli öğeleri kaydırır. */
function shiftSheet(doc, axis, at, dir) {
  const sheetData = doc.getElementsByTagNameNS(S, 'sheetData')[0];
  for (const row of kids(sheetData, 'row')) {
    const rn = +row.getAttribute('r');
    if (axis === 'r') {
      const n = shiftIdx(rn, at, dir);
      if (n === null) { row.remove(); continue; }
      row.setAttribute('r', n);
      for (const c of kids(row, 'c')) c.setAttribute('r', c.getAttribute('r').replace(/\d+$/, n));
    } else {
      for (const c of kids(row, 'c')) {
        const n = shiftIdx(colNum(c.getAttribute('r').replace(/\d+$/, '')), at, dir);
        if (n === null) c.remove(); else c.setAttribute('r', colStr(n) + rn);
      }
      row.removeAttribute('spans');
    }
  }
  if (axis === 'c') {
    for (const col of doc.getElementsByTagNameNS(S, 'col')) {
      const span = shiftSpan(+col.getAttribute('min'), +col.getAttribute('max'), at, dir);
      if (!span) { col.remove(); continue; }
      col.setAttribute('min', span[0]);
      col.setAttribute('max', span[1]);
    }
  }
  const removable = ['mergeCell', 'hyperlink', 'conditionalFormatting', 'dataValidation', 'autoFilter', 'protectedRange'];
  for (const e of [...doc.getElementsByTagNameNS(S, '*')]) {
    for (const at2 of ['ref', 'sqref']) {
      const v = e.getAttribute(at2);
      if (!v) continue;
      const parts = v.split(' ').map((x) => shiftArea(x, axis, at, dir)).filter(Boolean);
      if (parts.length) e.setAttribute(at2, parts.join(' '));
      else if (removable.includes(e.localName)) e.remove();
      else e.setAttribute(at2, 'A1');
    }
    if (e.localName === 'selection' && e.getAttribute('activeCell')) e.setAttribute('activeCell', 'A1');
  }
  for (const mc of doc.getElementsByTagNameNS(S, 'mergeCells')) mc.setAttribute('count', kids(mc, 'mergeCell').length);
}

/* r0..r1 (1 tabanlı) satırlarını c sütunundaki değere göre sıralar. Taşınan satırlardaki göreli
   satır başvuruları Excel'deki gibi satırla birlikte kayar; boş değerler sona gider. */
function sortRows(doc, ws, c, r0, r1, dir) {
  const sheetData = doc.getElementsByTagNameNS(S, 'sheetData')[0];
  expandShared(sheetData, ws);
  const rows = kids(sheetData, 'row').filter((x) => +x.getAttribute('r') >= r0 && +x.getAttribute('r') <= r1);
  const key = (row) => { const cell = ws[XLSX.utils.encode_cell({ r: +row.getAttribute('r') - 1, c })]; return cell ? cell.v : undefined; };
  const items = rows.map((row) => ({ row, k: key(row) }));
  items.sort((a, b) => {
    const ea = a.k === undefined || a.k === '';
    const eb = b.k === undefined || b.k === '';
    if (ea || eb) return ea - eb;
    if (typeof a.k === 'number' && typeof b.k === 'number') return (a.k - b.k) * dir;
    return String(a.k).localeCompare(String(b.k), 'tr', { numeric: true }) * dir;
  });
  items.forEach(({ row }, i) => {
    const n = r0 + i;
    const delta = n - +row.getAttribute('r');
    row.setAttribute('r', n);
    for (const cell of kids(row, 'c')) {
      cell.setAttribute('r', cell.getAttribute('r').replace(/\d+$/, n));
      for (const f of kids(cell, 'f')) if (delta) f.textContent = moveRelRows(f.textContent, delta);
    }
  });
  kids(sheetData, 'row').sort((a, b) => a.getAttribute('r') - b.getAttribute('r')).forEach((row) => sheetData.append(row));
}

/* Göreli ($'sız) satır numaralarını delta kadar kaydırır. */
function moveRelRows(f, delta) {
  return mapRefs(f, (m, pre, ref) => (pre || '') + ref.replace(/(\$?[A-Z]{1,3})(\$?)(\d+)/g, (x, L, D, N) => L + D + (D ? N : +N + delta)));
}

/* Paylaşılan formülleri hücre başına açık formüle çevirir (SheetJS'in açtığı hâlleriyle). */
function expandShared(sheetData, ws) {
  for (const f of [...sheetData.getElementsByTagNameNS(S, 'f')]) {
    if (f.getAttribute('t') !== 'shared') continue;
    const a = f.parentNode.getAttribute('r');
    f.textContent = (ws[a] && ws[a].f) || f.textContent;
    ['t', 'si', 'ref'].forEach((k) => f.removeAttribute(k));
  }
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

/* Hücrenin <c> öğesini bulur; yoksa satırıyla birlikte doğru sıraya ekler. */
function ensureCell(doc, addr) {
  const sheetData = doc.getElementsByTagNameNS(S, 'sheetData')[0];
  const mk = (n) => doc.createElementNS(S, qname(sheetData, n));
  const { r, c } = XLSX.utils.decode_cell(addr);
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
  return cell;
}

function setCell(doc, addr, val, ws) {
  const cell = ensureCell(doc, addr);
  const mk = (n) => doc.createElementNS(S, qname(cell, n));
  // Paylaşılan formülün ana hücresi değişiyorsa, gruptaki hücrelere açık formül yaz.
  const f0 = kids(cell, 'f')[0];
  if (f0 && f0.getAttribute('t') === 'shared' && f0.getAttribute('ref')) expandShared(doc.getElementsByTagNameNS(S, 'sheetData')[0], ws);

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

/* ---------- sayfa XML'inde öğe sırası, dondurma, birleştirme, filtre ---------- */

const WS_ORDER = ['sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData', 'sheetCalcPr', 'sheetProtection', 'protectedRanges',
  'scenarios', 'autoFilter', 'sortState', 'dataConsolidate', 'customSheetViews', 'mergeCells', 'phoneticPr', 'conditionalFormatting',
  'dataValidations', 'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties',
  'cellWatches', 'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls',
  'webPublishItems', 'tableParts', 'extLst'];

/* Çalışma sayfasına öğeyi şemadaki yerine ekler (Excel sıraya bakar). */
function insertOrdered(ws, node) {
  const i = WS_ORDER.indexOf(node.localName);
  ws.insertBefore(node, [...ws.children].find((c) => WS_ORDER.indexOf(c.localName) > i) || null);
  return node;
}

function sheetChild(doc, name) {
  const ws = doc.documentElement;
  return kids(ws, name)[0] || insertOrdered(ws, doc.createElementNS(S, qname(ws, name)));
}

function setFreeze(doc, x, y) {
  const views = sheetChild(doc, 'sheetViews');
  let view = kids(views, 'sheetView')[0];
  if (!view) {
    view = doc.createElementNS(S, qname(views, 'sheetView'));
    view.setAttribute('workbookViewId', '0');
    views.append(view);
  }
  for (const n of [...kids(view, 'pane'), ...kids(view, 'selection')]) n.remove();
  if (!x && !y) return;
  const pane = doc.createElementNS(S, qname(view, 'pane'));
  if (x) pane.setAttribute('xSplit', x);
  if (y) pane.setAttribute('ySplit', y);
  pane.setAttribute('topLeftCell', XLSX.utils.encode_cell({ r: y, c: x }));
  pane.setAttribute('activePane', x && y ? 'bottomRight' : y ? 'bottomLeft' : 'topRight');
  pane.setAttribute('state', 'frozen');
  view.insertBefore(pane, view.firstChild);
}

function setMerge(doc, ref, on) {
  const mc = sheetChild(doc, 'mergeCells');
  kids(mc, 'mergeCell').filter((m) => m.getAttribute('ref') === ref).forEach((m) => m.remove());
  if (on) {
    const m = doc.createElementNS(S, qname(mc, 'mergeCell'));
    m.setAttribute('ref', ref);
    mc.append(m);
  }
  const n = kids(mc, 'mergeCell').length;
  if (n) mc.setAttribute('count', n); else mc.remove();
}

/* Sütun filtresinde görünür bırakılan değerler (filtre yoksa null) */
function filterValues(doc, colId) {
  const af = kids(doc.documentElement, 'autoFilter')[0];
  const fc = af && kids(af, 'filterColumn').find((f) => +f.getAttribute('colId') === colId);
  const fs = fc && kids(fc, 'filters')[0];
  if (!fs) return null;
  const set = new Set(kids(fs, 'filter').map((f) => f.getAttribute('val')));
  if (['1', 'true'].includes(fs.getAttribute('blank'))) set.add('');
  return set;
}

function writeFilter(doc, ref, colId, keep) {
  const ws = doc.documentElement;
  const mk = (n) => doc.createElementNS(S, qname(ws, n));
  const af = sheetChild(doc, 'autoFilter');
  af.setAttribute('ref', XLSX.utils.encode_range(ref));
  kids(af, 'filterColumn').filter((f) => +f.getAttribute('colId') === colId).forEach((f) => f.remove());
  if (!keep) return;
  const fc = mk('filterColumn');
  fc.setAttribute('colId', colId);
  const fs = mk('filters');
  if (keep.has('')) fs.setAttribute('blank', '1');
  for (const v of keep) {
    if (v === '') continue;
    const f = mk('filter');
    f.setAttribute('val', v);
    fs.append(f);
  }
  fc.append(fs);
  af.insertBefore(fc, kids(af, 'filterColumn').find((x) => +x.getAttribute('colId') > colId) || kids(af, 'sortState')[0] || null);
}

function ensureRow(doc, r) {
  const sheetData = doc.getElementsByTagNameNS(S, 'sheetData')[0];
  let row = kids(sheetData, 'row').find((x) => +x.getAttribute('r') === r + 1);
  if (!row) {
    row = doc.createElementNS(S, qname(sheetData, 'row'));
    row.setAttribute('r', r + 1);
    sheetData.insertBefore(row, kids(sheetData, 'row').find((x) => +x.getAttribute('r') > r + 1) || null);
  }
  return row;
}
