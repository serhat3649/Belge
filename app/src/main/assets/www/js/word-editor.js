/* Word (.docx): metin düzeltme. Biçim, tablo, resim ve üst/alt bilgiler korunur;
   yalnız gövde paragraflarının metni yeniden yazılır. */
'use strict';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XMLNS = 'http://www.w3.org/XML/1998/namespace';

App.editors.docx = {
  async open(bytes) {
    const ed = new WordEditor();
    await ed.load(bytes);
    return ed;
  },
};

class WordEditor {
  constructor() {
    this.mime = MIME.docx;
    this.dirty = false;
    this.refs = [];   // HTML öğesinden XML düğümüne: data-ref = indeks
  }

  ref(node) { return this.refs.push(node) - 1; }

  async load(bytes) {
    this.zip = await JSZip.loadAsync(bytes);
    const xml = await this.zip.file('word/document.xml').async('string');
    this.xml = new DOMParser().parseFromString(xml, 'application/xml');
    this.body = this.xml.getElementsByTagNameNS(W, 'body')[0];

    // Düğmeye basınca yazı alanındaki seçim kaybolmasın.
    const keep = (b) => { b.addEventListener('mousedown', (e) => e.preventDefault()); return b; };
    const fmt = (icon, label, cmd) => keep(App.tool(icon, label, () => { this.snap(); document.execCommand(cmd); this.dirty = true; }));
    fmt('bold', 'Kalın', 'bold');
    fmt('italic', 'İtalik', 'italic');
    fmt('underline', 'Altçizgi', 'underline');
    keep(App.tool('eraser', 'Sil', () => this.erase()));
    App.menuItem('Tabloya satır ekle', () => this.tableRow(1), 'row-insert-bottom');
    App.menuItem('Tablodan satır sil', () => this.tableRow(-1), 'row-remove');
    App.menuItem('Bul / Değiştir', () => this.findReplace(), 'replace');
    App.menuItem('PDF olarak kaydet', () => this.print(), 'file-type-pdf');

    this.box = el('div', { class: 'docx', contenteditable: 'true', spellcheck: 'false' });
    this.renderBlocks(this.body, this.box);
    this.box.addEventListener('input', () => { this.dirty = true; });
    // Geri/ileri: belgenin görünümünün kopyası; yazarken 1,5 sn'lik parçalar hâlinde
    this.history = new History(() => this.box.innerHTML, (html) => { this.box.innerHTML = html; });
    let last = 0;
    this.snap = () => { this.history.push(); last = Date.now(); };
    this.box.addEventListener('beforeinput', () => {
      if (Date.now() - last > 1500) this.history.push();
      last = Date.now();
    });
    $('#view').append(this.box);

    this.zoom = 1;
    App.pinchZoom($('#view'), this.box, { get: () => this.zoom, set: (z) => { this.zoom = z; }, min: 0.5, max: 3 });
  }

  /* Seçili yazıyı, seçim yoksa imlecin bulunduğu paragrafı siler (Geri al ile döner). */
  erase() {
    const sel = getSelection();
    if (!sel.rangeCount || !this.box.contains(sel.anchorNode)) return App.toast('Önce silinecek yazıyı seç ya da paragrafa dokun');
    this.snap();
    if (sel.isCollapsed) {
      const n = sel.anchorNode;
      const para = (n.nodeType === 1 ? n : n.parentElement).closest('.docx p, .docx div.raw');
      if (!para) return;
      const r = document.createRange();
      r.selectNode(para);
      sel.removeAllRanges();
      sel.addRange(r);
    }
    document.execCommand('delete');
    this.dirty = true;
  }

  /* İmlecin bulunduğu tablo satırının altına boş satır ekler (dir=1) ya da satırı siler (dir=-1). */
  tableRow(dir) {
    const sel = getSelection();
    const node = sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
    const tr = node && (node.nodeType === 1 ? node : node.parentElement).closest('.docx tr');
    if (!tr) return App.toast('Önce tablodaki bir hücreye dokun');
    this.snap();
    if (dir < 0) {
      if (tr.parentElement.querySelectorAll(':scope > tr').length < 2) return App.toast('Tablonun son satırı silinemez');
      tr.remove();
    } else {
      const copy = tr.cloneNode(true);
      for (const td of copy.children) {
        const p = td.querySelector('p');
        td.innerHTML = '';
        td.append(p ? Object.assign(p.cloneNode(false), { innerHTML: '<br>' }) : el('p', {}, el('br')));
      }
      tr.after(copy);
    }
    this.dirty = true;
  }

