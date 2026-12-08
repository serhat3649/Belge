/* DWG / DXF görüntüleyici: libredwg (WebAssembly) ile okur, kanvasa çizer.
   Kaydırma, yakınlaştırma, katman açma/kapama, uzunluk ölçme, görünümü PDF yapma. */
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
  async open(bytes, info) {
    const lib = await this.loadLib();
    const W = window['libredwg-web'];
    const dxf = /\.dxf$/i.test(info.name);
    const dwg = lib.dwg_read_data(bytes, dxf ? W.Dwg_File_Type.DXF : W.Dwg_File_Type.DWG);
    if (!dwg) throw new Error('Çizim okunamadı');
    let db;
    try { db = lib.convert(dwg); } finally { lib.dwg_free(dwg); }
    const ed = new DwgViewer(bytes, info, db);
    ed.mount();
    return ed;
  },
};

/* ---------- renkler ---------- */

/* AutoCAD renk indeksi (ACI) → #rrggbb */
function aciColor(i) {
  const fixed = { 1: '#ff0000', 2: '#ffff00', 3: '#00ff00', 4: '#00ffff', 5: '#0000ff', 6: '#ff00ff', 7: '#ffffff', 8: '#808080', 9: '#c0c0c0' };
  if (fixed[i]) return fixed[i];
  if (i >= 250) return '#' + [51, 91, 132, 173, 214, 255][i - 250].toString(16).padStart(2, '0').repeat(3);
  if (i < 10) return '#ffffff';
  const h = Math.floor((i - 10) / 10) * 15;
  const j = (i - 10) % 10;
  const v = [1, 1, 0.8, 0.8, 0.6, 0.6, 0.5, 0.5, 0.3, 0.3][j];
  const s = j % 2 ? 0.5 : 1;
  const f = (n) => { const k = (n + h / 60) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))); };
  return '#' + [f(5), f(3), f(1)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const trueColor = (c) => '#' + (c & 0xffffff).toString(16).padStart(6, '0');

/* ---------- 2B dönüşüm matrisi [a,b,c,d,e,f]: x' = a x + c y + e, y' = b x + d y + f ---------- */

const I = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const tr = (x, y) => [1, 0, 0, 1, x, y];
const rot = (a) => [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
const scl = (x, y) => [x, 0, 0, y, 0, 0];
const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const MIRROR = scl(-1, 1);   // OCS'de z=-1 (aynalanmış) nesneler

/* ---------- eğri parçalama ---------- */

function arcPts(cx, cy, r, a0, a1, ccw = true) {
  if (!ccw) [a0, a1] = [a1, a0];
  let sweep = a1 - a0;
  while (sweep <= 0) sweep += Math.PI * 2;
  const n = Math.max(8, Math.ceil(sweep / (Math.PI / 32)));
  const out = [];
  for (let i = 0; i <= n; i++) { const a = a0 + (sweep * i) / n; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  return ccw ? out : out.reverse();
}

function ellipsePts(cx, cy, mx, my, ratio, t0 = 0, t1 = Math.PI * 2) {
  let sweep = t1 - t0;
  while (sweep <= 0) sweep += Math.PI * 2;
  const n = Math.max(16, Math.ceil(sweep / (Math.PI / 32)));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = t0 + (sweep * i) / n;
    const c = Math.cos(t);
    const s = Math.sin(t) * ratio;
    out.push([cx + mx * c - my * s, cy + my * c + mx * s]);
  }
  return out;
}

/* Çıkıntılı (bulge) çoklu çizgi köşeleri → nokta listesi */
function bulgePts(verts, closed) {
  const out = [];
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const p = verts[i];
    out.push([p.x, p.y]);
    if (i === n - 1 && !closed) break;
    const q = verts[(i + 1) % n];
    const b = p.bulge || 0;
    if (Math.abs(b) > 1e-9) {
      const th = 4 * Math.atan(b);
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d < 1e-12) continue;
      const r = d / (2 * Math.sin(th / 2));
      const h = r * Math.cos(th / 2);
      const cx = (p.x + q.x) / 2 - (h * dy) / d;
      const cy = (p.y + q.y) / 2 + (h * dx) / d;
      const a0 = Math.atan2(p.y - cy, p.x - cx);
      const seg = Math.max(4, Math.ceil(Math.abs(th) / (Math.PI / 32)));
      for (let k = 1; k < seg; k++) {
        const a = a0 + (th * k) / seg;
        out.push([cx + Math.abs(r) * Math.cos(a), cy + Math.abs(r) * Math.sin(a)]);
      }
    }
  }
  if (closed && out.length) out.push(out[0]);
  return out;
}

