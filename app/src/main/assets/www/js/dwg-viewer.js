/* DWG / DXF görüntüleyici: gezinme, katmanlar, nesne bilgisi ve koordinat, uzunluk/alan ölçme,
   metraj (katman uzunlukları, blok adetleri → Excel), yazı arama, paftalar, revizyon notu,
   kayıtlı görünümler, iki çizimi karşılaştırma, görünümü ya da ölçekli PDF. */
'use strict';

App.editors.dwg = {
  lib: null,

  /* Kütüphane klasik betik olarak yüklenir ve wasm baytları elle verilir;
     böylece WebView'in dosya türü (MIME) tahminine bağlı kalmaz. */
  async loadLib() {
    if (this.lib) return this.lib;
    const script = (src) => new Promise((res, rej) => document.head.append(el('script', { src, onload: res, onerror: () => rej(new Error(src + ' yüklenemedi')) })));
    await script('lib/dwg/libredwg-web.js');
    await script('lib/dwg/libredwg-wrapper.js');
    const r = await fetch('lib/dwg/libredwg-web.wasm');
    if (!r.ok) throw new Error('DWG motoru yüklenemedi');
    const inst = await window.createModule({ wasmBinary: await r.arrayBuffer() });
    this.lib = window['libredwg-web'].LibreDwg.createByWasmInstance(inst);
    return this.lib;
  },

  async parse(bytes, name) {
    const lib = await this.loadLib();
    const W = window['libredwg-web'];
    const dwg = lib.dwg_read_data(bytes, /\.dxf$/i.test(name) ? W.Dwg_File_Type.DXF : W.Dwg_File_Type.DWG);
    if (!dwg) throw new Error('Çizim okunamadı');
    try { return new DwgDrawing(lib.convert(dwg)); } finally { lib.dwg_free(dwg); }
  },

  async open(bytes, info) {
    const ed = new DwgViewer(bytes, info, await this.parse(bytes, info.name));
    ed.mount();
    return ed;
  },
};

const UNIT_NAME = { 1: 'inç', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' };
const MARK = '#ff3b30';
const fmtNum = (v, d = 2) => v.toLocaleString('tr-TR', { maximumFractionDigits: d });

/* Dosyaya özel küçük kayıtlar (notlar, görünümler) */
const DwgStore = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; } },
  set(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { App.toast('Telefonda yer kalmadı'); } },
};

class DwgViewer {
  constructor(bytes, info, dwg) {
    this.bytes = bytes;
    this.mime = /\.dxf$/i.test(info.name) ? 'image/vnd.dxf' : 'image/vnd.dwg';
    this.readOnly = true;
    this.dirty = false;
    this.dwg = dwg;
    this.space = dwg.model;
    this.dark = true;
    this.mode = 'pan';
    this.pts = [];              // ölçme/alan noktaları
    this.compare = null;        // karşılaştırılan ikinci çizimin modeli
    this.flash = null;          // aramada bulunan yazının konumu
    const id = info.uri || info.name;
    this.keys = { notes: 'dwgnot:' + id, views: 'dwggor:' + id, measures: 'dwgolc:' + id, unit: 'dwgbirim:' + id };
    // Çizim birimi: dosyadaki ya da kullanıcının bu dosya için seçtiği
    const saved = DwgStore.get(this.keys.unit);
    if (saved.length) [this.unit, dwg.unitMm] = saved;
    else this.unit = UNIT_NAME[dwg.unitCode] || 'birim';
    this.notes = DwgStore.get(this.keys.notes);
    this.measures = DwgStore.get(this.keys.measures);   // {kind:'len', a, b} | {kind:'area', pts}
    this.loupe = null;          // basılı tutunca büyüteç (ekran konumu)
    this.history = new History(
      () => JSON.stringify({ m: this.measures, n: this.notes, p: this.pts }),
      (json) => {
        const st = JSON.parse(json);
        this.measures = st.m;
        this.notes = st.n;
        this.pts = st.p;
        this.selM = null;
        this.saveMeasures();
        this.saveNotes();
      });
  }

  /* ---------- arayüz ---------- */

  mount() {
    const M = (icon, label, m) => App.tool(icon, label, () => this.setMode(m), 'mode');
    M('hand-move', 'Gez', 'pan').classList.add('on');
    M('pointer', 'Seç', 'info');
    M('ruler-measure', 'Ölç', 'measure');
    M('shape', 'Alan', 'area');
    M('eraser', 'Sil', 'erase');

    App.menuItem('Tümünü göster', () => { this.fit(); this.draw(); }, 'maximize');
    App.menuItem('Not ekle (bulut, ok, yazı)', () => { App.select('mode', null); this.noteUi(); }, 'message-2');
    App.menuItem('Katmanlar', () => this.layerUi(), 'stack-2');
    App.menuItem('Metraj', () => this.metrajUi(), 'report-analytics');
    App.menuItem('Yazı ara', () => this.searchUi(), 'search');
    App.menuItem('Kayıtlı görünümler', () => this.viewsUi(), 'bookmark');
    if (this.dwg.layouts.length) App.menuItem('Pafta (layout)', () => this.layoutUi(), 'layout');
    App.menuItem('Görünümü PDF yap', () => this.exportView(), 'file-type-pdf');
    App.menuItem('Ölçekli PDF (A4/A3)', () => this.scaledPdfUi(), 'printer');
    App.menuItem('İki çizimi karşılaştır', () => this.compareUi(), 'git-compare');
    App.menuItem('Zemin: koyu / açık', () => { this.dark = !this.dark; this.draw(); }, 'contrast');
    App.menuItem('Çizim birimi (mm / cm / m)', () => this.unitUi(), 'ruler-2');
    App.menuItem('Tüm ölçüleri sil', async () => {
      if (await App.confirm('Bu çizimdeki tüm ölçüler silinsin mi?')) { this.history.push(); this.measures = []; this.saveMeasures(); }
    }, 'trash');
    $('#btnSave').hidden = true;

    this.canvas = el('canvas', { class: 'cad' });
    $('#view').append(this.canvas);
    this.resize = () => this.layoutCanvas();
    window.addEventListener('resize', this.resize);
    this.layoutCanvas();
    this.fit();
    this.bindGestures();
    this.draw();
  }