  print() {
    const c = this.box.cloneNode(true);
    c.removeAttribute('contenteditable');
    App.printHtml(c, false);
  }

  async findReplace() {
    const find = el('input', { placeholder: 'Aranan' });
    const rep = el('input', { placeholder: 'Yerine yazılacak (boş = sil)' });
    find.value = this.lastFind || '';
    const r = await App.modal(el('div', { class: 'choices' }, el('label', { text: 'Bul' }), find, el('label', { text: 'Değiştir' }), rep), [
      { text: 'Vazgeç', value: null }, { text: 'Bul', value: 'find' }, { text: 'Tümünü değiştir', value: 'all', primary: true },
    ]);
    const q = find.value;
    if (!r || !q) return;
    this.lastFind = q;
    if (r === 'find') {
      this.box.focus();
      if (!window.find(q, false, false, true)) App.toast('Bulunamadı');
      return;
    }
    this.snap();
    let n = 0;
    const walker = document.createTreeWalker(this.box, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const parts = t.textContent.split(q);
      if (parts.length > 1) { n += parts.length - 1; t.textContent = parts.join(rep.value); }
    }
    if (n) this.dirty = true;
    App.toast(n ? `${n} yer değiştirildi` : 'Bulunamadı');
  }

  /* ---------- XML → HTML ---------- */

  renderBlocks(parent, out) {
    for (const n of parent.children) {
      if (n.namespaceURI !== W) continue;
      if (n.localName === 'p') out.append(this.renderPara(n));
      else if (n.localName === 'tbl') out.append(this.renderTable(n));
      else if (n.localName === 'sectPr' || n.localName === 'tcPr' || n.localName.startsWith('bookmark')) continue;
      else out.append(el('div', { class: 'raw', contenteditable: 'false', 'data-raw': this.ref(n), text: '[özel içerik]' }));
    }
  }

  renderPara(p) {
    const e = el('p', { 'data-p': this.ref(p) });
    const pPr = child(p, 'pPr');
    if (pPr) {
      const jc = child(pPr, 'jc');
      if (jc) e.style.textAlign = { both: 'justify', center: 'center', right: 'right', end: 'right' }[attr(jc, 'val')] || '';
      const st = child(pPr, 'pStyle');
      if (st && /heading|balk|ba.l.k|title|konu/i.test(attr(st, 'val'))) { e.style.fontWeight = '700'; e.style.fontSize = '1.25em'; }
      if (child(pPr, 'numPr')) e.style.paddingLeft = '1.2em';
    }
    this.renderInline(p, e);
    return e;
  }

  renderInline(parent, out) {
    for (const n of parent.children) {
      if (n.namespaceURI !== W) continue;
      const name = n.localName;
      if (name === 'r') out.append(this.renderRun(n));
      else if (['hyperlink', 'ins', 'smartTag', 'customXml'].includes(name)) this.renderInline(n, out);
      else if (name === 'sdt') { const c = child(n, 'sdtContent'); if (c) this.renderInline(c, out); }
      else if (['pPr', 'del', 'proofErr', 'bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd'].includes(name)) continue;
      else out.append(el('span', { class: 'raw', contenteditable: 'false', 'data-raw': this.ref(n), text: '◆' }));
    }
  }

  renderRun(r) {
    let text = '';
    let plain = true;
    for (const c of r.children) {
      const name = c.namespaceURI === W ? c.localName : '';
      if (name === 'rPr' || name === 'lastRenderedPageBreak') continue;
      if (name === 't') text += c.textContent;
      else if (name === 'tab') text += '\t';
      else if (name === 'br' && !attr(c, 'type')) text += '\n';
      else plain = false;
    }
    if (!plain) {
      const label = r.getElementsByTagNameNS(W, 'drawing').length || r.getElementsByTagNameNS(W, 'pict').length ? '[resim]' : '◆';
      return el('span', { class: 'raw', contenteditable: 'false', 'data-raw': this.ref(r), text: label });
    }
    const s = el('span', { 'data-r': this.ref(r) });
    s.textContent = text;
    const rPr = child(r, 'rPr');
    if (rPr) {
      if (on(rPr, 'b')) s.style.fontWeight = '700';
      if (on(rPr, 'i')) s.style.fontStyle = 'italic';
      const deco = [child(rPr, 'u') && attr(child(rPr, 'u'), 'val') !== 'none' && 'underline', on(rPr, 'strike') && 'line-through'].filter(Boolean);
      if (deco.length) s.style.textDecoration = deco.join(' ');
      const sz = child(rPr, 'sz');
      if (sz) s.style.fontSize = (+attr(sz, 'val') / 2) + 'pt';
      const color = child(rPr, 'color');
      if (color && /^[0-9a-f]{6}$/i.test(attr(color, 'val'))) s.style.color = '#' + attr(color, 'val');
      const hl = child(rPr, 'highlight');
      if (hl && attr(hl, 'val') !== 'none') s.style.background = attr(hl, 'val');
    }
    return s;
  }