/* B-spline (de Boor); ağırlık varsa rasyonel. */
function splinePts(deg, knots, ctrl, weights) {
  const n = ctrl.length;
  if (!knots || knots.length !== n + deg + 1) return ctrl.map((p) => [p.x, p.y]);
  const w = weights && weights.length === n ? weights : null;
  const lo = knots[deg];
  const hi = knots[n];
  const steps = Math.max(20, n * 8);
  const out = [];
  for (let s = 0; s <= steps; s++) {
    const t = lo + ((hi - lo) * s) / steps;
    let k = deg;
    while (k < n - 1 && t >= knots[k + 1]) k++;
    const d = [];
    for (let j = 0; j <= deg; j++) {
      const p = ctrl[k - deg + j];
      const wj = w ? w[k - deg + j] : 1;
      d.push([p.x * wj, p.y * wj, wj]);
    }
    for (let r = 1; r <= deg; r++) {
      for (let j = deg; j >= r; j--) {
        const i = k - deg + j;
        const den = knots[i + deg + 1 - r] - knots[i];
        const a = den ? (t - knots[i]) / den : 0;
        for (let c = 0; c < 3; c++) d[j][c] = (1 - a) * d[j - 1][c] + a * d[j][c];
      }
    }
    out.push([d[deg][0] / d[deg][2], d[deg][1] / d[deg][2]]);
  }
  return out;
}

/* Uydurma noktalarından geçen yumuşak eğri (Catmull-Rom). */
function fitPts(pts) {
  if (pts.length < 3) return pts.map((p) => [p.x, p.y]);
  const P = pts.map((p) => [p.x, p.y]);
  const out = [];
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[Math.max(0, i - 1)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(P.length - 1, i + 2)];
    for (let k = 0; k < 10; k++) {
      const t = k / 10, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((c) => 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t3)));
    }
  }
  out.push(P[P.length - 1]);
  return out;
}

/* MTEXT/TEXT biçim kodlarını temizler. */
function cleanText(s) {
  return String(s || '')
    .replace(/\\P/g, '\n').replace(/\\~/g, ' ')
    .replace(/\\S([^;]*?)[\^#/]([^;]*);/g, '$1/$2')
    .replace(/\\[ACcFfHhQqTtWwp][^;]*;/g, '')
    .replace(/\\[LlOoKkNX]/g, '')
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/(?<!\\)[{}]/g, '').replace(/\\([\\{}])/g, '$1')
    .replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%%/g, '%').replace(/%%[uUoO]/g, '');
}

/* ---------- görüntüleyici ---------- */

