/* DWG/DXF çizim modeli: libredwg veritabanını çizilebilir sahnelere (model ve paftalar) çevirir.
   Her sahne: katman+renk+çizgi tipi grupları (Path2D), yazılar, seçilebilir nesneler ve metraj bilgisi. */
'use strict';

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

/* ---------- çizim ---------- */

const UNIT_MM = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 };   // INSUNITS → mm

class DwgDrawing {
  constructor(db) {
    this.unitCode = db.header.INSUNITS;
    this.unitMm = UNIT_MM[db.header.INSUNITS] || 1;
    this.ltscale = db.header.LTSCALE || 1;
    this.layers = new Map();
    this.layerByHandle = new Map();
    for (const l of db.tables.LAYER.entries) {
      const L = { name: l.name, on: !l.off && !l.frozen, ltype: l.lineType || 'Continuous',
        color: l.colorIndex > 0 && l.colorIndex < 256 ? aciColor(l.colorIndex) : trueColor(l.color ?? 0xffffff) };
      this.layers.set(l.name, L);
      this.layerByHandle.set(l.handle, L);
    }
    this.ltypes = new Map();
    for (const t of db.tables.LTYPE.entries) {
      const p = (t.pattern || []).map((e) => e.elementLength);
      if (p.length > 1) this.ltypes.set(t.name.toUpperCase(), p);
    }
    this.blocks = new Map();
    this.blocksByHandle = new Map();
    for (const b of db.tables.BLOCK_RECORD.entries) { this.blocks.set(b.name, b); this.blocksByHandle.set(b.handle, b); }

    const owned = (h) => db.entities.filter((e) => e.ownerBlockRecordSoftId === h);
    const ms = [...this.blocks.values()].find((b) => /^\*model_space$/i.test(b.name));
    this.model = this.space(ms ? owned(ms.handle) : db.entities);

    // Paftalar (layout): kâğıt alanındaki nesneler + model görüntüleyen pencereler.
    this.layouts = (db.objects.LAYOUT || [])
      .filter((l) => l.layoutName && !/^model$/i.test(l.layoutName) && this.blocksByHandle.has(l.paperSpaceTableId))
      .sort((a, b) => a.tabOrder - b.tabOrder)
      .map((l) => {
        const ents = owned(l.paperSpaceTableId);
        const sp = this.space(ents.filter((e) => e.type !== 'VIEWPORT'));
        sp.name = l.layoutName;
        sp.viewports = ents.filter((e) => e.type === 'VIEWPORT').slice(1)   // ilki kâğıdın kendisi
          .filter((v) => v.width > 0 && v.height > 0 && v.viewHeight > 0)
          .map((v) => ({
            cx: v.viewportCenter.x, cy: v.viewportCenter.y, w: v.width, h: v.height,
            m: [tr(v.viewportCenter.x, v.viewportCenter.y), scl(v.height / v.viewHeight, v.height / v.viewHeight), rot(v.viewTwistAngle || 0), tr(-v.displayCenter.x, -v.displayCenter.y)].reduce(mul),
            frozen: new Set((v.frozenLayerIds || []).map((h) => this.layerByHandle.get(h)?.name).filter(Boolean)),
          }));
        for (const v of sp.viewports) { sp.grow(v.cx - v.w / 2, v.cy - v.h / 2); sp.grow(v.cx + v.w / 2, v.cy + v.h / 2); }
        sp.fixBox();
        return sp;
      })
      .filter((sp) => sp.groups.size || sp.viewports.length);
  }

  space(entities) {
    const sp = new Space(this);
    for (const e of entities) {
      try { sp.emit(e, I, { layer: '0', color: '#ffffff', ltype: 'CONTINUOUS', block: null }, 0); } catch (err) { console.warn(e.type, err); }
    }
    sp.fixBox();
    sp.index();
    return sp;
  }
}