  destroy() {
    window.removeEventListener('resize', this.resize);
    $('#btnSave').hidden = false;
  }

  async build() { return this.bytes; }

  setMode(m) {
    this.closeCard(false);
    if (m !== 'pan' && m !== 'note' && this.space !== this.dwg.model) {
      App.toast('Bu araç için önce "Model"e geç (Diğer → Pafta)');
      return this.setModeButton('pan');
    }
    this.mode = m;
    this.pts = [];
    this.selM = null;
    const hold = ' — tam yeri seçmek için basılı tut';
    const hint = {
      info: 'Bir çizgiye ya da bloğa dokun',
      measure: 'İki noktaya dokun (uçlara yapışır)' + hold,
      area: 'Köşelere sırayla dokun, bitirmek için ilk noktaya dokun' + hold,
      erase: 'Silmek istediğin ölçüye ya da nota dokun',
    }[m];
    if (hint) App.hint('dwg-' + m, hint);
    this.draw();
  }

  setModeButton(m) {
    App.select('mode', [...document.querySelectorAll('#tools [data-g="mode"]')][0]);
    this.mode = m;
    this.draw();
  }

  layoutCanvas() {
    const v = $('#view');
    this.W = v.clientWidth;
    this.H = v.clientHeight;
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = this.W * this.dpr;
    this.canvas.height = this.H * this.dpr;
    this.canvas.style.width = this.W + 'px';
    this.canvas.style.height = this.H + 'px';
    if (this.s) this.draw();
  }

  fit(box = this.space.box) {
    const [x0, y0, x1, y1] = box;
    this.s = Math.min(this.W / ((x1 - x0) || 1), this.H / ((y1 - y0) || 1)) * 0.92;
    this.tx = this.W / 2 - ((x0 + x1) / 2) * this.s;
    this.ty = this.H / 2 + ((y0 + y1) / 2) * this.s;
  }

  toWorld(X, Y) { return [(X - this.tx) / this.s, (this.ty - Y) / this.s]; }
  toScreen(x, y) { return [x * this.s + this.tx, this.ty - y * this.s]; }

  zoomAt(X, Y, f) {
    const [wx, wy] = this.toWorld(X, Y);
    this.s *= f;
    this.tx = X - wx * this.s;
    this.ty = Y + wy * this.s;
  }