class DwgViewer {
  constructor(bytes, info, db) {
    this.bytes = bytes;
    this.mime = /\.dxf$/i.test(info.name) ? 'image/vnd.dxf' : 'image/vnd.dwg';
    this.readOnly = true;
    this.dirty = false;
    this.dark = true;
    this.measure = null;     // null = kapalı, [] = ölçüm noktaları
    this.units = { 1: 'inç', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' }[db.header.INSUNITS] || 'birim';
    this.compile(db);
  }

  /* Çizim veritabanını katman+renk gruplarına (Path2D) ve yazılara çevirir. */
  compile(db) {
    this.layers = new Map();
    for (const l of db.tables.LAYER.entries) {
      this.layers.set(l.name, { name: l.name, on: !l.off && !l.frozen, color: l.colorIndex > 0 && l.colorIndex < 256 ? aciColor(l.colorIndex) : trueColor(l.color ?? 0xffffff) });
    }
    this.blocks = new Map();
    this.blocksByHandle = new Map();
    for (const b of db.tables.BLOCK_RECORD.entries) { this.blocks.set(b.name, b); this.blocksByHandle.set(b.handle, b); }
    const ms = [...this.blocks.values()].find((b) => /^\*model_space$/i.test(b.name));
    const msHandle = ms ? ms.handle : null;

    this.groups = new Map();
    this.texts = [];
    this.snaps = [];
    this.box = [Infinity, Infinity, -Infinity, -Infinity];
    const top = db.entities.filter((e) => !msHandle || e.ownerBlockRecordSoftId === msHandle);
    for (const e of top) {
      try { this.emit(e, I, { layer: '0', color: '#ffffff' }, 0); } catch (err) { console.warn(e.type, err); }
    }
    if (!isFinite(this.box[0])) this.box = [0, 0, 100, 100];
    this.buildSnapIndex();
  }

  layerOf(e, inh) { return !e.layer || e.layer === '0' ? inh.layer : e.layer; }

  colorOf(e, inh, layer) {
    const ci = e.colorIndex;
    if (ci === 0) return inh.color;
    if (ci > 0 && ci < 256) return aciColor(ci);
    if (ci === 256 || ci === undefined) {
      if (e.color != null && ci === undefined) return trueColor(e.color);
      return this.layers.get(layer)?.color || '#ffffff';
    }
    return e.color != null ? trueColor(e.color) : '#ffffff';
  }

  group(layer, color) {
    const k = layer + '|' + color;
    let g = this.groups.get(k);
    if (!g) { g = { layer, color, line: new Path2D(), fill: new Path2D(), soft: new Path2D(), hasFill: false, hasSoft: false }; this.groups.set(k, g); }
    return g;
  }

  grow(x, y) {
    const b = this.box;
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
  }

  line(g, m, pts, snapAll) {
    if (pts.length < 2) return;
    pts.forEach(([x, y], i) => {
      const [X, Y] = ap(m, x, y);
      if (!isFinite(X) || !isFinite(Y)) return;
      if (i) g.line.lineTo(X, Y); else g.line.moveTo(X, Y);
      this.grow(X, Y);
      if (snapAll || i === 0 || i === pts.length - 1) this.snaps.push(X, Y);
    });
  }

  area(g, m, rings, soft) {
    const path = soft ? g.soft : g.fill;
    for (const r of rings) {
      r.forEach(([x, y], i) => { const [X, Y] = ap(m, x, y); if (i) path.lineTo(X, Y); else path.moveTo(X, Y); this.grow(X, Y); });
      path.closePath();
    }
    if (soft) g.hasSoft = true; else g.hasFill = true;
  }

  text(m, layer, color, str, x, y, h, angle, opts = {}) {
    str = cleanText(str);
    if (!str.trim() || !(h > 0)) return;
    const [X, Y] = ap(m, x, y);
    const [dx, dy] = [m[0] * Math.cos(angle) + m[2] * Math.sin(angle), m[1] * Math.cos(angle) + m[3] * Math.sin(angle)];
    const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    this.texts.push({ layer, color, str: str.split('\n'), x: X, y: Y, h: h * k, rot: Math.atan2(dy, dx), wf: opts.wf || 1, ha: opts.ha || 'left', va: opts.va || 'alphabetic', ls: opts.ls || 1.667 });
    this.grow(X, Y);
  }

  emit(e, m, inh, depth) {
    if (depth > 20 || e.isVisible === false) return;
    const layer = this.layerOf(e, inh);
    const color = this.colorOf(e, inh, layer);
    const g = () => this.group(layer, color);
    const ocs = e.extrusionDirection && e.extrusionDirection.z < 0 ? mul(m, MIRROR) : m;
    const P = (p) => [p.x, p.y];

    switch (e.type) {
      case 'LINE': this.line(g(), m, [P(e.startPoint), P(e.endPoint)]); break;
      case 'CIRCLE': this.line(g(), ocs, arcPts(e.center.x, e.center.y, e.radius, 0, Math.PI * 2)); break;
      case 'ARC': this.line(g(), ocs, arcPts(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle)); break;
      case 'ELLIPSE': this.line(g(), m, ellipsePts(e.center.x, e.center.y, e.majorAxisEndPoint.x, e.majorAxisEndPoint.y, e.axisRatio, e.startAngle, e.endAngle)); break;
      case 'LWPOLYLINE': this.line(g(), ocs, bulgePts(e.vertices, (e.flag & 1) === 1), true); break;
      case 'POLYLINE2D': {
        let v = e.vertices || [];
        if (v.some((p) => p.flag & 8)) v = v.filter((p) => p.flag & 8); else v = v.filter((p) => !(p.flag & 16));
        this.line(g(), ocs, bulgePts(v, (e.flag & 1) === 1), true);
        break;
      }
      case 'POLYLINE3D': {
        const v = (e.vertices || []).map(P);
        if (e.flag & 1 && v.length) v.push(v[0]);
        this.line(g(), m, v, true);
        break;
      }
      case 'SPLINE':
        this.line(g(), m, e.controlPoints?.length ? splinePts(e.degree, e.knots, e.controlPoints, e.weights) : fitPts(e.fitPoints || []));
        break;
      case 'POINT': {
        const [x, y] = P(e.position);
        this.snaps.push(...ap(m, x, y));
        this.grow(...ap(m, x, y));
        break;
      }
      case 'SOLID': case 'TRACE':
        this.area(g(), ocs, [[P(e.corner1), P(e.corner2), P(e.corner4 || e.corner3), P(e.corner3)]]);
        break;
      case '3DFACE': this.line(g(), m, [P(e.corner1), P(e.corner2), P(e.corner3), P(e.corner4), P(e.corner1)]); break;
      case 'LEADER': this.line(g(), m, (e.vertices || []).map(P)); break;
      case 'MLINE': this.line(g(), m, (e.vertices || []).map((v) => P(v.vertex))); break;
      case 'HATCH': {
        const rings = (e.boundaryPaths || []).map((bp) => this.hatchRing(bp)).filter((r) => r.length > 2);
        if (rings.length) this.area(g(), ocs, rings, !e.solidFill);
        break;
      }
      case 'TEXT': case 'ATTRIB': {
        const tx = e.type === 'ATTRIB' ? e.text : e;
        if (!tx || (e.flags & 1)) break;   // gizli öznitelik
        const aligned = (tx.halign || tx.valign) && tx.endPoint && (tx.endPoint.x || tx.endPoint.y);
        const pos = aligned ? tx.endPoint : tx.startPoint;
        const ha = ['left', 'center', 'right', 'left', 'center', 'left'][tx.halign] || 'left';
        const va = tx.halign === 4 ? 'middle' : ['alphabetic', 'bottom', 'middle', 'top'][tx.valign] || 'alphabetic';
        this.text(ocs, layer, color, tx.text, pos.x, pos.y, tx.textHeight, tx.rotation || 0, { wf: tx.xScale || 1, ha, va });
        break;
      }
      case 'MTEXT': {
        const ap9 = e.attachmentPoint || 1;
        const ha = ['left', 'center', 'right'][(ap9 - 1) % 3];
        const va = ['top', 'middle', 'bottom'][Math.floor((ap9 - 1) / 3)];
        const ang = e.direction && (e.direction.x || e.direction.y) ? Math.atan2(e.direction.y, e.direction.x) : e.rotation || 0;
        this.text(m, layer, color, e.text, e.insertionPoint.x, e.insertionPoint.y, e.textHeight, ang, { ha, va: 'mtext-' + va, ls: 1.667 * (e.lineSpacing || 1) });
        break;
      }
      case 'INSERT': {
        const b = this.blocks.get(e.name);
        if (b && b.entities) {
          const base = b.basePoint || { x: 0, y: 0 };
          const ip = e.insertionPoint;
          const inner = { layer, color };
          for (let r = 0; r < Math.max(1, e.rowCount || 1); r++) {
            for (let c = 0; c < Math.max(1, e.columnCount || 1); c++) {
              const bm = [tr(ip.x, ip.y), rot(e.rotation || 0), tr(c * (e.columnSpacing || 0), r * (e.rowSpacing || 0)), scl(e.xScale || 1, e.yScale || 1), tr(-base.x, -base.y)]
                .reduce(mul, ocs);
              for (const be of b.entities) if (be.type !== 'ATTDEF') this.emit(be, bm, inner, depth + 1);
            }
          }
        }
        for (const a of e.attribs || []) this.emit(a, m, { layer, color }, depth + 1);
        break;
      }
      case 'DIMENSION': {
        const b = this.blocks.get(e.name);
        if (b && b.entities) for (const be of b.entities) this.emit(be, m, { layer, color }, depth + 1);
        break;
      }
      case 'ACAD_TABLE': {
        const b = this.blocksByHandle.get(e.blockRecordHandle);
        const d = e.directionVector || { x: 1, y: 0 };
        const bm = mul(mul(m, tr(e.startPoint.x, e.startPoint.y)), rot(Math.atan2(d.y, d.x)));
        if (b && b.entities) for (const be of b.entities) this.emit(be, bm, { layer, color }, depth + 1);
        break;
      }
      default: break;   // XLINE, RAY, VIEWPORT, 3DSOLID, REGION, IMAGE, WIPEOUT… çizilmez
    }
  }

  hatchRing(bp) {
    if (bp.vertices) return bulgePts(bp.vertices, true);
    const out = [];
    for (const ed of bp.edges || []) {
      let pts = [];
      if (ed.type === 1) pts = [[ed.start.x, ed.start.y], [ed.end.x, ed.end.y]];
      else if (ed.type === 2) pts = arcPts(ed.center.x, ed.center.y, ed.radius, ed.startAngle, ed.endAngle, ed.isCCW !== false);
      else if (ed.type === 3) pts = ellipsePts(ed.center.x, ed.center.y, ed.end.x, ed.end.y, ed.lengthOfMinorAxis, ed.startAngle, ed.endAngle);
      else if (ed.type === 4) pts = splinePts(ed.degree, ed.knots, ed.controlPoints || [], ed.weights);
      out.push(...pts);
    }
    return out;
  }

  /* Ölçüm için uç noktaları ızgaraya yerleştirir. */
  buildSnapIndex() {
    const [x0, y0, x1, y1] = this.box;
    this.cell = Math.max(x1 - x0, y1 - y0) / 256 || 1;
    this.grid = new Map();
    for (let i = 0; i < this.snaps.length; i += 2) {
      const k = Math.floor(this.snaps[i] / this.cell) + ',' + Math.floor(this.snaps[i + 1] / this.cell);
      let a = this.grid.get(k);
      if (!a) this.grid.set(k, (a = []));
      a.push(i);
    }
  }

  snapNear(x, y, r) {
    let best = null;
    let bd = r;
    const n = Math.ceil(r / this.cell);
    const cx = Math.floor(x / this.cell);
    const cy = Math.floor(y / this.cell);
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
      for (const k of this.grid.get(cx + i + ',' + (cy + j)) || []) {
        const d = Math.hypot(this.snaps[k] - x, this.snaps[k + 1] - y);
        if (d < bd) { bd = d; best = [this.snaps[k], this.snaps[k + 1]]; }
      }
    }
    return best;
  }