/* Tek bir çizim alanı (model ya da pafta). */
class Space {
  constructor(dwg) {
    this.dwg = dwg;
    this.groups = new Map();
    this.texts = [];
    this.objs = [];          // {type, layer, color, block, len, pts: Float64Array, handle}
    this.blockCount = new Map();
    this.snaps = [];
    this.box = [Infinity, Infinity, -Infinity, -Infinity];
    this.viewports = [];
  }

  grow(x, y) {
    const b = this.box;
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
  }

  fixBox() { if (!isFinite(this.box[0])) this.box = [0, 0, 100, 100]; }

  layerOf(e, inh) { return !e.layer || e.layer === '0' ? inh.layer : e.layer; }

  colorOf(e, inh, layer) {
    const ci = e.colorIndex;
    if (ci === 0) return inh.color;
    if (ci > 0 && ci < 256) return aciColor(ci);
    if (ci === 256 || ci === undefined) {
      if (e.color != null && ci === undefined) return trueColor(e.color);
      return this.dwg.layers.get(layer)?.color || '#ffffff';
    }
    return e.color != null ? trueColor(e.color) : '#ffffff';
  }

  ltypeOf(e, inh, layer) {
    const n = (e.lineType || 'BYLAYER').toUpperCase();
    if (n === 'BYBLOCK') return inh.ltype;
    if (n === 'BYLAYER' || n === '') return (this.dwg.layers.get(layer)?.ltype || 'CONTINUOUS').toUpperCase();
    return n;
  }

  group(layer, color, ltype, lts) {
    const pat = this.dwg.ltypes.get(ltype);
    const k = layer + '|' + color + '|' + (pat ? ltype + '|' + lts : '');
    let g = this.groups.get(k);
    if (!g) {
      const total = pat ? pat.reduce((s, x) => s + Math.abs(x), 0) : 0;
      const dash = pat && total > 0 ? pat.map((x) => Math.max(Math.abs(x), total * 0.01) * lts * this.dwg.ltscale) : null;
      g = { layer, color, dash, line: new Path2D(), fill: new Path2D(), soft: new Path2D(), hasFill: false, hasSoft: false };
      this.groups.set(k, g);
    }
    return g;
  }

  /* Çoklu çizgi ekler; uzunluğu ve noktaları seçim/metraj için saklanır. */
  line(ctx, m, pts, snapAll) {
    if (pts.length < 2) return;
    const g = ctx.g();
    const w = new Float64Array(pts.length * 2);
    let len = 0;
    pts.forEach(([x, y], i) => {
      const [X, Y] = ap(m, x, y);
      w[i * 2] = X;
      w[i * 2 + 1] = Y;
      if (i) { g.line.lineTo(X, Y); len += Math.hypot(X - w[i * 2 - 2], Y - w[i * 2 - 1]); } else g.line.moveTo(X, Y);
      this.grow(X, Y);
      if (snapAll || i === 0 || i === pts.length - 1) this.snaps.push(X, Y);
      // Düz parçaların orta noktası da yakalansın (yay/eğri örnek noktalarında değil)
      if (i && (ctx.e.type === 'LINE' || (snapAll && pts.length <= 64))) this.snaps.push((X + w[i * 2 - 2]) / 2, (Y + w[i * 2 - 1]) / 2);
    });
    if (!isFinite(len)) return;
    this.objs.push({ type: ctx.e.type, layer: ctx.layer, color: ctx.color, block: ctx.block, len, pts: w, handle: ctx.e.handle });
  }

  area(ctx, m, rings, soft) {
    const g = ctx.g();
    const path = soft ? g.soft : g.fill;
    for (const r of rings) {
      r.forEach(([x, y], i) => { const [X, Y] = ap(m, x, y); if (i) path.lineTo(X, Y); else path.moveTo(X, Y); this.grow(X, Y); });
      path.closePath();
    }
    if (soft) g.hasSoft = true; else g.hasFill = true;
  }

