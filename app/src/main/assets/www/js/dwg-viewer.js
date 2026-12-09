/* DWG / DXF görüntüleyici: gezinme, katmanlar, nesne bilgisi ve koordinat, ölçüler (hizalı, doğrusal,
   açı, yarıçap, çap, yay, alan), üstüne çizim (DXF'e aktarılır), metraj (→ Excel), yazı arama, paftalar,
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

const LEN_COL = '#00b8d4';     // uzunluk türü ölçüler
const AREA_COL = '#ffb300';    // alan ölçüsü
const FREEHAND = new Set(['sketch', 'smart', 'cloud']);   // parmakla sürüklenerek çizilenler
const MEASURE_HINT = {
  len: 'İki noktaya dokun',
  lin: 'İki noktaya dokun; yatay ya da dikey mesafeyi verir',
  ang: 'Açıyı oluşturan iki çizgiye sırayla dokun',
  rad: 'Bir daireye ya da yaya dokun',
  dia: 'Bir daireye ya da yaya dokun',
  arc: 'Bir yaya ya da daireye dokun',
  arc3: 'Yayın başına, ortasına ve sonuna dokun',
};
const DRAW_HINT = {
  pline: 'Köşelere dokun. Bitirmek için son noktaya, kapatmak için ilk noktaya tekrar dokun',
  line: 'Başlangıç ve bitiş noktasına dokun',
  text: 'Yazının yerine dokun',
  circle: 'Önce merkeze, sonra çemberin üstüne dokun; ya da merkeze dokunup yarıçapı yaz',
  arc: 'Yayın başına, ortasına ve sonuna dokun; ya da merkeze dokunup yarıçap ve açıları yaz',
  rect: 'İki karşı köşeye dokun; ya da ilk köşeye dokunup genişlik ve yüksekliği yaz',
  ellipse: 'Merkeze, büyük eksenin ucuna, sonra küçük eksenin ucuna dokun; ya da merkeze dokunup eksenleri yaz',
  sketch: 'Parmağınla serbest çiz',
  smart: 'Parmağınla çiz; daire, dikdörtgen ve çizgiler düzeltilir',
  leader: 'Önce okun ucuna, sonra yazının yerine dokun',
  cloud: 'Parmağınla bulutun alanını çiz',
  break: 'Kendi çizdiğin bir çizgiye dokun; o noktadan ikiye ayrılır',
  hatch: 'Kapalı bir alanın içine dokun',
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
    this.pts = [];              // ölçülen ya da çizilen nesnenin dokunulan noktaları
    this.compare = null;        // karşılaştırılan ikinci çizimin modeli
    this.flash = null;          // aramada bulunan yazının konumu
    const id = info.uri || info.name;
    this.keys = { notes: 'dwgnot:' + id, views: 'dwggor:' + id, measures: 'dwgolc:' + id, unit: 'dwgbirim:' + id, draws: 'dwgciz:' + id };
    // Çizim birimi: dosyadaki ya da kullanıcının bu dosya için seçtiği
    const saved = DwgStore.get(this.keys.unit);
    if (saved.length) [this.unit, dwg.unitMm] = saved;
    else this.unit = UNIT_NAME[dwg.unitCode] || 'birim';
    this.measures = DwgStore.get(this.keys.measures);   // {kind, …} — bkz. measureGeom
    this.draws = DwgStore.get(this.keys.draws);         // {t, col, …} — bkz. shapeGeom
    this.migrateNotes();
    this.mtype = localStorage.getItem('dwgolcTur') || 'len';
    this.dtype = localStorage.getItem('dwgcizTur') || 'pline';
    this.dcol = localStorage.getItem('dwgcizRenk') || DRAW_COLORS[0];
    this.etype = localStorage.getItem('dwgduzTur') || 'trim';
    this.ortho = !!localStorage.getItem('dwgDik');
    this.loupe = null;          // basılı tutunca büyüteç (ekran konumu)
    this.history = new History(
      () => JSON.stringify({ m: this.measures, d: this.draws, p: this.pts }),
      (json) => {
        const st = JSON.parse(json);
        this.measures = st.m;
        this.draws = st.d;
        this.pts = st.p;
        this.selM = this.selD = this.moving = this.angFirst = this.eFirst = this.eOff = this.eBound = this.eSel = this.pend = null;
        this.saveAll();
      });
  }

  /* Eski sürümün kırmızı notları çizim nesnelerine dönüşür. */
  migrateNotes() {
    const notes = DwgStore.get(this.keys.notes);
    if (!notes.length) return;
    const col = '#ff3b30';
    for (const n of notes) {
      if (n.kind === 'cloud') this.draws.push({ t: 'cloud', col, pts: [n.a, n.b], bump: Math.max(Math.abs(n.b[0] - n.a[0]), Math.abs(n.b[1] - n.a[1])) / 12 });
      else if (n.kind === 'arrow') this.draws.push({ t: 'leader', col, pts: [n.b, n.a], str: '', h: dist(n.a, n.b) / 8 });
      else if (n.kind === 'text') this.draws.push({ t: 'text', col, p: n.a, str: n.str, h: n.h });
    }
    DwgStore.set(this.keys.draws, this.draws);
    localStorage.removeItem(this.keys.notes);
  }

  /* ---------- arayüz ---------- */

  mount() {
    const M = (icon, label, m) => App.tool(icon, label, () => this.setMode(m), 'mode');
    M('hand-move', 'Gez', 'pan').classList.add('on');
    M('pointer', 'Seç', 'info');
    this.btnMeasure = M('ruler-measure', 'Ölç', 'measure');
    onHold(this.btnMeasure, () => this.measurePanel());
    M('shape', 'Alan', 'area');
    this.btnDraw = M('pencil', 'Çiz', 'draw');
    onHold(this.btnDraw, () => this.drawPanel());
    this.btnEdit = App.tool('tool', 'Düzen', () => this.editStart(), 'mode');
    onHold(this.btnEdit, () => this.editPanel());
    M('eraser', 'Sil', 'erase');

    App.menuItem('Tümünü göster', () => { this.fit(); this.draw(); }, 'maximize');
    App.menuItem('Katmanlar', () => this.layerUi(), 'stack-2');
    App.menuItem('Metraj', () => this.metrajUi(), 'report-analytics');
    App.menuItem('Yazı ara', () => this.searchUi(), 'search');
    App.menuItem('Kayıtlı görünümler', () => this.viewsUi(), 'bookmark');
    if (this.dwg.layouts.length) App.menuItem('Pafta (layout)', () => this.layoutUi(), 'layout');
    App.menuItem('Ölçek tanıt (bilinen mesafe)', () => this.calibStart(), 'ruler-3');
    App.menuItem('Görünümü resim olarak paylaş', () => this.shareImage(), 'photo-share');
    App.menuItem('Çizimleri DXF olarak aktar', () => this.exportDxf(), 'file-export');
    App.menuItem('Görünümü PDF yap', () => this.exportView(), 'file-type-pdf');
    App.menuItem('Ölçekli PDF (A4/A3)', () => this.scaledPdfUi(), 'printer');
    App.menuItem('İki çizimi karşılaştır', () => this.compareUi(), 'git-compare');
    App.menuItem('Zemin: koyu / açık', () => { this.dark = !this.dark; this.draw(); }, 'contrast');
    App.menuItem('Ekran döndürmeyi kilitle / aç', () => App.toggleOrientationLock(), 'device-mobile-rotated');
    App.menuItem('Çizim birimi (mm / cm / m)', () => this.unitUi(), 'ruler-2');
    App.menuItem('Tüm ölçüleri sil', async () => {
      if (await App.confirm('Bu çizimdeki tüm ölçüler silinsin mi?')) { this.history.push(); this.measures = []; this.saveMeasures(); }
    }, 'trash');
    App.menuItem('Tüm çizdiklerimi sil', async () => {
      if (await App.confirm('Bu dosyaya çizdiğin her şey silinsin mi?')) { this.history.push(); this.draws = []; this.saveDraws(); }
    }, 'trash');
    $('#btnSave').hidden = true;

    this.canvas = el('canvas', { class: 'cad' });
    this.bar = el('div', { class: 'cadbar', hidden: '' });   // ölçü kutusu
    $('#view').append(this.canvas, this.bar);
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
    this.finishPending();
    this.closeCard(false);
    if (m !== 'pan' && this.space !== this.dwg.model) {
      App.toast('Bu araç için önce "Model"e geç (Diğer → Pafta)');
      return this.setModeButton('pan');
    }
    this.mode = m;
    this.pts = [];
    this.selM = this.angFirst = this.moving = this.sumSel = null;
    this.barXY = false;
    const hold = ' — tam yeri seçmek için basılı tut';
    const hint = {
      info: 'Bir çizgiye, bloğa ya da kendi çizdiğine dokun',
      measure: MEASURE_HINT[this.mtype] + hold + '. Ölçü türü için Ölç\'e basılı tut.',
      area: 'Köşelere sırayla dokun, bitirmek için ilk noktaya dokun' + hold,
      draw: DRAW_HINT[this.dtype] + '. Çizim aracı için Çiz\'e basılı tut.',
      erase: 'Silmek istediğin ölçüye ya da çizime dokun',
      calib: 'Gerçek uzunluğunu bildiğin bir mesafenin (ör. kapı) iki ucuna dokun' + hold,
      edit: EDIT_HINT[this.etype] + '. Araç için Düzen\'e basılı tut.',
    }[m];
    const key = { measure: 'dwgo-' + this.mtype, draw: 'dwgc-' + this.dtype, edit: 'dwgd-' + this.etype }[m] || 'dwg-' + m;
    if (hint) App.hint(key, hint);
    this.draw();
  }

  setModeButton(m) {
    App.select('mode', [...document.querySelectorAll('#tools [data-g="mode"]')][0]);
    this.mode = m;
    this.draw();
  }

  /* Ölç / Çiz düğmesine basılı tutunca açılan simgeli panel */
  tilePanel(title, items, current, top) {
    const grid = el('div', { class: 'tiles' });
    for (const it of items) {
      const b = el('button', { class: 'tile' + (it.value === current ? ' on' : ''), onclick: () => App.modalDone(it.value) });
      b.innerHTML = it.svg;
      b.append(el('span', { text: it.text }));
      grid.append(b);
    }
    return App.modal(el('div', {}, el('label', { text: title }), ...(top ? [top] : []), grid), [{ text: 'Vazgeç', value: null }]);
  }

  async measurePanel() {
    const v = await this.tilePanel('Ölçü türü', MEASURE_TOOLS, this.mtype);
    if (!v) return;
    this.mtype = v;
    localStorage.setItem('dwgolcTur', v);
    App.select('mode', this.btnMeasure);
    this.setMode('measure');
    App.toast(MEASURE_NAME[v] + ': ' + MEASURE_HINT[v]);
  }

  async drawPanel() {
    const sw = el('div', { class: 'swatches' });
    for (const c of DRAW_COLORS) {
      sw.append(el('button', {
        class: c === this.dcol ? 'on' : '',
        style: 'background:' + c,
        onclick: (e) => {
          this.dcol = c;
          localStorage.setItem('dwgcizRenk', c);
          sw.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget));
        },
      }));
    }
    const v = await this.tilePanel('Çizim aracı', DRAW_TOOLS, this.dtype, sw);
    if (!v) return;
    this.finishPending();
    this.dtype = v;
    localStorage.setItem('dwgcizTur', v);
    App.select('mode', this.btnDraw);
    this.setMode('draw');
    App.toast(DRAW_HINT[v]);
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
  scrDist(p, X, Y) { const [x, y] = this.toScreen(...p); return Math.hypot(x - X, y - Y); }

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
    let drag = null;      // parmakla çizilen: {kind:'free', pts} | {kind:'cloud', a, b}
    let hold = 0;         // basılı tutma zamanlayıcısı
    let vtx = null;       // sürüklenen nokta {set, owner}
    let vtxMoving = false;
    let grabbed = false;  // nokta basılı tutularak yakalandı
    let move = null;      // "Taşı" ile nesnenin tamamı sürükleniyor
    let down = null;      // parmağın ilk değdiği yer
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
      if (pts.size !== 1) { drag = null; move = null; this.preview = null; return; }
      moved = 0;
      down = pos(e);
      vtxMoving = false;
      grabbed = false;
      if (this.moving) { move = { from: this.toWorld(...down), started: false }; return; }
      vtx = ['measure', 'area', 'draw', 'info'].includes(this.mode) ? this.vertexAt(...down) : null;
      if (vtx) { this.loupe = down; this.draw(); return; }
      if (this.mode === 'draw' && FREEHAND.has(this.dtype)) {
        const w = this.toWorld(...down);
        drag = this.dtype === 'cloud' ? { kind: 'cloud', a: w, b: w } : { kind: 'free', pts: [w] };
        return;
      }
      if (['measure', 'area', 'info', 'erase', 'draw', 'edit', 'calib'].includes(this.mode)) {
        const p0 = down;
        hold = setTimeout(() => {
          // Yarım kalmış ölçü/çizim yokken var olan bir noktaya basılı tutmak onu kaydırmak içindir.
          const h = !['erase', 'edit', 'calib'].includes(this.mode) && !this.pts.length && this.grabAt(...p0);
          if (h) { vtx = h; grabbed = true; navigator.vibrate?.(15); }
          this.loupe = p0;
          this.draw();
        }, 300);
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      const p = pos(e);
      pts.set(e.pointerId, p);
      if (move && pts.size === 1) {
        const w = this.toWorld(...p);
        if (!move.started) {
          if (Math.hypot(p[0] - down[0], p[1] - down[1]) < 8) return;
          this.history.push();
          move.started = true;
        }
        translate(this.moving, w[0] - move.from[0], w[1] - move.from[1]);
        move.from = w;
        this.schedule();
        return;
      }
      if (vtx && pts.size === 1) {
        // Dokunurken parmağın titremesi sürükleme sayılmasın.
        if (!vtxMoving && Math.hypot(p[0] - down[0], p[1] - down[1]) < 12) { this.loupe = p; this.schedule(); return; }
        if (!vtxMoving) { this.history.push(); vtxMoving = true; }
        this.editing = vtx.owner;
        vtx.set(this.snapped(...p));
        this.loupe = p;
        this.schedule();
        return;
      }
      if (this.loupe && pts.size === 1) { this.loupe = p; this.schedule(); return; }
      const s = state();
      moved += Math.hypot(s.x - last.x, s.y - last.y);
      if (moved > 8) clearTimeout(hold);
      if (drag && pts.size === 1) {
        const w = this.toWorld(s.x, s.y);
        if (drag.kind === 'cloud') drag.b = w;
        else if (this.scrDist(drag.pts[drag.pts.length - 1], s.x, s.y) > 3) drag.pts.push(w);
        this.preview = drag;
        last = s;
        this.schedule();
        return;
      }
      if (pts.size >= 2 && last.d) this.zoomAt(s.x, s.y, s.d / last.d);
      this.tx += s.x - last.x;
      this.ty += s.y - last.y;
      last = s;
      this.schedule();
    });
    const up = (e) => {
      if (!pts.has(e.pointerId)) return;
      const single = pts.size === 1;
      pts.delete(e.pointerId);
      last = pts.size ? state() : null;
      clearTimeout(hold);
      if (move) {
        const m = move;
        move = null;
        if (m.started) { this.moving = null; this.saveDraws(); App.toast('Taşındı'); }
        return;
      }
      if (vtx) {
        vtx = null;
        this.editing = null;
        if (vtxMoving || grabbed) { this.loupe = null; return this.saveAll(); }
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
        if (single) this.finishFree(d); else this.draw();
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

  /* ---------- yakalama ---------- */

  /* Kendi ölçü ve çizimlerimizdeki yakalanabilir noktalar (düzenlenen nesne hariç) */
  userSnaps() {
    if (this.space !== this.dwg.model) return [];
    return [...this.measures, ...this.draws].filter((o) => o !== this.editing).flatMap(keyPoints);
  }

  /* Kendi çizimlerimizin (x,y)'ye r içindeki parçaları */
  userSegs(x, y, r) {
    if (this.space !== this.dwg.model) return [];
    const out = [];
    for (const d of this.draws) {
      if (d === this.editing || d.t === 'text') continue;
      for (const p of shapeGeom(d).polys) {
        const q = p.closed ? [...p.pts, p.pts[0]] : p.pts;
        for (let i = 1; i < q.length; i++) if (projSeg([x, y], q[i - 1], q[i]).d < r) out.push({ a: q[i - 1], b: q[i], d });
      }
    }
    return out;
  }

  /* Dokunulan noktanın yakalandığı yer. Öncelik: uç/köşe/orta/merkez → dik → çizgi üstü.
     kind: 'end' | 'perp' | 'near' | null */
  snapInfo(X, Y) {
    const w = this.toWorld(X, Y);
    const r = 22 / this.s;
    let best = this.space.snapNear(w[0], w[1], r);
    let bd = best ? dist(best, w) : r;
    for (const p of this.userSnaps()) { const d = dist(p, w); if (d < bd) { bd = d; best = p; } }
    const segs = [...this.space.segsNear(w[0], w[1], r, this.visible), ...this.userSegs(w[0], w[1], r)];
    // Kesişim: yakındaki parçaların birbirini kestiği nokta (uç noktalardan daha yakınsa o)
    const near = segs.slice(0, 80);
    let xb = null;
    for (let i = 0; i < near.length; i++) {
      for (let j = i + 1; j < near.length; j++) {
        const x = segX(near[i].a, near[i].b, near[j].a, near[j].b);
        if (!x || x.t < -1e-9 || x.t > 1 + 1e-9 || x.u < -1e-9 || x.u > 1 + 1e-9) continue;
        const d = dist(x.p, w);
        if (d < bd) { bd = d; xb = x.p; }
      }
    }
    if (xb) return { p: xb, kind: 'int' };
    if (best) return { p: best, kind: 'end' };
    const from = this.pts[this.pts.length - 1];
    if (from) {
      let pb = null;
      let pd = r;
      for (const sg of segs) {
        const f = projSeg(from, sg.a, sg.b);
        if (f.t < 0 || f.t > 1 || f.d < 1e-9) continue;
        const d = dist(f.q, w);
        if (d < pd) { pd = d; pb = { p: f.q, kind: 'perp', sg }; }
      }
      if (pb) return pb;
    }
    let nb = null;
    let nd = 16 / this.s;
    for (const sg of segs) { const f = projSeg(w, sg.a, sg.b); if (f.d < nd) { nd = f.d; nb = { p: f.q, kind: 'near', sg }; } }
    return nb || { p: w, kind: null };
  }

  snapped(X, Y) { return this.snapInfo(X, Y).p; }

  /* Dik (ORTHO) çizimin geçerli olduğu araçlar */
  get orthoOn() {
    return this.ortho && (this.mode === 'area' || (this.mode === 'measure' && ['len', 'lin'].includes(this.mtype))
      || (this.mode === 'draw' && ['line', 'pline'].includes(this.dtype)));
  }

  /* Dokunulan yerden konacak nokta: yakalama; Dik açıksa (uç ya da kesişim yakalanmadıysa) yatay/düşey;
     uzunluk yazılıp yön bekleniyorsa dokunuş yalnız yönü verir. */
  nextPoint(X, Y, consume = true) {
    const sn = this.snapInfo(X, Y);
    let p = sn.p;
    const last = this.pts[this.pts.length - 1];
    if (last && this.orthoOn && sn.kind !== 'end' && sn.kind !== 'int') {
      p = Math.abs(p[0] - last[0]) >= Math.abs(p[1] - last[1]) ? [p[0], last[1]] : [last[0], p[1]];
    }
    const pend = this.pend;
    if (consume) this.pend = null;
    if (pend && last) {
      if (pend.len) { const u = unit([p[0] - last[0], p[1] - last[1]]); p = [last[0] + u[0] * pend.len, last[1] + u[1] * pend.len]; }
      if (pend.rect) p = [last[0] + Math.sign(p[0] - last[0] || 1) * pend.rect[0], last[1] + Math.sign(p[1] - last[1] || 1) * pend.rect[1]];
    }
    return p;
  }

  /* Dokunulan yere en yakın doğru parçası (açı ölçüsü, bölme) */
  segAt(X, Y) {
    const w = this.toWorld(X, Y);
    const r = 18 / this.s;
    let best = null;
    let bd = r;
    for (const sg of [...this.space.segsNear(w[0], w[1], r, this.visible), ...this.userSegs(w[0], w[1], r)]) {
      const d = projSeg(w, sg.a, sg.b).d;
      if (d < bd) { bd = d; best = sg; }
    }
    return best;
  }

  /* Dokunulan daire ya da yay: {c, r, pts, closed} */
  curveAt(X, Y) {
    const w = this.toWorld(X, Y);
    const r = 18 / this.s;
    for (const d of this.draws) {
      if (d.t !== 'circle' && d.t !== 'arc') continue;
      const pts = shapeGeom(d).polys[0].pts;
      if (!pts.some((p, i) => i && projSeg(w, pts[i - 1], p).d < r)) continue;
      const k = d.t === 'circle' ? { c: d.c, r: d.r } : circle3(...d.pts);
      return { ...k, pts: d.t === 'circle' ? [...pts, pts[0]] : pts };
    }
    const o = this.space.pick(w[0], w[1], r, this.visible);
    if (!o || (o.type !== 'CIRCLE' && o.type !== 'ARC')) return null;
    const pts = [];
    for (let i = 0; i < o.pts.length; i += 2) pts.push([o.pts[i], o.pts[i + 1]]);
    const n = pts.length;
    const k = circle3(pts[0], pts[Math.floor(n / 3)], pts[Math.floor((2 * n) / 3)]);
    return k ? { ...k, pts } : null;
  }

  /* Hemen sürüklenebilen noktalar: yarım kalan ölçü/çizimin, etiketiyle seçilen ölçünün ya da Seç ile seçilen çizimin noktaları */
  vertexAt(X, Y) {
    for (let i = this.pts.length - 1; i >= 0; i--) if (this.scrDist(this.pts[i], X, Y) < 24) return { set: (p) => { this.pts[i] = p; }, owner: null };
    for (const o of [this.selM, this.selD]) {
      if (!o) continue;
      const h = handlesOf(o).find((x) => this.scrDist(x.get(), X, Y) < 24);
      if (h) return { set: h.set, owner: o };
    }
    return null;
  }

  /* Basılı tutulan yere en yakın ölçü ya da çizim noktası */
  grabAt(X, Y) {
    let best = null;
    let bd = 24;
    for (const o of [...this.measures, ...this.draws]) {
      for (const h of handlesOf(o)) {
        const d = this.scrDist(h.get(), X, Y);
        if (d < bd) { bd = d; best = { set: h.set, owner: o }; }
      }
    }
    return best;
  }

  /* Ölçü etiketine dokunuldu mu? (etiket alanları çizimde kaydedilir) */
  labelAt(X, Y) {
    const hit = (this.labels || []).find((l) => X >= l.x0 && X <= l.x1 && Y >= l.y0 && Y <= l.y1);
    return hit ? hit.m : null;
  }

  /* ---------- dokunma ---------- */

  tap(X, Y) {
    if (this.mode === 'info') return this.info(X, Y);
    if (this.mode === 'erase') return this.erase(X, Y);
    if (this.mode === 'draw') return this.drawTap(X, Y);
    if (this.mode === 'edit') return this.editTap(X, Y);
    if (this.mode === 'calib') return this.calibTap(X, Y);
    // Etikete dokunmak o ölçüyü düzeltmek için seçer; seçiliyken boş yere dokunmak seçimi kaldırır.
    if (!this.pts.length && !this.angFirst) {
      const m = this.labelAt(X, Y);
      if (m || this.selM) {
        this.selM = m && m !== this.selM ? m : null;
        if (this.selM) App.hint('dwgsec', 'Noktaları sürükleyerek düzelt. Bitince boş bir yere dokun.');
        return this.draw();
      }
    }
    if (this.mode === 'measure') return this.measureTap(X, Y);
    if (this.mode === 'area') {
      const first = this.pts[0];
      if (first && this.pts.length > 2 && this.scrDist(first, X, Y) < 24) {
        this.history.push();
        this.measures.push({ kind: 'area', pts: this.pts });
        this.pts = [];
        return this.saveMeasures();
      }
      this.addPoint(this.nextPoint(X, Y));
    }
  }

  /* Dokunarak ya da ölçü kutusuna yazarak konan nokta */
  addPoint(p) {
    if (this.mode === 'draw') return this.drawPoint(p);
    this.history.push();
    this.pts.push(p);
    if (this.mode === 'area') return this.draw();
    const t = this.mtype;
    if (this.pts.length < (t === 'arc3' ? 3 : 2)) return this.draw();
    const q = this.pts;
    this.pts = [];
    if (t === 'arc3' && !arcInfo(...q)) { this.draw(); return App.toast('Üç nokta aynı doğrultuda; yay yok'); }
    this.measures.push(t === 'arc3' ? { kind: 'arc3', pts: q } : { kind: t, a: q[0], b: q[1] });
    this.saveMeasures();
  }

  addMeasure(m) {
    this.history.push();
    this.measures.push(m);
    this.saveMeasures();
  }

  measureTap(X, Y) {
    const t = this.mtype;
    if (t === 'ang') {
      const sg = this.segAt(X, Y);
      if (!sg) return App.toast('Bir çizgiye dokun');
      const q = projSeg(this.toWorld(X, Y), sg.a, sg.b).q;
      if (!this.angFirst) { this.angFirst = { ...sg, q }; return this.draw(); }
      const f = this.angFirst;
      this.angFirst = null;
      const c = lineX(f.a, f.b, sg.a, sg.b);
      if (!c) { this.draw(); return App.toast('Çizgiler paralel; aralarında açı yok'); }
      return this.addMeasure({ kind: 'ang', c, a: dist(f.q, c) ? f.q : f.b, b: dist(q, c) ? q : sg.b });
    }
    if (t === 'rad' || t === 'dia' || t === 'arc') {
      const o = this.curveAt(X, Y);
      if (!o) return App.toast('Bir daireye ya da yaya dokun');
      if (t === 'arc') return this.addMeasure({ kind: 'arc', pts: o.pts });
      const w = this.toWorld(X, Y);
      const d = dist(w, o.c) || 1;
      return this.addMeasure({ kind: t, c: o.c, r: o.r, p: [o.c[0] + ((w[0] - o.c[0]) * o.r) / d, o.c[1] + ((w[1] - o.c[1]) * o.r) / d] });
    }
    this.addPoint(this.nextPoint(X, Y));
  }

  /* ---------- çizim ---------- */

  addShape(d, push = true) {
    if (push) this.history.push();
    d.col = this.dcol;
    this.draws.push(d);
    this.saveDraws();
  }

  drawTap(X, Y) {
    const t = this.dtype;
    if (t === 'break') return this.breakAt(X, Y);
    if (t === 'hatch') return this.hatchAt(X, Y);
    if (FREEHAND.has(t)) return;
    if (t === 'pline' && !this.pend) {
      if (this.pts.length > 2 && this.scrDist(this.pts[0], X, Y) < 24) return this.finishPline(true);
      if (this.pts.length > 1 && this.scrDist(this.pts[this.pts.length - 1], X, Y) < 24) return this.finishPline(false);
    }
    this.drawPoint(this.nextPoint(X, Y));
  }

  drawPoint(p) {
    const t = this.dtype;
    if (t === 'text') return this.addText(p);
    this.history.push();
    this.pts.push(p);
    const need = SHAPE_NEED[t];
    if (!need || this.pts.length < need) return this.draw();
    const ps = this.pts;
    this.pts = [];
    if (t === 'leader') return this.addLeader(ps);
    const d = makeShape(t, ps);
    if (!d) { this.draw(); return App.toast('Bu noktalarla çizilemedi'); }
    this.addShape(d, false);
  }

  finishPline(closed) {
    if (this.pts.length < 2) return;
    this.history.push();
    const pts = this.pts;
    this.pts = [];
    this.addShape({ t: 'pline', pts, closed }, false);
  }

  /* Araç değişirken yarım kalan çoklu çizgi kaydedilir, diğer yarım işler bırakılır. */
  finishPending() {
    if (this.mode === 'draw' && this.dtype === 'pline' && this.pts.length > 1) this.finishPline(false);
    this.pts = [];
    this.angFirst = this.eFirst = this.eOff = this.eBound = this.eSel = this.pend = null;
  }

  async addText(p) {
    const str = await App.ask('Yazı');
    if (!str) return;
    this.addShape({ t: 'text', p, str, h: 14 / this.s });
  }

  async addLeader(ps) {
    const str = await App.ask('Ok yazısı (boş bırakabilirsin)');
    this.addShape({ t: 'leader', pts: ps, str: str || '', h: 14 / this.s }, false);
  }

  finishFree(d) {
    if (d.kind === 'cloud') {
      const [x0, y0] = this.toScreen(...d.a);
      const [x1, y1] = this.toScreen(...d.b);
      if (Math.abs(x1 - x0) > 12 && Math.abs(y1 - y0) > 12) return this.addShape({ t: 'cloud', pts: [d.a, d.b], bump: 9 / this.s });
      return this.draw();
    }
    if (d.pts.length < 2 || polyLen(d.pts) * this.s < 10) return this.draw();
    const shape = this.dtype === 'smart' ? recognize(d.pts, 6 / this.s) : { t: 'sketch', pts: rdp(d.pts, 1.5 / this.s) };
    if (!shape) return this.draw();
    this.addShape(shape);
  }

  /* Kendi çizdiğin çizgiyi dokunulan noktadan ikiye ayırır. */
  breakAt(X, Y) {
    const w = this.toWorld(X, Y);
    const r = 18 / this.s;
    for (let k = this.draws.length - 1; k >= 0; k--) {
      const d = this.draws[k];
      if (!['line', 'pline', 'sketch', 'rect'].includes(d.t)) continue;
      const g = shapeGeom(d).polys[0];
      const closed = g.closed;
      const q = closed ? [...g.pts, g.pts[0]] : g.pts;
      for (let i = 1; i < q.length; i++) {
        const f = projSeg(w, q[i - 1], q[i]);
        if (f.d > r) continue;
        this.history.push();
        const t = d.t === 'sketch' ? 'sketch' : 'pline';
        const part = (pts) => ({ t: pts.length === 2 && t === 'pline' ? 'line' : t, pts, ...(t === 'pline' && pts.length > 2 ? { closed: false } : {}), col: d.col });
        const parts = closed
          ? [part([f.q, ...q.slice(i, -1), ...q.slice(0, i), f.q])]
          : [part([...q.slice(0, i), f.q]), part([f.q, ...q.slice(i)])];
        this.draws.splice(k, 1, ...parts);
        this.saveDraws();
        return App.toast(closed ? 'Kapalı şekil bu noktadan açıldı' : 'İkiye ayrıldı; parçayı Sil ile silebilirsin');
      }
    }
    App.toast('Bölünecek kendi çizgin yok. Yalnız uygulamada çizdiklerin bölünür.');
  }

  /* Dokunulan noktayı çevreleyen en küçük kapalı alanı tarar. */
  hatchAt(X, Y) {
    const w = this.toWorld(X, Y);
    const rings = [];
    for (const d of this.draws) for (const p of shapeGeom(d).polys) if (p.closed) rings.push(p.pts);
    for (const m of this.measures) if (m.kind === 'area') rings.push(m.pts);
    for (const o of this.space.objs) {
      const p = o.pts;
      const n = p.length;
      if (n < 8 || !this.visible(o.layer) || Math.hypot(p[0] - p[n - 2], p[1] - p[n - 1]) > 1e-6 * (o.len || 1)) continue;
      const ring = [];
      for (let i = 0; i < n - 2; i += 2) ring.push([p[i], p[i + 1]]);
      rings.push(ring);
    }
    const inside = rings.filter((rg) => inPoly(rg, w[0], w[1])).sort((a, b) => polyArea(a) - polyArea(b));
    if (!inside.length) return App.toast('Burada kapalı alan yok. Önce çoklu çizgi ya da dikdörtgenle kapat.');
    this.addShape({ t: 'hatch', ring: inside[0], sp: 10 / this.s });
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

  /* Dünya birimi ↔ gösterilen birim (ölçek tanıtılınca 1 dünya birimi herhangi bir değer olabilir) */
  get dispMm() { return DISP_MM[this.unit] || this.dwg.unitMm; }
  wLen(v) { return (v * this.dispMm) / this.dwg.unitMm; }

  lenText(w) {
    const d = (w * this.dwg.unitMm) / this.dispMm;
    const extra = this.unit === 'mm' && d >= 1000 ? ` (${fmtNum(d / 1000)} m)` : this.unit === 'cm' && d >= 100 ? ` (${fmtNum(d / 100)} m)` : '';
    return `${fmtNum(d)} ${this.unit}${extra}`;
  }

  areaText(pts) {
    const per = pts.reduce((s, q, i) => s + Math.hypot(q[0] - pts[(i + 1) % pts.length][0], q[1] - pts[(i + 1) % pts.length][1]), 0);
    return `${fmtNum((polyArea(pts) * this.dwg.unitMm ** 2) / 1e6)} m²  •  Ç ${fmtNum((per * this.dwg.unitMm) / 1000)} m`;
  }

  saveDraws() { DwgStore.set(this.keys.draws, this.draws); this.draw(); }

  saveAll() {
    DwgStore.set(this.keys.measures, this.measures);
    this.saveDraws();
  }

  get mfmt() { return { len: (d) => this.lenText(d), area: (p) => this.areaText(p) }; }

  /* Ekrandaki (X,Y) nesneye değiyor mu? */
  hits(geom, X, Y) {
    const S = (p) => this.toScreen(...p);
    const near = (pts, closed) => {
      const q = pts.map(S);
      if (closed) q.push(q[0]);
      return q.some((a, i) => i && segDist(X, Y, ...q[i - 1], ...a) < 18);
    };
    return geom.polys.some((p) => near(p.pts, p.closed))
      || (geom.fill && inPoly(geom.fill.map(S), X, Y))
      || (geom.hatch && inPoly(geom.polys[0].pts.map(S), X, Y))
      || (geom.texts || []).some((t) => Math.hypot(...S(t.p).map((v, i) => v - [X, Y][i])) < 30);
  }

  drawAt(X, Y) {
    for (let i = this.draws.length - 1; i >= 0; i--) if (this.hits(shapeGeom(this.draws[i]), X, Y)) return i;
    return -1;
  }

  /* Dokunulan yerdeki çizimi ya da ölçüyü siler. */
  erase(X, Y) {
    const d = this.drawAt(X, Y);
    if (d >= 0) { this.history.push(); this.draws.splice(d, 1); this.saveDraws(); return App.toast('Silindi'); }
    for (let i = this.measures.length - 1; i >= 0; i--) {
      if (this.hits(measureGeom(this.measures[i], this.mfmt), X, Y) || this.labelAt(X, Y) === this.measures[i]) {
        this.history.push();
        this.measures.splice(i, 1);
        this.saveMeasures();
        return App.toast('Ölçü silindi');
      }
    }
    App.toast('Burada silinecek ölçü ya da çizim yok');
  }

  /* ---------- nesne bilgisi ---------- */

  /* Seçilen nesnenin bilgisi alttaki kartta gösterilir; ekran kilitlenmez, gezinme sürer. */
  info(X, Y) {
    const lm = this.labelAt(X, Y);
    if (lm) return this.sumToggle(lm);
    this.sumSel = null;
    const di = this.space === this.dwg.model ? this.drawAt(X, Y) : -1;
    if (di >= 0) return this.drawInfo(this.draws[di]);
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
    this.card(rows, o ? [
      ['eye-off', 'Katmanı gizle', () => { if (layer) layer.on = false; this.closeCard(); }],
      ['report-analytics', 'Katman metrajı', () => this.metrajUi(o.layer)],
    ] : []);
  }

  /* Kendi çizdiğin nesne: bilgisi, noktaları sürüklenebilir, taşınabilir, silinebilir. */
  drawInfo(d) {
    const g = shapeGeom(d);
    const rows = [['Tür', SHAPE_NAME[d.t]]];
    const p = g.polys[0];
    if (d.t === 'circle') rows.push(['Çap', this.lenText(2 * d.r)]);
    if (p && p.closed) rows.push(['Alan', this.areaText(p.pts)]);
    else if (p) rows.push(['Uzunluk', this.lenText(polyLen(p.pts))]);
    if (d.str) rows.push(['Yazı', d.str]);
    this.closeCard(false);
    this.selD = d;
    this.draw();
    this.card(rows, [
      ['arrows-move', 'Taşı', () => {
        this.moving = d;
        this.closeCard();
        App.hint('dwgtasi', 'Parmağını sürükle; çizim parmağınla birlikte gelir');
      }],
      ['trash', 'Sil', () => {
        this.history.push();
        this.draws.splice(this.draws.indexOf(d), 1);
        this.closeCard();
        this.saveDraws();
      }],
    ]);
    if (handlesOf(d).length) App.hint('dwgnokta', 'Köşe noktalarını sürükleyerek düzeltebilirsin');
  }

  /* Bilgiler çizimin üstünde, düğmeler (Kapat dahil) altta: başparmak yetişsin, seçilen nesne ortada görünsün. */
  card(rows, actions) {
    this.closeCard(false);
    const top = el('div', { class: 'info-card' }, el('div', { class: 'kv' }, ...rows.map(([k, v]) => el('div', {}, el('b', { text: k }), el('span', { text: v })))));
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
    this.selD = null;
    if (redraw) { this.sumSel = null; this.draw(); }
  }

  /* ---------- DXF ---------- */

  async exportDxf() {
    if (!this.draws.length && !this.measures.length) return App.toast('Bu dosyada çizim ya da ölçü yok');
    const r = this.measures.length ? await App.choose('DXF\'e neler girsin?', [
      { icon: 'pencil', text: 'Yalnız çizdiklerim', value: 'd' },
      { icon: 'ruler-measure', text: 'Çizdiklerim ve ölçüler', value: 'dm' },
    ]) : 'd';
    if (!r) return;
    const dxf = toDxf(this.draws, r === 'dm' ? this.measures : [], this.mfmt, 14 / this.s);
    App.exportFile(baseName(App.info.name) + '_cizim.dxf', 'application/dxf', new TextEncoder().encode(dxf));
    App.hint('dxf', 'AutoCAD\'de orijinal çizimin içine INSERT ile 0,0 noktasına, ölçek 1 olarak ekle; tam yerine oturur.');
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
    const O = onlyLayer ? [] : this.measures.map((ms, i) => [`${i + 1}. ${MEASURE_NAME[ms.kind]}`, measureGeom(ms, this.mfmt).label]);
    const table = (head, rows) => el('table', { class: 'mt' }, el('tr', {}, ...head.map((h) => el('th', { text: h }))),
      ...rows.map((r) => el('tr', {}, ...r.map((c, i) => el('td', { text: c, class: i ? 'num' : '' })))));
    const body = el('div', { class: 'metraj' },
      el('label', { text: onlyLayer ? `"${onlyLayer}" katmanı` : 'Açık katmanlar (kapattıklarını saymaz)' }),
      el('h3', { text: 'Uzunluklar' }),
      table(['Katman', 'Uzunluk (m)', 'Nesne'], L.map(([n, a]) => [n, fmtNum(a.m), String(a.n)])),
      el('h3', { text: 'Bloklar' }),
      B.length ? table(['Blok', 'Adet'], B.map(([n, c]) => [n, String(c)])) : el('p', { class: 'hint', text: 'Blok yok' }),
      ...(O.length ? [el('h3', { text: 'Ölçülerim' }), table(['Ölçü', 'Değer'], O)] : []));
    if (this.unit === 'birim') {
      body.prepend(el('p', { class: 'hint', text: 'Çizim birimi dosyada yok; 1 birim = 1 mm kabul edildi. Değiştirmek için: Diğer → Çizim birimi.' }));
    }
    if ((await App.modal(body, [{ text: 'Kapat', value: null }, { text: 'Excel\'e aktar', value: 'xls', primary: true }])) !== 'xls') return;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Katman', 'Uzunluk (m)', 'Nesne sayısı'], ...L.map(([n, a]) => [n, Math.round(a.m * 100) / 100, a.n])]), 'Uzunluklar');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Blok', 'Adet'], ...B]), 'Bloklar');
    if (O.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Ölçü', 'Değer'], ...O]), 'Ölçüler');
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
    if (!arguments.length) this.updateBar();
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

  /* Kendi çizimin: çizgiler, ok uçları, tarama, yazılar */
  paintShape(g, d, S, selected) {
    const geom = shapeGeom(d);
    const col = this.ink(d.col);
    g.strokeStyle = col;
    g.fillStyle = col;
    g.lineWidth = selected ? 3.5 : 2;
    for (const p of geom.polys) {
      g.beginPath();
      p.pts.forEach((q, i) => { const [x, y] = S(q); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      if (p.closed) g.closePath();
      g.stroke();
    }
    if (geom.hatch) {
      g.lineWidth = 1;
      g.beginPath();
      for (const [a, b] of geom.hatch) { g.moveTo(...S(a)); g.lineTo(...S(b)); }
      g.stroke();
    }
    for (const [tip, from] of geom.heads) {
      const [tx, ty] = S(tip);
      const [fx, fy] = S(from);
      const a = Math.atan2(fy - ty, fx - tx);
      g.beginPath();
      g.moveTo(tx, ty);
      g.lineTo(tx + 14 * Math.cos(a - 0.35), ty + 14 * Math.sin(a - 0.35));
      g.lineTo(tx + 14 * Math.cos(a + 0.35), ty + 14 * Math.sin(a + 0.35));
      g.closePath();
      g.fill();
    }
    for (const t of geom.texts) {
      const h = Math.max(6, t.h * this.s);
      const [x, y] = S(t.p);
      g.font = `${h}px DejaVu, sans-serif`;
      g.textBaseline = 'middle';
      g.textAlign = t.side < 0 ? 'right' : 'left';
      g.fillText(t.str, x + t.side * (d.t === 'leader' ? 4 : 0), y);
      g.textAlign = 'left';
    }
    if (selected) for (const h of handlesOf(d)) dotAt(g, S(h.get()), 8, col);
  }

  /* Ölçü: çizgiler, alan dolgusu, açı yayı, noktalar ve etiket */
  paintMeasure(g, ms, S) {
    const geom = measureGeom(ms, this.mfmt);
    const col = ms.kind === 'area' ? AREA_COL : LEN_COL;
    const sel = ms === this.selM;
    g.strokeStyle = col;
    g.lineWidth = 2;
    if (geom.fill) {
      g.fillStyle = col + '33';
      g.beginPath();
      geom.fill.forEach((q, i) => { const [x, y] = S(q); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.closePath();
      g.fill();
    }
    for (const p of geom.polys) {
      g.setLineDash(p.dash ? [5, 4] : []);
      g.beginPath();
      p.pts.forEach((q, i) => { const [x, y] = S(q); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      if (p.closed) g.closePath();
      g.stroke();
    }
    g.setLineDash([]);
    let at = S(geom.at);
    if (geom.ang) {
      const [cx, cy] = S(geom.ang.c);
      // Ekranda y aşağı: açılar ters işaretli
      g.beginPath();
      g.arc(cx, cy, 30, -geom.ang.from, -(geom.ang.from + geom.ang.sweep), true);
      g.stroke();
      const mid = geom.ang.from + geom.ang.sweep / 2;
      at = [cx + 52 * Math.cos(mid), cy - 52 * Math.sin(mid)];
    }
    if (ms.kind === 'lin') {
      // Etiket ölçü çizgisini kapatmasın: yataysa üstüne, düşeyse yanına
      const [p, q] = geom.polys[0].pts.map(S);
      g.font = 'bold 13px DejaVu, sans-serif';
      if (Math.abs(q[0] - p[0]) >= Math.abs(q[1] - p[1])) at = [at[0], at[1] - 16];
      else at = [at[0] + g.measureText(geom.label).width / 2 + 12, at[1]];
    }
    if (geom.center) dotAt(g, S(geom.center), 3, col);
    const hs = handlesOf(ms);
    for (const h of hs) dotAt(g, S(h.get()), sel ? 9 : 3, col, sel);
    if (!hs.length && ms.kind !== 'ang') for (const p of geom.polys) { dotAt(g, S(p.pts[0]), 3, col); dotAt(g, S(p.pts[p.pts.length - 1]), 3, col); }
    this.labels.push({ m: ms, ...label(g, geom.label, at[0], at[1], sel || this.sumSel?.has(ms), col) });
  }

  /* Ölçüler, çizimler, seçili nesne, yarım kalan işin önizlemesi, arama işareti */
  drawOverlay(g, m, dpr) {
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const S = (p) => ap(m, p[0], p[1]);
    this.labels = [];
    if (this.space === this.dwg.model) {
      for (const d of this.draws) this.paintShape(g, d, S, d === this.selD || d === this.moving);
      for (const ms of this.measures) this.paintMeasure(g, ms, S);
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
    if (this.angFirst) {
      g.strokeStyle = LEN_COL;
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(...S(this.angFirst.a));
      g.lineTo(...S(this.angFirst.b));
      g.stroke();
    }
    this.drawEditMarks(g, S);
    this.drawPending(g, S);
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

  /* Yarım kalan ölçü/çizim: konan noktalar + büyüteçteki noktaya kadar önizleme */
  drawPending(g, S) {
    if (this.preview) {
      const p = this.preview;
      const shape = p.kind === 'cloud' ? { t: 'cloud', pts: [p.a, p.b], bump: 9 / this.s } : { t: 'sketch', pts: p.pts };
      this.paintShape(g, { ...shape, col: this.dcol }, S, false);
    }
    if (!this.pts.length) return;
    const cand = this.loupe ? this.nextPoint(...this.loupe, false) : null;
    const pts = cand ? [...this.pts, cand] : this.pts;
    const col = this.mode === 'draw' ? this.ink(this.dcol) : this.mode === 'area' ? AREA_COL : LEN_COL;
    const shape = this.mode === 'draw' && makeShape(this.dtype, pts);
    g.globalAlpha = 0.85;
    if (shape) this.paintShape(g, { ...shape, col: this.dcol }, S, false);
    else if (this.mode === 'measure' && this.mtype === 'arc3' && pts.length === 3 && arc3Pts(...pts)) {
      this.paintMeasure(g, { kind: 'arc3', pts }, S);
    } else {
      g.strokeStyle = col;
      g.lineWidth = 2;
      g.beginPath();
      pts.forEach((q, i) => { const [x, y] = S(q); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.stroke();
    }
    g.globalAlpha = 1;
    for (const q of this.pts) dotAt(g, S(q), 5, col);
  }

  /* Parmağın altını 4 kat büyütüp parmağın üstünde gösterir; yakalanan nokta yeşil işaret:
     halka = uç/köşe/orta/merkez, çarpı = kesişim, dik açı = dik yakalama, kum saati = çizgi üstü. */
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
    const lm = [s, 0, 0, -s, R - wx * s, R + wy * s];
    this.drawSpace(lg, this.space, lm, dpr, 2 * R, 2 * R);
    lg.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.space === this.dwg.model) {
      const LS = (p) => ap(lm, p[0], p[1]);
      for (const d of this.draws) this.paintShape(lg, d, LS, false);
    }
    lg.strokeStyle = '#ffb300';
    lg.lineWidth = 1;
    lg.beginPath();
    lg.moveTo(R - 12, R); lg.lineTo(R + 12, R); lg.moveTo(R, R - 12); lg.lineTo(R, R + 12);
    lg.stroke();
    const sn = this.snapInfo(X, Y);
    if (sn.kind) {
      const px = R + (sn.p[0] - wx) * s;
      const py = R - (sn.p[1] - wy) * s;
      lg.strokeStyle = '#00e676';
      lg.lineWidth = 2;
      lg.beginPath();
      if (sn.kind === 'end') lg.arc(px, py, 7, 0, 7);
      else if (sn.kind === 'int') { lg.moveTo(px - 7, py - 7); lg.lineTo(px + 7, py + 7); lg.moveTo(px + 7, py - 7); lg.lineTo(px - 7, py + 7); }
      else if (sn.kind === 'near') { lg.moveTo(px - 6, py - 7); lg.lineTo(px + 6, py - 7); lg.lineTo(px - 6, py + 7); lg.lineTo(px + 6, py + 7); lg.closePath(); }
      else {
        // Dik açı işareti, yakalanan çizginin yönünde
        const a = -Math.atan2(sn.sg.b[1] - sn.sg.a[1], sn.sg.b[0] - sn.sg.a[0]);
        const u = [Math.cos(a), Math.sin(a)];
        const v = [-u[1], u[0]];
        lg.moveTo(px + u[0] * 10, py + u[1] * 10);
        lg.lineTo(px + u[0] * 10 + v[0] * 10, py + u[1] * 10 + v[1] * 10);
        lg.lineTo(px + v[0] * 10, py + v[1] * 10);
        lg.moveTo(px - u[0] * 14, py - u[1] * 14);
        lg.lineTo(px + u[0] * 14, py + u[1] * 14);
      }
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

/* Nokta işareti (seçiliyse beyaz kenarlı) */
function dotAt(g, [x, y], r, col, ring) {
  g.beginPath();
  g.arc(x, y, r, 0, 7);
  g.fillStyle = col;
  g.fill();
  if (ring) { g.strokeStyle = '#ffffff'; g.lineWidth = 2; g.stroke(); }
}

/* Okunaklı etiket: koyu kutu içinde ölçü renginde yazı (seçiliyse dolu). Kutunun ekran alanını döndürür. */
function label(g, text, x, y, selected, col = '#ffffff') {
  g.font = 'bold 13px DejaVu, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const w = g.measureText(text).width + 12;
  g.fillStyle = selected ? col : '#000000cc';
  g.fillRect(x - w / 2, y - 11, w, 22);
  g.fillStyle = selected ? '#000000' : '#ffffff';
  g.fillText(text, x, y);
  g.textAlign = 'left';
  return { x0: x - w / 2 - 6, x1: x + w / 2 + 6, y0: y - 17, y1: y + 17 };
}