  bindGestures() {
    const c = this.canvas;
    const pts = new Map();
    let last = null;
    let moved = 0;
    let lastTap = 0;
    let drag = null;   // not modunda çizilen bulut/ok
    let hold = 0;      // basılı tutma zamanlayıcısı (büyüteç)
    let vtx = null;    // parmağın altındaki ölçü noktası (parmak 12 px'ten fazla kayınca sürüklenir)
    let vtxMoving = false;
    let down = null;   // parmağın ilk değdiği yer
    const pos = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const state = () => {
      const a = [...pts.values()];
      if (a.length === 1) return { x: a[0][0], y: a[0][1], d: 0 };
      return { x: (a[0][0] + a[1][0]) / 2, y: (a[0][1] + a[1][1]) / 2, d: Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]) };
    };
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, pos(e));
      last = state();
      clearTimeout(hold);
      if (pts.size === 1) {
        moved = 0;
        down = pos(e);
        vtx = ['measure', 'area'].includes(this.mode) ? this.vertexAt(...pos(e)) : null;
        vtxMoving = false;
        if (vtx) { this.loupe = pos(e); this.draw(); return; }
        if (['measure', 'area', 'info', 'erase'].includes(this.mode)) {
          const p0 = pos(e);
          hold = setTimeout(() => { this.loupe = p0; this.draw(); }, 300);
        }
        if (this.mode === 'note' && this.noteKind !== 'text') drag = { kind: this.noteKind, a: this.toWorld(...pos(e)), b: this.toWorld(...pos(e)) };
      } else drag = null;
    });
    c.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, pos(e));
      if (vtx && pts.size === 1) {
        // Dokunurken parmağın titremesi sürükleme sayılmasın.
        if (!vtxMoving && Math.hypot(pos(e)[0] - down[0], pos(e)[1] - down[1]) < 12) { this.loupe = pos(e); this.schedule(); return; }
        if (!vtxMoving) { this.history.push(); vtxMoving = true; }
        vtx.set(this.snapped(...pos(e)));
        this.loupe = pos(e);
        this.schedule();
        return;
      }
      if (this.loupe && pts.size === 1) { this.loupe = pos(e); this.schedule(); return; }
      const s = state();
      if (Math.hypot(s.x - last.x, s.y - last.y) > 0 && moved + Math.hypot(s.x - last.x, s.y - last.y) > 8) clearTimeout(hold);
      if (drag && pts.size === 1) { drag.b = this.toWorld(s.x, s.y); this.preview = drag; moved += 1; this.schedule(); return; }
      if (pts.size >= 2 && last.d) this.zoomAt(s.x, s.y, s.d / last.d);
      this.tx += s.x - last.x;
      this.ty += s.y - last.y;
      moved += Math.hypot(s.x - last.x, s.y - last.y);
      last = s;
      this.schedule();
    });
    const up = (e) => {
      if (!pts.has(e.pointerId)) return;
      const single = pts.size === 1;
      pts.delete(e.pointerId);
      last = pts.size ? state() : null;
      clearTimeout(hold);
      if (vtx) {
        vtx = null;
        if (vtxMoving) { this.loupe = null; return this.saveMeasures(); }
      }
      if (this.loupe) {
        const [X, Y] = this.loupe;
        this.loupe = null;
        return this.tap(X, Y);
      }
      if (drag) {
        const d = drag;
        drag = null;
        this.preview = null;
        if (single && moved > 2 && Math.hypot(...this.toScreen(...d.a).map((v, i) => v - this.toScreen(...d.b)[i])) > 12) this.addNote(d);
        else this.draw();
        return;
      }
      if (!single || moved > 8) return;
      const [X, Y] = pos(e);
      if (this.mode !== 'pan') return this.tap(X, Y);
      const now = Date.now();
      if (now - lastTap < 300) { this.zoomAt(X, Y, 2); this.draw(); lastTap = 0; } else lastTap = now;
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => { e.preventDefault(); const [X, Y] = pos(e); this.zoomAt(X, Y, e.deltaY < 0 ? 1.2 : 1 / 1.2); this.schedule(); }, { passive: false });
  }

  visible = (layer) => !this.dwg.layers.has(layer) || this.dwg.layers.get(layer).on;

  /* Dokunulan nokta: uç noktaya yapıştırılmış dünya koordinatı */
  snapped(X, Y) {
    const [wx, wy] = this.toWorld(X, Y);
    return this.space.snapNear(wx, wy, 22 / this.s) || [wx, wy];
  }

  /* Sürüklenebilecek nokta: yalnız çizilmekte olan ölçünün ya da etiketine dokunularak seçilen ölçünün noktaları.
     (Yan yana alanlarda ortak köşeye dokununca eski alan bozulmasın.) */
  vertexAt(X, Y) {
    const near = (p) => p && Math.hypot(...this.toScreen(...p).map((v, i) => v - [X, Y][i])) < 24;
    for (let i = this.pts.length - 1; i >= 0; i--) if (near(this.pts[i])) return { set: (p) => { this.pts[i] = p; } };
    const m = this.selM;
    if (m && m.kind === 'len') { for (const k of ['a', 'b']) if (near(m[k])) return { set: (p) => { m[k] = p; } }; }
    if (m && m.kind === 'area') { for (let i = 0; i < m.pts.length; i++) if (near(m.pts[i])) return { set: (p) => { m.pts[i] = p; } }; }
    return null;
  }

  /* Ölçü etiketine dokunuldu mu? (etiket alanları çizimde kaydedilir) */
  labelAt(X, Y) {
    const hit = (this.labels || []).find((l) => X >= l.x0 && X <= l.x1 && Y >= l.y0 && Y <= l.y1);
    return hit ? hit.m : null;
  }

  tap(X, Y) {
    if (this.mode === 'info') return this.info(X, Y);
    if (this.mode === 'note') return this.addTextNote(this.toWorld(X, Y));
    if (this.mode === 'erase') return this.erase(X, Y);
    // Etikete dokunmak o ölçüyü düzeltmek için seçer; seçiliyken boş yere dokunmak seçimi kaldırır.
    if (!this.pts.length) {
      const m = this.labelAt(X, Y);
      if (m || this.selM) {
        this.selM = m && m !== this.selM ? m : null;
        if (this.selM) App.hint('dwgsec', 'Noktaları sürükleyerek düzelt. Bitince boş bir yere dokun.');
        return this.draw();
      }
    }
    const p = this.snapped(X, Y);
    this.history.push();
    if (this.mode === 'measure') {
      this.pts.push(p);
      if (this.pts.length === 2) {
        this.measures.push({ kind: 'len', a: this.pts[0], b: this.pts[1] });
        this.pts = [];
        this.saveMeasures();
      }
    } else if (this.mode === 'area') {
      const first = this.pts[0];
      if (first && this.pts.length > 2 && Math.hypot(...this.toScreen(...first).map((v, i) => v - [X, Y][i])) < 24) {
        this.measures.push({ kind: 'area', pts: this.pts });
        this.pts = [];
        this.saveMeasures();
      } else this.pts.push(p);
    }
    this.draw();
  }

  /* Dosyada birim yanlış ya da yoksa (ör. cm ile çizilmiş) kullanıcı seçer; bu dosya için hatırlanır. */
  async unitUi() {
    const r = await App.choose(`Bu çizimde 1 birim ne kadar? (şu an: ${this.unit})`, [
      { text: '1 birim = 1 mm', value: ['mm', 1] },
      { text: '1 birim = 1 cm', value: ['cm', 10] },
      { text: '1 birim = 1 m', value: ['m', 1000] },
    ]);
    if (!r) return;
    [this.unit, this.dwg.unitMm] = r;
    DwgStore.set(this.keys.unit, r);
    this.draw();
    App.toast('Ölçüler ' + r[0] + ' olarak gösteriliyor');
  }

  saveMeasures() { DwgStore.set(this.keys.measures, this.measures); this.draw(); }

  lenText(d) {
    const extra = this.unit === 'mm' && d >= 1000 ? ` (${fmtNum(d / 1000)} m)` : this.unit === 'cm' && d >= 100 ? ` (${fmtNum(d / 100)} m)` : '';
    return `${fmtNum(d)} ${this.unit}${extra}`;
  }

  areaText(pts) {
    const per = pts.reduce((s, q, i) => s + Math.hypot(q[0] - pts[(i + 1) % pts.length][0], q[1] - pts[(i + 1) % pts.length][1]), 0);
    return `${fmtNum((polyArea(pts) * this.dwg.unitMm ** 2) / 1e6)} m²  •  Ç ${fmtNum((per * this.dwg.unitMm) / 1000)} m`;
  }

  /* Dokunulan yere en yakın ölçüyü ya da notu siler. */
  erase(X, Y) {
    const S = (p) => this.toScreen(...p);
    const near = (pts, closed) => {
      const q = pts.map(S);
      if (closed) q.push(q[0]);
      return q.some((a, i) => i && segDist(X, Y, ...q[i - 1], ...a) < 18);
    };
    const inside = (pts) => inPoly(pts.map(S), X, Y);
    const rect = (a, b) => [a, [b[0], a[1]], b, [a[0], b[1]]];
    const hitM = (m) => (m.kind === 'len' ? near([m.a, m.b]) : near(m.pts, true) || inside(m.pts));
    const hitN = (n) => (n.kind === 'cloud' ? inside(rect(n.a, n.b)) || near(rect(n.a, n.b), true)
      : n.kind === 'arrow' ? near([n.a, n.b]) : Math.hypot(...S(n.a).map((v, i) => v - [X, Y][i])) < 40);
    for (let i = this.measures.length - 1; i >= 0; i--) {
      if (hitM(this.measures[i])) { this.history.push(); this.measures.splice(i, 1); this.saveMeasures(); return App.toast('Ölçü silindi'); }
    }
    for (let i = this.notes.length - 1; i >= 0; i--) {
      if (hitN(this.notes[i])) { this.history.push(); this.notes.splice(i, 1); this.saveNotes(); return App.toast('Not silindi'); }
    }
    App.toast('Burada silinecek ölçü ya da not yok');
  }

  /* ---------- nesne bilgisi ---------- */

  /* Seçilen nesnenin bilgisi alttaki kartta gösterilir; ekran kilitlenmez, gezinme sürer. */
  info(X, Y) {
    const [wx, wy] = this.toWorld(X, Y);
    const o = this.space.pick(wx, wy, 14 / this.s, this.visible);
    const coord = `X ${fmtNum(wx, 3)}   Y ${fmtNum(wy, 3)}`;
    this.hl = o;
    this.draw();
    const TYPE = { LINE: 'Çizgi', LWPOLYLINE: 'Çoklu çizgi', POLYLINE2D: 'Çoklu çizgi', POLYLINE3D: '3B çoklu çizgi', ARC: 'Yay', CIRCLE: 'Daire', ELLIPSE: 'Elips', SPLINE: 'Eğri', '3DFACE': 'Yüzey', LEADER: 'Kılavuz çizgi', MLINE: 'Çoklu hat' };
    const rows = o ? [['Tür', TYPE[o.type] || o.type], ['Katman', o.layer], ['Uzunluk', this.lenText(o.len)]] : [['Nesne', 'yok']];
    if (o && o.type === 'CIRCLE') rows.push(['Çap', this.lenText(o.len / Math.PI)]);
    if (o && o.block) rows.push(['Blok', o.block]);
    rows.push(['Koordinat', coord]);
    const layer = o && this.dwg.layers.get(o.layer);
    this.card(el('div', { class: 'kv' }, ...rows.map(([k, v]) => el('div', {}, el('b', { text: k }), el('span', { text: v })))),
      o ? [
        ['eye-off', 'Katmanı gizle', () => { if (layer) layer.on = false; this.closeCard(); }],
        ['report-analytics', 'Katman metrajı', () => this.metrajUi(o.layer)],
      ] : []);
  }

  /* Bilgiler çizimin üstünde, düğmeler (Kapat dahil) altta: başparmak yetişsin, seçilen nesne ortada görünsün. */
  card(body, actions) {
    this.closeCard(false);
    const top = el('div', { class: 'info-card' }, body);
    const bottom = el('div', { class: 'info-actions' },
      ...actions.map(([icon, text, fn]) => el('button', { onclick: fn }, ic(icon), el('span', { text }))),
      el('button', { class: 'on', onclick: () => this.closeCard() }, ic('x'), el('span', { text: 'Kapat' })));
    $('#view').append(top, bottom);
    $('#toast').hidden = true;
    this.cardEls = [top, bottom];
  }

  closeCard(redraw = true) {
    (this.cardEls || []).forEach((x) => x.remove());
    this.cardEls = null;
    this.hl = null;
    if (redraw) this.draw();
  }

  /* ---------- metraj ---------- */

  async metrajUi(onlyLayer) {
    const k = this.dwg.unitMm / 1000;   // çizim birimi → metre
    const len = new Map();
    for (const o of this.dwg.model.objs) {
      if (onlyLayer ? o.layer !== onlyLayer : !this.visible(o.layer)) continue;
      const a = len.get(o.layer) || { m: 0, n: 0 };
      a.m += o.len * k;
      a.n++;
      len.set(o.layer, a);
    }
    const blocks = new Map();
    for (const [key, n] of this.dwg.model.blockCount) {
      const [name, layer] = key.split('\u0000');
      if (onlyLayer ? layer !== onlyLayer : !this.visible(layer)) continue;
      blocks.set(name, (blocks.get(name) || 0) + n);
    }
    const L = [...len.entries()].sort((a, b) => b[1].m - a[1].m);
    const B = [...blocks.entries()].sort((a, b) => b[1] - a[1]);
    const table = (head, rows) => el('table', { class: 'mt' }, el('tr', {}, ...head.map((h) => el('th', { text: h }))),
      ...rows.map((r) => el('tr', {}, ...r.map((c, i) => el('td', { text: c, class: i ? 'num' : '' })))));
    const body = el('div', { class: 'metraj' },
      el('label', { text: onlyLayer ? `"${onlyLayer}" katmanı` : 'Açık katmanlar (kapattıklarını saymaz)' }),
      el('h3', { text: 'Uzunluklar' }),
      table(['Katman', 'Uzunluk (m)', 'Nesne'], L.map(([n, a]) => [n, fmtNum(a.m), String(a.n)])),
      el('h3', { text: 'Bloklar' }),
      B.length ? table(['Blok', 'Adet'], B.map(([n, c]) => [n, String(c)])) : el('p', { class: 'hint', text: 'Blok yok' }));
    if (this.unit === 'birim') {
      body.prepend(el('p', { class: 'hint', text: 'Çizim birimi dosyada yok; 1 birim = 1 mm kabul edildi. Değiştirmek için: Diğer → Çizim birimi.' }));
    }
    if ((await App.modal(body, [{ text: 'Kapat', value: null }, { text: 'Excel\'e aktar', value: 'xls', primary: true }])) !== 'xls') return;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Katman', 'Uzunluk (m)', 'Nesne sayısı'], ...L.map(([n, a]) => [n, Math.round(a.m * 100) / 100, a.n])]), 'Uzunluklar');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Blok', 'Adet'], ...B]), 'Bloklar');
    App.exportFile(baseName(App.info.name) + '_metraj.xlsx', MIME.xlsx, new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));
  }

  /* ---------- yazı arama ---------- */

  async searchUi() {
    const q = await App.ask('Çizimde yazı ara', this.lastQ || '', 'Örn: Ø50, WC, Kazan');
    if (!q) return;
    this.lastQ = q;
    const n = q.toLocaleLowerCase('tr');
    const hits = this.dwg.model.texts.filter((t) => this.visible(t.layer) && t.str.join(' ').toLocaleLowerCase('tr').includes(n)).slice(0, 60);
    if (!hits.length) return App.toast('Bulunamadı');
    const t = hits.length === 1 ? hits[0] : await App.choose(`${hits.length}${hits.length === 60 ? '+' : ''} sonuç`,
      hits.map((h) => ({ text: h.str.join(' ').slice(0, 60) + (h.block ? `  (${h.block})` : ''), value: h })));
    if (!t) return;
    if (this.space !== this.dwg.model) { this.space = this.dwg.model; }
    this.s = 40 / t.h;
    this.tx = this.W / 2 - t.x * this.s;
    this.ty = this.H / 2 + t.y * this.s;
    this.flash = [t.x, t.y];
    this.draw();
    setTimeout(() => { this.flash = null; this.draw(); }, 2500);
  }

  /* ---------- revizyon notu ---------- */

  async noteUi() {
    const r = await App.choose('Revizyon notu (kırmızı)', [
      { icon: 'cloud', text: 'Bulut — parmağınla alan çiz', value: 'cloud' },
      { icon: 'arrow-up-right', text: 'Ok — parmağınla çiz', value: 'arrow' },
      { icon: 'text-size', text: 'Yazı — yere dokun', value: 'text' },
      { icon: 'trash', text: 'Tüm notları sil', value: 'clear' },
    ]);
    if (r === 'clear' && (await App.confirm('Bu çizimdeki tüm notlar silinsin mi?'))) { this.history.push(); this.notes = []; this.saveNotes(); }
    if (r === 'cloud' || r === 'arrow' || r === 'text') {
      if (this.space !== this.dwg.model) { App.toast('Notlar modelde eklenir'); this.space = this.dwg.model; this.fit(); }
      this.noteKind = r;
      this.mode = 'note';
      App.hint('dwgnot-' + r, r === 'text' ? 'Yazının yerine dokun' : 'Parmağını sürükleyerek çiz; iki parmakla gezinebilirsin');
    } else this.setModeButton('pan');
    this.draw();
  }

  addNote(d) {
    this.history.push();
    this.notes.push({ kind: d.kind, a: d.a, b: d.b });
    this.saveNotes();
  }

  async addTextNote(p) {
    const str = await App.ask('Not yazısı');
    if (!str) return;
    this.history.push();
    this.notes.push({ kind: 'text', a: p, str, h: 16 / this.s });
    this.saveNotes();
  }

  saveNotes() { DwgStore.set(this.keys.notes, this.notes); this.draw(); }

  /* ---------- görünümler, paftalar, katmanlar ---------- */

  async viewsUi() {
    const list = DwgStore.get(this.keys.views);
    const r = await App.choose('Kayıtlı görünümler', [
      ...list.map((v, i) => ({ icon: 'bookmark', text: v.name, value: { go: i } })),
      { icon: 'plus', text: 'Şu anki görünümü kaydet', value: { add: 1 } },
      ...(list.length ? [{ icon: 'trash', text: 'Bir görünümü sil', value: { del: 1 } }] : []),
    ]);
    if (!r) return;
    if (r.add) {
      const name = await App.ask('Görünüm adı', `Görünüm ${list.length + 1}`);
      if (!name) return;
      const [cx, cy] = this.toWorld(this.W / 2, this.H / 2);
      list.push({ name, cx, cy, span: this.W / this.s, layout: this.space.name || null });
      DwgStore.set(this.keys.views, list);
      return App.toast('Kaydedildi');
    }
    if (r.del) {
      const i = await App.choose('Silinecek görünüm', list.map((v, k) => ({ text: v.name, value: k + 1 })));
      if (i) { list.splice(i - 1, 1); DwgStore.set(this.keys.views, list); }
      return;
    }
    const v = list[r.go];
    this.space = (v.layout && this.dwg.layouts.find((l) => l.name === v.layout)) || this.dwg.model;
    this.s = this.W / v.span;
    this.tx = this.W / 2 - v.cx * this.s;
    this.ty = this.H / 2 + v.cy * this.s;
    this.draw();
  }

  async layoutUi() {
    const r = await App.choose('Pafta', [{ text: 'Model', value: 'model' }, ...this.dwg.layouts.map((l, i) => ({ text: l.name, value: i + 1 }))]);
    if (!r) return;
    this.space = r === 'model' ? this.dwg.model : this.dwg.layouts[r - 1];
    this.setModeButton('pan');
    this.fit();
    this.draw();
  }

  async layerUi() {
    const list = el('div', { class: 'layers' });
    const names = [...this.dwg.layers.keys()].sort((a, b) => a.localeCompare(b, 'tr'));
    const boxes = names.map((n) => {
      const L = this.dwg.layers.get(n);
      const cb = el('input', { type: 'checkbox' });
      cb.checked = L.on;
      list.append(el('label', { class: 'layer' }, cb, el('span', { class: 'sw', style: 'background:' + L.color }), el('span', { text: n })));
      return [L, cb];
    });
    const all = (v) => boxes.forEach(([, cb]) => { cb.checked = v; });
    const body = el('div', {}, el('div', { class: 'row' },
      el('button', { text: 'Tümü açık', onclick: () => all(true) }), el('button', { text: 'Tümü kapalı', onclick: () => all(false) })), list);
    if ((await App.modal(body, [{ text: 'Vazgeç', value: null }, { text: 'Uygula', value: 'ok', primary: true }])) !== 'ok') return;
    boxes.forEach(([L, cb]) => { L.on = cb.checked; });
    this.draw();
  }

  /* ---------- karşılaştırma ---------- */

  async compareUi() {
    if (this.compare) { this.compare = null; this.draw(); return App.toast('Karşılaştırma kapatıldı'); }
    const [f] = await App.pick('cmp', OPENABLE);
    if (!f) return;
    await App.busy(async () => {
      this.compare = (await App.editors.dwg.parse(await App.load(f), f.name)).model;
      this.space = this.dwg.model;
      this.dark = true;
      this.draw();
    });
    if (this.compare) App.toast('Sarı: aynı  •  Kırmızı: yalnız bu çizimde  •  Yeşil: yalnız yeni çizimde. Kapatmak için menüden tekrar seç.');
  }

  /* ---------- çizim ---------- */

  schedule() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  /* Koyu zeminde beyaz, açık zeminde siyah görünsün. */
  ink(color) {
    if (this.dark) return color;
    const n = parseInt(color.slice(1), 16);
    const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    return lum > 0.8 ? '#000000' : color;
  }

  /* Bir alanı m (dünya → ekran px) dönüşümüyle çizer. clip: ekran px dikdörtgeni. */
  drawSpace(g, sp, m, dpr, W, H, opt = {}) {
    const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    const shown = (layer) => this.visible(layer) && !(opt.frozen && opt.frozen.has(layer));
    g.setTransform(dpr * m[0], dpr * m[1], dpr * m[2], dpr * m[3], dpr * m[4], dpr * m[5]);
    g.lineWidth = 1 / k;
    g.lineJoin = 'round';
    for (const gr of sp.groups.values()) {
      if (!shown(gr.layer)) continue;
      const col = opt.color || this.ink(gr.color);
      if (gr.hasSoft) { g.globalAlpha = 0.18; g.fillStyle = col; g.fill(gr.soft, 'evenodd'); g.globalAlpha = 1; }
      if (gr.hasFill) { g.fillStyle = col; g.fill(gr.fill, 'evenodd'); }
      const dashed = gr.dash && gr.dash.reduce((a, b) => a + b, 0) * k > 6;
      g.setLineDash(dashed ? gr.dash : []);
      g.strokeStyle = col;
      g.stroke(gr.line);
    }
    g.setLineDash([]);

    // Yazılar ekran koordinatında (okunur boyutta olanlar)
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const t of sp.texts) {
      if (!shown(t.layer)) continue;
      const h = t.h * k;
      if (h < 3) continue;
      const [X, Y] = ap(m, t.x, t.y);
      const reach = h * 40;
      if (X < -reach || Y < -reach || X > W + reach || Y > H + reach) continue;
      const vx = m[0] * Math.cos(t.rot) + m[2] * Math.sin(t.rot);
      const vy = m[1] * Math.cos(t.rot) + m[3] * Math.sin(t.rot);
      g.save();
      g.translate(X, Y);
      g.rotate(Math.atan2(vy, vx));
      g.scale(t.wf, 1);
      g.fillStyle = opt.color || this.ink(t.color);
      g.font = `${h}px DejaVu, sans-serif`;
      g.textAlign = t.ha;
      const n = t.str.length;
      const lh = h * t.ls;
      let y0 = 0;
      if (t.va.startsWith('mtext-')) {
        g.textBaseline = 'alphabetic';
        const v = t.va.slice(6);
        y0 = v === 'top' ? h : v === 'middle' ? h / 2 - ((n - 1) * lh) / 2 : -(n - 1) * lh;
      } else g.textBaseline = t.va;
      t.str.forEach((line, i) => g.fillText(line, 0, y0 + i * lh));
      g.restore();
    }
  }

  draw(g = this.canvas.getContext('2d'), W = this.W, H = this.H, dpr = this.dpr) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = this.dark ? '#1e2329' : '#ffffff';
    g.fillRect(0, 0, W * dpr, H * dpr);
    const m = [this.s, 0, 0, -this.s, this.tx, this.ty];

    if (this.compare) {
      g.globalCompositeOperation = 'lighter';
      this.drawSpace(g, this.dwg.model, m, dpr, W, H, { color: '#ff2020' });
      this.drawSpace(g, this.compare, m, dpr, W, H, { color: '#20ff20' });
      g.globalCompositeOperation = 'source-over';
    } else {
      this.drawSpace(g, this.space, m, dpr, W, H);
      for (const vp of this.space.viewports) {
        g.save();
        g.setTransform(1, 0, 0, 1, 0, 0);
        const [x0, y0] = ap(m, vp.cx - vp.w / 2, vp.cy + vp.h / 2);
        const [x1, y1] = ap(m, vp.cx + vp.w / 2, vp.cy - vp.h / 2);
        g.beginPath();
        g.rect(x0 * dpr, y0 * dpr, (x1 - x0) * dpr, (y1 - y0) * dpr);
        g.clip();
        this.drawSpace(g, this.dwg.model, mul(m, vp.m), dpr, W, H, { frozen: vp.frozen });
        g.restore();
      }
    }
    this.drawOverlay(g, m, dpr);
  }

  /* Notlar, ölçü noktaları, seçili nesne, arama işareti */
  drawOverlay(g, m, dpr) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const S = (p) => ap(m, p[0], p[1]);
    if (this.space === this.dwg.model) {
      g.strokeStyle = MARK;
      g.fillStyle = MARK;
      g.lineWidth = 2;
      for (const n of [...this.notes, ...(this.preview ? [this.preview] : [])]) {
        if (n.kind === 'cloud') cloud(g, S(n.a), S(n.b));
        else if (n.kind === 'arrow') arrow(g, S(n.a), S(n.b));
        else if (n.kind === 'text') {
          const h = Math.max(8, n.h * this.s);
          g.font = `bold ${h}px DejaVu, sans-serif`;
          g.textBaseline = 'middle';
          g.fillText(n.str, ...S(n.a));
        }
      }
    }
    if (this.hl) {
      g.strokeStyle = '#00e5ff';
      g.lineWidth = 4;
      g.beginPath();
      for (let i = 0; i < this.hl.pts.length; i += 2) {
        const [x, y] = ap(m, this.hl.pts[i], this.hl.pts[i + 1]);
        if (i) g.lineTo(x, y); else g.moveTo(x, y);
      }
      g.stroke();
    }
    this.labels = [];
    if (this.space === this.dwg.model) {
      g.lineWidth = 2;
      for (const ms of this.measures) {
        g.strokeStyle = '#ffb300';
        g.fillStyle = '#ffb30033';
        const q = (ms.kind === 'len' ? [ms.a, ms.b] : ms.pts).map(S);
        g.beginPath();
        q.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        if (ms.kind === 'area') { g.closePath(); g.fill(); }
        g.stroke();
        const sel = ms === this.selM;
        for (const [x, y] of q) {
          g.beginPath();
          g.arc(x, y, sel ? 9 : 3, 0, 7);
          g.fillStyle = '#ffb300';
          g.fill();
          if (sel) { g.strokeStyle = '#ffffff'; g.lineWidth = 2; g.stroke(); }
        }
        const text = ms.kind === 'len' ? this.lenText(Math.hypot(ms.b[0] - ms.a[0], ms.b[1] - ms.a[1])) : this.areaText(ms.pts);
        const [lx, ly] = ms.kind === 'len' ? [(q[0][0] + q[1][0]) / 2, (q[0][1] + q[1][1]) / 2]
          : [q.reduce((s2, p) => s2 + p[0], 0) / q.length, q.reduce((s2, p) => s2 + p[1], 0) / q.length];
        this.labels.push({ m: ms, ...label(g, text, lx, ly, sel) });
      }
    }
    if (this.pts.length) {
      g.strokeStyle = '#ffb300';
      g.lineWidth = 2;
      const scr = this.pts.map(S);
      g.beginPath();
      scr.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      g.stroke();
      g.fillStyle = '#ffb300';
      for (const [x, y] of scr) { g.beginPath(); g.arc(x, y, 5, 0, 7); g.fill(); }
    }
    if (this.loupe) this.drawLoupe(g, dpr);
    if (this.flash) {
      const [x, y] = S(this.flash);
      g.strokeStyle = '#ffb300';
      g.lineWidth = 3;
      g.beginPath();
      g.arc(x, y, 30, 0, 7);
      g.stroke();
    }
  }

  /* Parmağın altını 4 kat büyütüp parmağın üstünde gösterir; yapışılacak nokta yeşil halka. */
  drawLoupe(g, dpr) {
    const [X, Y] = this.loupe;
    const R = 64;
    const Z = 4;
    const cx = X;
    const cy = Y - R - 50 < R ? Y + R + 50 : Y - R - 50;
    const lc = (this.loupeCanvas ||= el('canvas'));
    lc.width = lc.height = Math.round(2 * R * dpr);
    const lg = lc.getContext('2d');
    lg.setTransform(1, 0, 0, 1, 0, 0);
    lg.fillStyle = this.dark ? '#1e2329' : '#ffffff';
    lg.fillRect(0, 0, lc.width, lc.height);
    const [wx, wy] = this.toWorld(X, Y);
    const s = this.s * Z;
    this.drawSpace(lg, this.space, [s, 0, 0, -s, R - wx * s, R + wy * s], dpr, 2 * R, 2 * R);
    lg.setTransform(dpr, 0, 0, dpr, 0, 0);
    lg.strokeStyle = '#ffb300';
    lg.lineWidth = 1;
    lg.beginPath();
    lg.moveTo(R - 12, R); lg.lineTo(R + 12, R); lg.moveTo(R, R - 12); lg.lineTo(R, R + 12);
    lg.stroke();
    const sp = this.space.snapNear(wx, wy, 22 / this.s);
    if (sp) {
      lg.strokeStyle = '#00e676';
      lg.lineWidth = 2;
      lg.beginPath();
      lg.arc(R + (sp[0] - wx) * s, R - (sp[1] - wy) * s, 7, 0, 7);
      lg.stroke();
    }
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.beginPath();
    g.arc(cx * dpr, cy * dpr, R * dpr, 0, 7);
    g.clip();
    g.drawImage(lc, (cx - R) * dpr, (cy - R) * dpr);
    g.restore();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.strokeStyle = '#ffffff';
    g.lineWidth = 3;
    g.beginPath();
    g.arc(cx, cy, R, 0, 7);
    g.stroke();
  }

  /* ---------- PDF ---------- */

  /* Ekrandaki görünümü (notlarla birlikte) tek sayfalık PDF yapar. */
  async exportView() {
    await App.busy(async () => {
      const k = Math.min(4, 2400 / Math.max(this.W, this.H));
      const c = this.renderTo(Math.round(this.W * k), Math.round(this.H * k), k);
      App.exportFile(baseName(App.info.name) + '_gorunum.pdf', MIME.pdf, await canvasesToPdf([c]));
    });
  }

  /* Ekran ortasını merkez alıp verilen ölçekte, kâğıt boyutunda PDF üretir. */
  async scaledPdfUi() {
    const paper = el('select');
    [['A4 yatay', '297x210'], ['A4 dikey', '210x297'], ['A3 yatay', '420x297'], ['A3 dikey', '297x420']].forEach(([t, v]) => paper.append(el('option', { value: v, text: t })));
    const scale = el('select');
    [20, 50, 100, 200, 500].forEach((v) => scale.append(el('option', { value: v, text: '1/' + v })));
    scale.value = 50;
    const unit = el('select');
    [['mm', 1], ['cm', 10], ['m', 1000]].forEach(([t, v]) => unit.append(el('option', { value: v, text: 'Çizim birimi: ' + t })));
    unit.value = this.dwg.unitMm;
    const body = el('div', { class: 'choices' }, el('label', { text: 'Ekranın ortası kâğıdın ortasına gelir' }), paper, scale, unit);
    if ((await App.modal(body, [{ text: 'Vazgeç', value: null }, { text: 'PDF yap', value: 'ok', primary: true }])) !== 'ok') return;
    await App.busy(async () => {
      const [pw, ph] = paper.value.split('x').map(Number);   // mm
      const dpi = 200;
      const W = Math.round((pw / 25.4) * dpi);
      const H = Math.round((ph / 25.4) * dpi);
      const [cx, cy] = this.toWorld(this.W / 2, this.H / 2);
      const pxPerUnit = ((+unit.value / +scale.value) / 25.4) * dpi;   // 1 çizim birimi kaç piksel
      const save = [this.s, this.tx, this.ty];
      this.s = pxPerUnit;
      this.tx = W / 2 - cx * this.s;
      this.ty = H / 2 + cy * this.s;
      const c = this.renderTo(W, H, 1, W, H);
      [this.s, this.tx, this.ty] = save;
      const g = c.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.fillStyle = '#000';
      g.font = `${Math.round(dpi / 8)}px DejaVu, sans-serif`;
      g.fillText(`${App.info.name}   Ölçek 1/${scale.value}`, dpi / 4, H - dpi / 6);
      const out = await PDFLib.PDFDocument.create();
      const img = await out.embedJpg(await (await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer());
      const pt = (mm) => (mm / 25.4) * 72;
      out.addPage([pt(pw), pt(ph)]).drawImage(img, { x: 0, y: 0, width: pt(pw), height: pt(ph) });
      App.exportFile(`${baseName(App.info.name)}_1-${scale.value}.pdf`, MIME.pdf, await out.save());
    });
  }

  /* Açık zeminde kanvasa çizer (PDF için). */
  renderTo(cw, ch, k, W = this.W, H = this.H) {
    const c = el('canvas');
    c.width = cw;
    c.height = ch;
    const dark = this.dark;
    this.dark = false;
    this.draw(c.getContext('2d'), W, H, k);
    this.dark = dark;
    return c;
  }
}