  text(ctx, m, str, x, y, h, angle, opts = {}) {
    str = cleanText(str);
    if (!str.trim() || !(h > 0)) return;
    const [X, Y] = ap(m, x, y);
    const [dx, dy] = [m[0] * Math.cos(angle) + m[2] * Math.sin(angle), m[1] * Math.cos(angle) + m[3] * Math.sin(angle)];
    const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
    this.texts.push({ layer: ctx.layer, color: ctx.color, block: ctx.block, str: str.split('\n'), x: X, y: Y, h: h * k, rot: Math.atan2(dy, dx),
      wf: opts.wf || 1, ha: opts.ha || 'left', va: opts.va || 'alphabetic', ls: opts.ls || 1.667 });
    this.grow(X, Y);
  }

  emit(e, m, inh, depth) {
    if (depth > 20 || e.isVisible === false) return;
    const layer = this.layerOf(e, inh);
    const color = this.colorOf(e, inh, layer);
    const ltype = this.ltypeOf(e, inh, layer);
    const lts = e.lineTypeScale || 1;
    const ctx = { e, layer, color, block: inh.block, g: () => this.group(layer, color, ltype, lts) };
    const ocs = e.extrusionDirection && e.extrusionDirection.z < 0 ? mul(m, MIRROR) : m;
    const P = (p) => [p.x, p.y];
    const sub = { layer, color, ltype, block: inh.block };

    switch (e.type) {
      case 'LINE': this.line(ctx, m, [P(e.startPoint), P(e.endPoint)]); break;
      case 'CIRCLE': this.line(ctx, ocs, arcPts(e.center.x, e.center.y, e.radius, 0, Math.PI * 2)); this.snaps.push(...ap(ocs, e.center.x, e.center.y)); break;
      case 'ARC': this.line(ctx, ocs, arcPts(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle)); break;
      case 'ELLIPSE': this.line(ctx, m, ellipsePts(e.center.x, e.center.y, e.majorAxisEndPoint.x, e.majorAxisEndPoint.y, e.axisRatio, e.startAngle, e.endAngle)); break;
      case 'LWPOLYLINE': this.line(ctx, ocs, bulgePts(e.vertices, (e.flag & 1) === 1), true); break;
      case 'POLYLINE2D': {
        let v = e.vertices || [];
        if (v.some((p) => p.flag & 8)) v = v.filter((p) => p.flag & 8); else v = v.filter((p) => !(p.flag & 16));
        this.line(ctx, ocs, bulgePts(v, (e.flag & 1) === 1), true);
        break;
      }
      case 'POLYLINE3D': {
        const v = (e.vertices || []).map(P);
        if (e.flag & 1 && v.length) v.push(v[0]);
        this.line(ctx, m, v, true);
        break;
      }
      case 'SPLINE':
        this.line(ctx, m, e.controlPoints?.length ? splinePts(e.degree, e.knots, e.controlPoints, e.weights) : fitPts(e.fitPoints || []));
        break;
      case 'POINT': {
        const [x, y] = ap(m, e.position.x, e.position.y);
        this.snaps.push(x, y);
        this.grow(x, y);
        break;
      }
      case 'SOLID': case 'TRACE':
        this.area(ctx, ocs, [[P(e.corner1), P(e.corner2), P(e.corner4 || e.corner3), P(e.corner3)]]);
        break;
      case '3DFACE': this.line(ctx, m, [P(e.corner1), P(e.corner2), P(e.corner3), P(e.corner4), P(e.corner1)]); break;
      case 'LEADER': this.line(ctx, m, (e.vertices || []).map(P)); break;
      case 'MLINE': this.line(ctx, m, (e.vertices || []).map((v) => P(v.vertex))); break;
      case 'HATCH': {
        const rings = (e.boundaryPaths || []).map((bp) => hatchRing(bp)).filter((r) => r.length > 2);
        if (rings.length) this.area(ctx, ocs, rings, !e.solidFill);
        break;
      }
      case 'TEXT': case 'ATTRIB': {
        const tx = e.type === 'ATTRIB' ? e.text : e;
        if (!tx || (e.flags & 1)) break;   // gizli öznitelik
        const aligned = (tx.halign || tx.valign) && tx.endPoint && (tx.endPoint.x || tx.endPoint.y);
        const pos = aligned ? tx.endPoint : tx.startPoint;
        const ha = ['left', 'center', 'right', 'left', 'center', 'left'][tx.halign] || 'left';
        const va = tx.halign === 4 ? 'middle' : ['alphabetic', 'bottom', 'middle', 'top'][tx.valign] || 'alphabetic';
        this.text(ctx, ocs, tx.text, pos.x, pos.y, tx.textHeight, tx.rotation || 0, { wf: tx.xScale || 1, ha, va });
        break;
      }
      case 'MTEXT': {
        const ap9 = e.attachmentPoint || 1;
        const ha = ['left', 'center', 'right'][(ap9 - 1) % 3];
        const va = ['top', 'middle', 'bottom'][Math.floor((ap9 - 1) / 3)];
        const ang = e.direction && (e.direction.x || e.direction.y) ? Math.atan2(e.direction.y, e.direction.x) : e.rotation || 0;
        this.text(ctx, m, e.text, e.insertionPoint.x, e.insertionPoint.y, e.textHeight, ang, { ha, va: 'mtext-' + va, ls: 1.667 * (e.lineSpacing || 1) });
        break;
      }
      case 'INSERT': {
        const b = this.dwg.blocks.get(e.name);
        const name = blockLabel(e.name);
        if (!inh.block) this.blockCount.set(name + '\u0000' + layer, (this.blockCount.get(name + '\u0000' + layer) || 0) + 1);
        const ip = e.insertionPoint;
        this.snaps.push(...ap(ocs, ip.x, ip.y));
        if (b && b.entities) {
          const base = b.basePoint || { x: 0, y: 0 };
          const inner = { ...sub, block: inh.block || name };
          for (let r = 0; r < Math.max(1, e.rowCount || 1); r++) {
            for (let c = 0; c < Math.max(1, e.columnCount || 1); c++) {
              const bm = [tr(ip.x, ip.y), rot(e.rotation || 0), tr(c * (e.columnSpacing || 0), r * (e.rowSpacing || 0)), scl(e.xScale || 1, e.yScale || 1), tr(-base.x, -base.y)]
                .reduce(mul, ocs);
              for (const be of b.entities) if (be.type !== 'ATTDEF') this.emit(be, bm, inner, depth + 1);
            }
          }
        }
        for (const a of e.attribs || []) this.emit(a, m, { ...sub, block: inh.block || name }, depth + 1);
        break;
      }
      case 'DIMENSION': {
        const b = this.dwg.blocks.get(e.name);
        if (b && b.entities) for (const be of b.entities) this.emit(be, m, { ...sub, block: 'Ölçü' }, depth + 1);
        break;
      }
      case 'ACAD_TABLE': {
        const b = this.dwg.blocksByHandle.get(e.blockRecordHandle);
        const d = e.directionVector || { x: 1, y: 0 };
        const bm = mul(mul(m, tr(e.startPoint.x, e.startPoint.y)), rot(Math.atan2(d.y, d.x)));
        if (b && b.entities) for (const be of b.entities) this.emit(be, bm, { ...sub, block: 'Tablo' }, depth + 1);
        break;
      }
      default: break;   // XLINE, RAY, VIEWPORT, 3DSOLID, REGION, IMAGE, WIPEOUT… çizilmez
    }
  }