  renderTable(tbl) {
    const t = el('table', { 'data-t': this.ref(tbl) });
    for (const tr of children(tbl, 'tr')) {
      const row = el('tr', { 'data-tr': this.ref(tr) });
      for (const tc of children(tr, 'tc')) {
        const td = el('td', { 'data-c': this.ref(tc) });
        const span = child(child(tc, 'tcPr') || tc, 'gridSpan');
        if (span) td.colSpan = +attr(span, 'val');
        this.renderBlocks(tc, td);
        row.append(td);
      }
      t.append(row);
    }
    return t;
  }

  /* ---------- HTML → XML ---------- */

  async build() {
    const sectPr = child(this.body, 'sectPr');
    this.lastP = null;
    const blocks = this.buildBlocks(this.box);
    while (this.body.firstChild) this.body.firstChild.remove();
    blocks.forEach((b) => this.body.append(b));
    if (sectPr) this.body.append(sectPr);

    const xml = new XMLSerializer().serializeToString(this.xml);
    this.zip.file('word/document.xml', xml.startsWith('<?xml') ? xml : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + xml);
    return this.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: MIME.docx });
  }

  buildBlocks(container) {
    const out = [];
    const flushLoose = (nodes) => {   // kapsayıcısız kalan metin → yeni paragraf
      if (!nodes.length) return;
      const wrap = document.createElement('p');
      nodes.forEach((n) => wrap.append(n.cloneNode(true)));
      out.push(this.buildPara(wrap));
      nodes.length = 0;
    };
    const loose = [];
    for (const n of [...container.childNodes]) {
      if (n.nodeType === 1 && n.matches('table[data-t]')) { flushLoose(loose); out.push(this.buildTable(n)); }
      else if (n.nodeType === 1 && n.matches('div.raw')) { flushLoose(loose); out.push(this.refs[n.dataset.raw]); }
      else if (n.nodeType === 1 && /^(P|DIV|H[1-6]|LI)$/.test(n.tagName)) { flushLoose(loose); out.push(this.buildPara(n)); }
      else if (n.nodeType === 1 && /^(UL|OL)$/.test(n.tagName)) { flushLoose(loose); n.querySelectorAll('li').forEach((li) => out.push(this.buildPara(li))); }
      else if (n.nodeType === 3 && !n.textContent.trim()) continue;
      else loose.push(n);
    }
    flushLoose(loose);
    return out;
  }

  /* Tablo satırlarını HTML sırasıyla yeniden kurar; eklenen satırlar kaynak satırın kopyasıdır. */
  buildTable(t) {
    const tbl = this.refs[t.dataset.t];
    const used = new Set();
    const take = (node) => { const n = used.has(node) ? node.cloneNode(true) : node; used.add(node); return n; };
    const rows = [];
    for (const tr of t.querySelectorAll(':scope > tr, :scope > tbody > tr')) {
      if (tr.dataset.tr === undefined) continue;
      const xtr = take(this.refs[tr.dataset.tr]);
      const keepTr = children(xtr, 'tblPrEx').concat(children(xtr, 'trPr'));
      while (xtr.firstChild) xtr.firstChild.remove();
      keepTr.forEach((k) => xtr.append(k));
      for (const td of tr.children) {
        if (td.dataset.c === undefined) continue;
        const tc = take(this.refs[td.dataset.c]);
        const tcPr = child(tc, 'tcPr');
        while (tc.firstChild) tc.firstChild.remove();
        if (tcPr) tc.append(tcPr);
        const blocks = this.buildBlocks(td);
        // Word, her hücrede en az bir paragraf ister ve hücre paragrafla bitmelidir.
        if (!blocks.length || blocks[blocks.length - 1].localName !== 'p') blocks.push(this.xml.createElementNS(W, 'w:p'));
        blocks.forEach((b) => tc.append(b));
        xtr.append(tc);
      }
      rows.push(xtr);
    }
    children(tbl, 'tr').forEach((r) => r.remove());
    rows.forEach((r) => tbl.append(r));
    return tbl;
  }

  buildPara(e) {
    // Bölünen paragraflar aynı data-p'yi taşır; ilk görülen asıl düğümü kullanır, sonrakiler kopyadır.
    const src = e.dataset && e.dataset.p !== undefined ? this.refs[e.dataset.p] : this.lastP;
    const p = this.xml.createElementNS(W, 'w:p');
    const pPr = src && child(src, 'pPr');
    if (pPr) p.append(pPr.cloneNode(true));
    if (src) this.lastP = src;

    let lastRun = null;
    const addText = (text, runSrc, holder) => {
      if (!text) return;
      const r = this.xml.createElementNS(W, 'w:r');
      const src = runSrc && child(runSrc, 'rPr');
      const rPr = src ? src.cloneNode(true) : this.xml.createElementNS(W, 'w:rPr');
      applyLook(rPr, holder, e);
      if (rPr.firstChild) r.append(rPr);
      text.split(/(\t|\n)/).forEach((part) => {
        if (part === '\t') r.append(this.xml.createElementNS(W, 'w:tab'));
        else if (part === '\n') r.append(this.xml.createElementNS(W, 'w:br'));
        else if (part) {
          const t = this.xml.createElementNS(W, 'w:t');
          t.setAttributeNS(XMLNS, 'xml:space', 'preserve');
          t.textContent = part;
          r.append(t);
        }
      });
      p.append(r);
    };
    const walk = (node, runSrc) => {
      for (const n of node.childNodes) {
        if (n.nodeType === 3) addText(n.textContent.replace(/\u00a0/g, ' '), runSrc || lastRun, node);
        else if (n.nodeType !== 1) continue;
        else if (n.dataset.raw !== undefined) p.append(this.refs[n.dataset.raw].cloneNode(true));
        else if (n.tagName === 'BR') { if (n.nextSibling || n.parentNode !== e) addText('\n', runSrc || lastRun, node); }
        else {
          const rs = n.dataset.r !== undefined ? this.refs[n.dataset.r] : runSrc;
          if (rs) lastRun = rs;
          walk(n, rs);
        }
      }
    };
    walk(e, null);
    return p;
  }
}