/* Revizyon bulutu: dikdörtgen kenarları boyunca dışa doğru yaylar */
function cloud(g, a, b) {
  const [x0, x1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
  const [y0, y1] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  g.beginPath();
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = corners[i];
    const [bx, by] = corners[(i + 1) % 4];
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.round(len / 18));
    const r = len / n / 2;
    const base = Math.atan2(by - ay, bx - ax);   // köşeler saat yönünde: yay dışa doğru bombelenir
    for (let j = 0; j < n; j++) {
      const mx = ax + ((bx - ax) * (j + 0.5)) / n;
      const my = ay + ((by - ay) * (j + 0.5)) / n;
      g.moveTo(mx - Math.cos(base) * r, my - Math.sin(base) * r);
      g.arc(mx, my, r, base + Math.PI, base + Math.PI * 2);
    }
  }
  g.stroke();
}

function arrow(g, a, b) {
  const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
  g.beginPath();
  g.moveTo(...a);
  g.lineTo(...b);
  g.moveTo(b[0] - 16 * Math.cos(ang - 0.4), b[1] - 16 * Math.sin(ang - 0.4));
  g.lineTo(...b);
  g.lineTo(b[0] - 16 * Math.cos(ang + 0.4), b[1] - 16 * Math.sin(ang + 0.4));
  g.stroke();
}

/* Okunaklı etiket: koyu kutu içinde beyaz yazı (seçiliyse turuncu). Kutunun ekran alanını döndürür. */
function label(g, text, x, y, selected) {
  g.font = 'bold 13px DejaVu, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const w = g.measureText(text).width + 12;
  g.fillStyle = selected ? '#ffb300' : '#000000cc';
  g.fillRect(x - w / 2, y - 11, w, 22);
  g.fillStyle = selected ? '#000000' : '#ffffff';
  g.fillText(text, x, y);
  g.textAlign = 'left';
  return { x0: x - w / 2 - 6, x1: x + w / 2 + 6, y0: y - 17, y1: y + 17 };
}