  /* Seçim ve yapışma için ızgara dizinleri. */
  index() {
    const [x0, y0, x1, y1] = this.box;
    this.cell = Math.max(x1 - x0, y1 - y0) / 256 || 1;
    const key = (x, y) => Math.floor(x / this.cell) + ',' + Math.floor(y / this.cell);
    this.snapGrid = new Map();
    for (let i = 0; i < this.snaps.length; i += 2) {
      const k = key(this.snaps[i], this.snaps[i + 1]);
      (this.snapGrid.get(k) || this.snapGrid.set(k, []).get(k)).push(i);
    }
    this.objGrid = new Map();
    this.wide = [];
    this.objs.forEach((o, id) => {
      const cells = new Set();
      const p = o.pts;
      for (let i = 2; i < p.length && cells.size < 600; i += 2) {
        const cx0 = Math.floor(Math.min(p[i - 2], p[i]) / this.cell), cx1 = Math.floor(Math.max(p[i - 2], p[i]) / this.cell);
        const cy0 = Math.floor(Math.min(p[i - 1], p[i + 1]) / this.cell), cy1 = Math.floor(Math.max(p[i - 1], p[i + 1]) / this.cell);
        if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 600) { cells.clear(); cells.add('*'); break; }
        for (let a = cx0; a <= cx1; a++) for (let b = cy0; b <= cy1; b++) cells.add(a + ',' + b);
      }
      if (cells.has('*') || cells.size >= 600) { this.wide.push(id); return; }
      for (const c of cells) (this.objGrid.get(c) || this.objGrid.set(c, []).get(c)).push(id);
    });
  }

  near(grid, x, y, r) {
    const n = Math.min(4, Math.ceil(r / this.cell));
    const cx = Math.floor(x / this.cell);
    const cy = Math.floor(y / this.cell);
    const out = [];
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) out.push(...(grid.get(cx + i + ',' + (cy + j)) || []));
    return out;
  }

  snapNear(x, y, r) {
    let best = null;
    let bd = r;
    for (const k of this.near(this.snapGrid, x, y, r)) {
      const d = Math.hypot(this.snaps[k] - x, this.snaps[k + 1] - y);
      if (d < bd) { bd = d; best = [this.snaps[k], this.snaps[k + 1]]; }
    }
    return best;
  }

  /* (x,y)'ye r içinde kalan tüm doğru parçaları: [{a, b}] (yakalama için) */
  segsNear(x, y, r, visible) {
    const out = [];
    for (const id of new Set([...this.near(this.objGrid, x, y, r), ...this.wide])) {
      const o = this.objs[id];
      if (!visible(o.layer)) continue;
      const p = o.pts;
      for (let i = 2; i < p.length; i += 2) {
        if (segDist(x, y, p[i - 2], p[i - 1], p[i], p[i + 1]) < r) out.push({ a: [p[i - 2], p[i - 1]], b: [p[i], p[i + 1]] });
      }
    }
    return out;
  }

  /* (x,y)'ye r içinde en yakın nesne; visible(layer) false olan katmanlar atlanır. */
  pick(x, y, r, visible) {
    let best = null;
    let bd = r;
    for (const id of new Set([...this.near(this.objGrid, x, y, r), ...this.wide])) {
      const o = this.objs[id];
      if (!visible(o.layer)) continue;
      const p = o.pts;
      for (let i = 2; i < p.length; i += 2) {
        const d = segDist(x, y, p[i - 2], p[i - 1], p[i], p[i + 1]);
        if (d < bd) { bd = d; best = o; }
      }
    }
    return best;
  }
}

function hatchRing(bp) {
  if (bp.vertices) return bulgePts(bp.vertices, true);
  const out = [];
  for (const ed of bp.edges || []) {
    if (ed.type === 1) out.push([ed.start.x, ed.start.y], [ed.end.x, ed.end.y]);
    else if (ed.type === 2) out.push(...arcPts(ed.center.x, ed.center.y, ed.radius, ed.startAngle, ed.endAngle, ed.isCCW !== false));
    else if (ed.type === 3) out.push(...ellipsePts(ed.center.x, ed.center.y, ed.end.x, ed.end.y, ed.lengthOfMinorAxis, ed.startAngle, ed.endAngle));
    else if (ed.type === 4) out.push(...splinePts(ed.degree, ed.knots, ed.controlPoints || [], ed.weights));
  }
  return out;
}

/* Adsız (*U…) dinamik blokları tek başlık altında toplar. */
function blockLabel(name) { return /^\*U\d+$/i.test(name) ? '(dinamik blok)' : name; }

/* Çokgen alanı (shoelace) */
function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i]; const [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; }
  return Math.abs(a) / 2;
}