  /* ---------- arayüz ---------- */

  mount() {
    App.tool('⤢ Tümü', () => { this.fit(); this.draw(); });
    App.tool('🗂 Katmanlar', () => this.layerUi());
    this.btnMeasure = App.tool('📏 Ölç', () => {
      this.measure = this.measure ? null : [];
      this.btnMeasure.classList.toggle('on', !!this.measure);
      if (this.measure) App.toast('İki noktaya dokun (uç noktalara yapışır)');
      this.draw();
    });
    App.tool('◑ Zemin', () => { this.dark = !this.dark; this.draw(); });
    App.menuItem('Görünümü PDF yap', () => this.exportPdf());
    $('#btnSave').hidden = true;
    $('#menu').querySelector('button').hidden = true;   // "Farklı kaydet" görüntüleyicide gereksiz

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

  fit() {
    const [x0, y0, x1, y1] = this.box;
    this.s = Math.min(this.W / ((x1 - x0) || 1), this.H / ((y1 - y0) || 1)) * 0.92;
    this.tx = this.W / 2 - ((x0 + x1) / 2) * this.s;
    this.ty = this.H / 2 + ((y0 + y1) / 2) * this.s;
  }

  toWorld(X, Y) { return [(X - this.tx) / this.s, (this.ty - Y) / this.s]; }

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
      if (pts.size === 1) moved = 0;
    });
    c.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, pos(e));
      const s = state();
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
      if (!single || moved > 8) return;
      const [X, Y] = pos(e);
      const now = Date.now();
      if (this.measure) return this.measureTap(X, Y);
      if (now - lastTap < 300) { this.zoomAt(X, Y, 2); this.draw(); lastTap = 0; } else lastTap = now;
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => { e.preventDefault(); const [X, Y] = pos(e); this.zoomAt(X, Y, e.deltaY < 0 ? 1.2 : 1 / 1.2); this.schedule(); }, { passive: false });
  }

  measureTap(X, Y) {
    const [wx, wy] = this.toWorld(X, Y);
    const p = this.snapNear(wx, wy, 22 / this.s) || [wx, wy];
    if (this.measure.length >= 2) this.measure = [];
    this.measure.push(p);
    if (this.measure.length === 2) {
      const [[ax, ay], [bx, by]] = this.measure;
      const f = (v) => v.toLocaleString('tr-TR', { maximumFractionDigits: 2 });
      App.toast(`Uzunluk: ${f(Math.hypot(bx - ax, by - ay))} ${this.units}  (ΔX ${f(Math.abs(bx - ax))}, ΔY ${f(Math.abs(by - ay))})`);
    }
    this.draw();
  }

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

  draw(ctx = this.canvas.getContext('2d'), W = this.W, H = this.H, dpr = this.dpr) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.dark ? '#1e2329' : '#ffffff';
    ctx.fillRect(0, 0, W * dpr, H * dpr);
    const s = this.s * dpr;
    ctx.setTransform(s, 0, 0, -s, this.tx * dpr, this.ty * dpr);
    ctx.lineWidth = dpr / s;
    ctx.lineJoin = 'round';
    for (const g of this.groups.values()) {
      if (!this.layers.get(g.layer)?.on && this.layers.has(g.layer)) continue;
      const col = this.ink(g.color);
      if (g.hasSoft) { ctx.globalAlpha = 0.18; ctx.fillStyle = col; ctx.fill(g.soft, 'evenodd'); ctx.globalAlpha = 1; }
      if (g.hasFill) { ctx.fillStyle = col; ctx.fill(g.fill, 'evenodd'); }
      ctx.strokeStyle = col;
      ctx.stroke(g.line);
    }

    // Yazılar ekran koordinatında (okunur boyutta olanlar)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const t of this.texts) {
      if (this.layers.has(t.layer) && !this.layers.get(t.layer).on) continue;
      const h = t.h * this.s;
      if (h < 3) continue;
      const X = t.x * this.s + this.tx;
      const Y = this.ty - t.y * this.s;
      const reach = h * 40;
      if (X < -reach || Y < -reach || X > W + reach || Y > H + reach) continue;
      ctx.save();
      ctx.translate(X, Y);
      ctx.rotate(-t.rot);
      ctx.scale(t.wf, 1);
      ctx.fillStyle = this.ink(t.color);
      ctx.font = `${h}px DejaVu, sans-serif`;
      ctx.textAlign = t.ha;
      const n = t.str.length;
      const lh = h * t.ls;
      let y0 = 0;
      if (t.va.startsWith('mtext-')) {
        ctx.textBaseline = 'alphabetic';
        const v = t.va.slice(6);
        y0 = v === 'top' ? h : v === 'middle' ? h / 2 - ((n - 1) * lh) / 2 : -(n - 1) * lh;
      } else ctx.textBaseline = t.va;
      t.str.forEach((line, i) => ctx.fillText(line, 0, y0 + i * lh));
      ctx.restore();
    }

    if (this.measure && this.measure.length) {
      ctx.strokeStyle = '#ffb300';
      ctx.fillStyle = '#ffb300';
      ctx.lineWidth = 2;
      const scr = this.measure.map(([x, y]) => [x * this.s + this.tx, this.ty - y * this.s]);
      ctx.beginPath();
      scr.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
      for (const [x, y] of scr) { ctx.beginPath(); ctx.arc(x, y, 5, 0, 7); ctx.fill(); }
    }
  }

  async layerUi() {
    const list = el('div', { class: 'layers' });
    const names = [...this.layers.keys()].sort((a, b) => a.localeCompare(b, 'tr'));
    const boxes = names.map((n) => {
      const L = this.layers.get(n);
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

  /* Ekrandaki görünümü yüksek çözünürlükte çizip tek sayfalık PDF yapar. */
  async exportPdf() {
    await App.busy(async () => {
      const k = Math.min(4, 2400 / Math.max(this.W, this.H));
      const c = el('canvas');
      c.width = Math.round(this.W * k);
      c.height = Math.round(this.H * k);
      const dark = this.dark;
      this.dark = false;
      this.draw(c.getContext('2d'), this.W, this.H, k);
      this.dark = dark;
      App.exportFile(baseName(App.info.name) + '_gorunum.pdf', MIME.pdf, await canvasesToPdf([c]));
    });
  }
}