/* Ekranda görünen kalın/italik/altı çizili durumunu run özelliklerine işler. */
function applyLook(rPr, holder, para) {
  const cs = getComputedStyle(holder);
  let under = false;
  for (let n = holder; n && n !== para.parentElement; n = n.parentElement) {
    if (getComputedStyle(n).textDecorationLine.includes('underline')) { under = true; break; }
  }
  setFlag(rPr, 'b', +cs.fontWeight >= 600);
  setFlag(rPr, 'i', cs.fontStyle === 'italic');
  const u = child(rPr, 'u');
  const hasU = !!u && attr(u, 'val') !== 'none';
  if (under !== hasU) setFlag(rPr, 'u', under, 'single');
}

/* rPr içindeki öğelerin şemadaki sırası (Word sıraya dikkat eder). */
const RPR_ORDER = ['rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint',
  'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect',
  'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath'];

function setFlag(rPr, name, value, val) {
  const cur = child(rPr, name);
  const isOn = !!cur && !['0', 'false', 'off', 'none'].includes(attr(cur, 'val'));
  if (isOn === value && !(value && val && cur && attr(cur, 'val') !== val)) return;
  if (cur) cur.remove();
  if (!value) return;
  const n = rPr.ownerDocument.createElementNS(W, 'w:' + name);
  if (val) n.setAttributeNS(W, 'w:val', val);
  const rank = RPR_ORDER.indexOf(name);
  const after = [...rPr.children].find((c) => RPR_ORDER.indexOf(c.localName) > rank);
  rPr.insertBefore(n, after || null);
}

/* XML yardımcıları */
function child(n, name) {
  if (!n) return null;
  for (const c of n.children) if (c.namespaceURI === W && c.localName === name) return c;
  return null;
}
function children(n, name) { return [...n.children].filter((c) => c.namespaceURI === W && c.localName === name); }
function attr(n, name) { return n.getAttributeNS(W, name) || n.getAttribute('w:' + name) || ''; }
function on(rPr, name) { const c = child(rPr, name); return c && !['0', 'false', 'off'].includes(attr(c, 'val')); }
