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

    App.tool('↶ Geri al', () => document.execCommand('undo'));
    App.tool('↷ Yinele', () => document.execCommand('redo'));
    App.tool('🔍 Bul / Değiştir', () => this.findReplace());

    this.box = el('div', { class: 'docx', contenteditable: 'true', spellcheck: 'false' });
    this.renderBlocks(this.body, this.box);
    this.box.addEventListener('input', () => { this.dirty = true; });
    $('#view').append(this.box);

    this.zoom = 1;
    App.pinch(this.box, (f) => { this.box.style.zoom = this.zoom * f; }, (f) => {
      this.zoom = Math.min(3, Math.max(0.5, this.zoom * f));
      this.box.style.zoom = this.zoom;
    });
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
      const label = r.getElementsByTagNameNS(W, 'drawing').length || r.getElementsByTagNameNS(W, 'pict').length ? '🖼' : '◆';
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
      const row = el('tr');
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

  buildTable(t) {
    const tbl = this.refs[t.dataset.t];
    t.querySelectorAll(':scope > tr > td[data-c], :scope > tbody > tr > td[data-c]').forEach((td) => {
      const tc = this.refs[td.dataset.c];
      const tcPr = child(tc, 'tcPr');
      while (tc.firstChild) tc.firstChild.remove();
      if (tcPr) tc.append(tcPr);
      const blocks = this.buildBlocks(td);
      // Word, her hücrede en az bir paragraf ister ve hücre paragrafla bitmelidir.
      if (!blocks.length || blocks[blocks.length - 1].localName !== 'p') blocks.push(this.xml.createElementNS(W, 'w:p'));
      blocks.forEach((b) => tc.append(b));
    });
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
    const addText = (text, runSrc) => {
      if (!text) return;
      const r = this.xml.createElementNS(W, 'w:r');
      const rPr = runSrc && child(runSrc, 'rPr');
      if (rPr) r.append(rPr.cloneNode(true));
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
        if (n.nodeType === 3) addText(n.textContent.replace(/ /g, ' '), runSrc || lastRun);
        else if (n.nodeType !== 1) continue;
        else if (n.dataset.raw !== undefined) p.append(this.refs[n.dataset.raw].cloneNode(true));
        else if (n.tagName === 'BR') { if (n.nextSibling || n.parentNode !== e) addText('\n', runSrc || lastRun); }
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

/* XML yardımcıları */
function child(n, name) {
  if (!n) return null;
  for (const c of n.children) if (c.namespaceURI === W && c.localName === name) return c;
  return null;
}
function children(n, name) { return [...n.children].filter((c) => c.namespaceURI === W && c.localName === name); }
function attr(n, name) { return n.getAttributeNS(W, name) || n.getAttribute('w:' + name) || ''; }
function on(rPr, name) { const c = child(rPr, name); return c && !['0', 'false', 'off'].includes(attr(c, 'val')); }
