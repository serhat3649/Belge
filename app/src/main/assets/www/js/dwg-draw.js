/* DWG üstüne çizim ve ölçü geometrisi: ölçü türleri, çizim nesneleri, akıllı kalem tanıma,
   tarama çizgileri, DXF yazıcı ve panel simgeleri. Tüm noktalar dünya (çizim) koordinatında [x, y]. */
'use strict';

const TAU = Math.PI * 2;
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const midPt = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const normAng = (x) => ((x % TAU) + TAU) % TAU;

function polyLen(pts, closed) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  return closed && pts.length > 2 ? s + dist(pts[pts.length - 1], pts[0]) : s;
}

/* p'nin [a,b] doğru parçasına izdüşümü: q nokta, t (0..1 parça üstünde), d uzaklık */
function projSeg(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const L = dx * dx + dy * dy;
  const t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
  const tc = Math.min(1, Math.max(0, t));
  const q = [a[0] + dx * tc, a[1] + dy * tc];
  return { q, t, d: dist(p, q) };
}

/* İki sonsuz doğrunun kesişimi (paralelse null) */
function lineX(a1, a2, b1, b2) {
  const d1 = [a2[0] - a1[0], a2[1] - a1[1]];
  const d2 = [b2[0] - b1[0], b2[1] - b1[1]];
  const den = d1[0] * d2[1] - d1[1] * d2[0];
  if (Math.abs(den) < 1e-12 * (Math.hypot(...d1) * Math.hypot(...d2) || 1)) return null;
  const t = ((b1[0] - a1[0]) * d2[1] - (b1[1] - a1[1]) * d2[0]) / den;
  return [a1[0] + d1[0] * t, a1[1] + d1[1] * t];
}

/* Üç noktadan geçen çember (aynı doğrultudaysa null) */
function circle3(a, b, c) {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12 * (dist(a, b) * dist(b, c) || 1)) return null;
  const A = a[0] ** 2 + a[1] ** 2;
  const B = b[0] ** 2 + b[1] ** 2;
  const C = c[0] ** 2 + c[1] ** 2;
  const cx = (A * (b[1] - c[1]) + B * (c[1] - a[1]) + C * (a[1] - b[1])) / d;
  const cy = (A * (c[0] - b[0]) + B * (a[0] - c[0]) + C * (b[0] - a[0])) / d;
  return { c: [cx, cy], r: dist([cx, cy], a) };
}

/* p1'den p2 üzerinden p3'e giden yay: merkez, yarıçap, başlangıç açısı, tarama (+ saat tersi) */
function arcInfo(p1, p2, p3) {
  const k = circle3(p1, p2, p3);
  if (!k) return null;
  const an = (p) => Math.atan2(p[1] - k.c[1], p[0] - k.c[0]);
  const a0 = an(p1);
  const s13 = normAng(an(p3) - a0);
  const sweep = normAng(an(p2) - a0) < s13 ? s13 : s13 - TAU;
  return { ...k, a0, sweep };
}

function arcSample(c, r, a0, sweep, n = Math.max(8, Math.ceil(Math.abs(sweep) / 0.1))) {
  const out = [];
  for (let i = 0; i <= n; i++) { const a = a0 + (sweep * i) / n; out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]); }
  return out;
}

const circlePts = (c, r) => arcSample(c, r, 0, TAU, 72).slice(0, -1);
const rectPts = (a, b) => [a, [b[0], a[1]], b, [a[0], b[1]]];

function arc3Pts(p1, p2, p3) {
  const k = arcInfo(p1, p2, p3);
  return k ? arcSample(k.c, k.r, k.a0, k.sweep) : null;
}

/* Merkez, büyük eksen ucu ve küçük ekseni belirleyen üçüncü nokta */
function ellipseAxes(c, a, b) {
  const R1 = dist(c, a);
  if (!R1) return null;
  const u = [(a[0] - c[0]) / R1, (a[1] - c[1]) / R1];
  const R2 = Math.abs((b[0] - c[0]) * -u[1] + (b[1] - c[1]) * u[0]);
  return R2 ? { R1, R2, u } : null;
}

function ellipsePts3(c, a, b) {
  const e = ellipseAxes(c, a, b);
  if (!e) return [c, a];
  const out = [];
  for (let i = 0; i < 72; i++) {
    const t = (i / 72) * TAU;
    const x = e.R1 * Math.cos(t);
    const y = e.R2 * Math.sin(t);
    out.push([c[0] + x * e.u[0] - y * e.u[1], c[1] + x * e.u[1] + y * e.u[0]]);
  }
  return out;
}

/* Revizyon bulutu: dikdörtgen kenarlarında dışa bombeli yarım daireler */
function cloudPts(a, b, bump) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  const C = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];   // saat tersi: dış taraf sağda
  const out = [];
  for (let i = 0; i < 4; i++) {
    const s = C[i];
    const e = C[(i + 1) % 4];
    const len = dist(s, e);
    const n = Math.max(1, Math.round(len / (2 * bump)));
    const base = Math.atan2(e[1] - s[1], e[0] - s[0]);
    const r = len / n / 2;
    for (let j = 0; j < n; j++) {
      const m = [s[0] + ((e[0] - s[0]) * (j + 0.5)) / n, s[1] + ((e[1] - s[1]) * (j + 0.5)) / n];
      for (let k = 0; k < 6; k++) { const t = base + Math.PI + (k * Math.PI) / 6; out.push([m[0] + r * Math.cos(t), m[1] + r * Math.sin(t)]); }
    }
  }
  return out;
}

/* 45° tarama çizgileri: halkanın içinde kalan parçalar [[a,b]…] */
function hatchLines(ring, sp) {
  const n = [-Math.SQRT1_2, Math.SQRT1_2];   // normal
  const d = [Math.SQRT1_2, Math.SQRT1_2];    // çizgi yönü
  const K = ring.map((p) => p[0] * n[0] + p[1] * n[1]);
  const T = ring.map((p) => p[0] * d[0] + p[1] * d[1]);
  const out = [];
  const lo = Math.min(...K);
  const hi = Math.max(...K);
  for (let k = Math.ceil(lo / sp) * sp; k <= hi && out.length < 4000; k += sp) {
    const ts = [];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      if ((K[i] > k) === (K[j] > k)) continue;
      ts.push(T[j] + ((k - K[j]) / (K[i] - K[j])) * (T[i] - T[j]));
    }
    ts.sort((x, y) => x - y);
    for (let i = 0; i + 1 < ts.length; i += 2) {
      const P = (t) => [k * n[0] + t * d[0], k * n[1] + t * d[1]];
      out.push([P(ts[i]), P(ts[i + 1])]);
    }
  }
  return out;
}

/* Ramer–Douglas–Peucker sadeleştirme */
function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  let iMax = 0;
  let dMax = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = projSeg(pts[i], pts[0], pts[pts.length - 1]).d;
    if (d > dMax) { dMax = d; iMax = i; }
  }
  if (dMax <= eps) return [pts[0], pts[pts.length - 1]];
  return [...rdp(pts.slice(0, iMax + 1), eps).slice(0, -1), ...rdp(pts.slice(iMax), eps)];
}

/* Akıllı kalem: elle çizileni daire, dikdörtgen, çoklu çizgi ya da çizgiye çevirir. */
function recognize(pts, eps) {
  if (pts.length < 2) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const diag = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const closed = pts.length > 8 && dist(pts[0], pts[pts.length - 1]) < diag * 0.18;
  if (closed) {
    const c = [xs.reduce((a, b) => a + b) / xs.length, ys.reduce((a, b) => a + b) / ys.length];
    const rs = pts.map((p) => dist(p, c));
    const r = rs.reduce((a, b) => a + b) / rs.length;
    const dev = Math.sqrt(rs.reduce((a, b) => a + (b - r) ** 2, 0) / rs.length);
    if (dev / r < 0.1) return { t: 'circle', c, r };
    let q = rdp([...pts, pts[0]], Math.max(eps, diag * 0.06)).slice(0, -1);
    if (q.length > 2 && dist(q[0], q[q.length - 1]) < diag * 0.12) q = q.slice(0, -1);
    const square = q.length === 4 && q.every((p, i) => {
      const nx = q[(i + 1) % 4];
      const a = Math.abs(Math.atan2(nx[1] - p[1], nx[0] - p[0])) % (Math.PI / 2);
      return Math.min(a, Math.PI / 2 - a) < 0.26;
    });
    if (square) return { t: 'rect', pts: [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]] };
    return q.length > 2 ? { t: 'pline', pts: q, closed: true } : null;
  }
  const q = rdp(pts, Math.max(eps, diag * 0.04));
  return q.length === 2 ? { t: 'line', pts: q } : { t: 'pline', pts: q, closed: false };
}

/* Her aracın kaç noktayla tamamlandığı */
const SHAPE_NEED = { line: 2, rect: 2, circle: 2, arc: 3, ellipse: 3, leader: 2 };

/* Dokunulan noktalardan çizim nesnesi (nokta sayısı eksik ya da şekil oluşmuyorsa null) */
function makeShape(t, ps) {
  if (ps.length !== SHAPE_NEED[t]) return null;
  if (t === 'line') return dist(ps[0], ps[1]) ? { t, pts: ps } : null;
  if (t === 'rect') return ps[0][0] !== ps[1][0] && ps[0][1] !== ps[1][1] ? { t, pts: ps } : null;
  if (t === 'circle') return dist(ps[0], ps[1]) ? { t, c: ps[0], r: dist(ps[0], ps[1]) } : null;
  if (t === 'arc') return arcInfo(...ps) ? { t, pts: ps } : null;
  if (t === 'ellipse') return ellipseAxes(...ps) ? { t, pts: ps } : null;
  return null;
}

const SHAPE_NAME = {
  line: 'Çizgi', pline: 'Çoklu çizgi', rect: 'Dikdörtgen', circle: 'Daire', arc: 'Yay', ellipse: 'Elips', text: 'Metin',
  sketch: 'Taslak', leader: 'Multileader', cloud: 'Revizyon bulutu', hatch: 'Kapak (tarama)',
};

/* Çizim nesnesinin çizilecek parçaları */
function shapeGeom(d) {
  const g = { polys: [], texts: [], heads: [] };
  switch (d.t) {
    case 'line': case 'sketch': g.polys.push({ pts: d.pts }); break;
    case 'pline': g.polys.push({ pts: d.pts, closed: d.closed }); break;
    case 'rect': g.polys.push({ pts: rectPts(...d.pts), closed: true }); break;
    case 'circle': g.polys.push({ pts: circlePts(d.c, d.r), closed: true }); break;
    case 'arc': g.polys.push({ pts: arc3Pts(...d.pts) || d.pts }); break;
    case 'ellipse': g.polys.push({ pts: ellipsePts3(...d.pts), closed: true }); break;
    case 'cloud': g.polys.push({ pts: cloudPts(d.pts[0], d.pts[1], d.bump), closed: true }); break;
    case 'text': g.texts.push({ p: d.p, str: d.str, h: d.h, side: 1 }); break;
    case 'leader':
      g.polys.push({ pts: d.pts });
      g.heads.push([d.pts[0], d.pts[1]]);
      if (d.str) g.texts.push({ p: d.pts[1], str: d.str, h: d.h, side: d.pts[1][0] >= d.pts[0][0] ? 1 : -1 });
      break;
    case 'hatch': g.polys.push({ pts: d.ring, closed: true }); g.hatch = hatchLines(d.ring, d.sp); break;
    default: break;
  }
  return g;
}

const MEASURE_NAME = { len: 'Hizalı', lin: 'Doğrusal', ang: 'Açı', rad: 'Yarıçap', dia: 'Çap', arc: 'Yay boyu', arc3: 'Üç noktalı yay', area: 'Alan' };

/* Ölçünün çizgileri, etiketi ve etiket yeri. f.len(d) / f.area(pts) metni üretir. */
function measureGeom(ms, f) {
  switch (ms.kind) {
    case 'len': return { polys: [{ pts: [ms.a, ms.b] }], label: f.len(dist(ms.a, ms.b)), at: midPt(ms.a, ms.b) };
    case 'lin': {
      const h = Math.abs(ms.b[0] - ms.a[0]) >= Math.abs(ms.b[1] - ms.a[1]);
      const k = h ? [ms.a[0], ms.b[1]] : [ms.b[0], ms.a[1]];
      return { polys: [{ pts: [k, ms.b] }, { pts: [ms.a, k], dash: true }], label: f.len(dist(k, ms.b)), at: midPt(k, ms.b) };
    }
    case 'ang': {
      const a1 = Math.atan2(ms.a[1] - ms.c[1], ms.a[0] - ms.c[0]);
      const a2 = Math.atan2(ms.b[1] - ms.c[1], ms.b[0] - ms.c[0]);
      let s = normAng(a2 - a1);
      const from = s > Math.PI ? a2 : a1;
      if (s > Math.PI) s = TAU - s;
      return { polys: [{ pts: [ms.c, ms.a] }, { pts: [ms.c, ms.b] }], label: `${fmtNum((s * 180) / Math.PI, 1)}°`, at: ms.c, ang: { c: ms.c, from, sweep: s } };
    }
    case 'rad': return { polys: [{ pts: [ms.c, ms.p] }], label: 'R ' + f.len(ms.r), at: midPt(ms.c, ms.p), center: ms.c };
    case 'dia': {
      const q = [2 * ms.c[0] - ms.p[0], 2 * ms.c[1] - ms.p[1]];
      return { polys: [{ pts: [q, ms.p] }], label: 'Ø ' + f.len(2 * ms.r), at: midPt(ms.c, ms.p), center: ms.c };
    }
    case 'arc': return { polys: [{ pts: ms.pts }], label: 'Yay ' + f.len(polyLen(ms.pts)), at: ms.pts[ms.pts.length >> 1] };
    case 'arc3': {
      const k = arcInfo(...ms.pts);
      if (!k) return { polys: [{ pts: ms.pts }], label: '—', at: ms.pts[1] };
      return { polys: [{ pts: arcSample(k.c, k.r, k.a0, k.sweep) }], label: `Yay ${f.len(k.r * Math.abs(k.sweep))}  •  R ${f.len(k.r)}`, at: ms.pts[1] };
    }
    case 'area': return {
      polys: [{ pts: ms.pts, closed: true }], fill: ms.pts, label: f.area(ms.pts),
      at: [ms.pts.reduce((s, p) => s + p[0], 0) / ms.pts.length, ms.pts.reduce((s, p) => s + p[1], 0) / ms.pts.length],
    };
    default: return { polys: [], label: '', at: [0, 0] };
  }
}

/* Sürüklenerek düzeltilebilen noktalar: {get, set} */
function handlesOf(o) {
  if (o.kind && !['len', 'lin', 'area', 'arc3'].includes(o.kind)) return [];   // nesneden alınan ölçüler
  if (o.t === 'hatch' || o.t === 'sketch') return [];
  const h = [];
  const pt = (obj, k) => h.push({ get: () => obj[k], set: (p) => { obj[k] = p; } });
  if (o.pts) o.pts.forEach((_, i) => pt(o.pts, i));
  for (const k of ['a', 'b', 'c', 'p']) if (Array.isArray(o[k])) pt(o, k);
  if (o.t === 'circle') h.push({ get: () => [o.c[0] + o.r, o.c[1]], set: (p) => { o.r = dist(o.c, p) || o.r; } });
  return h;
}

/* Yakalanacak özel noktalar: köşe, orta nokta, merkez */
function keyPoints(o) {
  if (o.kind) return handlesOf(o).map((x) => x.get());
  const out = [];
  const withMids = (pts, closed) => {
    pts.forEach((p, i) => { out.push(p); if (i || closed) out.push(midPt(p, pts[i ? i - 1 : pts.length - 1])); });
  };
  switch (o.t) {
    case 'line': case 'pline': withMids(o.pts, o.closed); break;
    case 'rect': withMids(rectPts(...o.pts), true); break;
    case 'circle': out.push(o.c, ...[0, 1, 2, 3].map((i) => [o.c[0] + o.r * Math.cos((i * Math.PI) / 2), o.c[1] + o.r * Math.sin((i * Math.PI) / 2)])); break;
    case 'arc': { out.push(...o.pts); const k = arcInfo(...o.pts); if (k) out.push(k.c); break; }
    case 'ellipse': out.push(o.pts[0], o.pts[1]); break;
    case 'sketch': out.push(o.pts[0], o.pts[o.pts.length - 1]); break;
    case 'text': out.push(o.p); break;
    case 'leader': out.push(...o.pts); break;
    default: break;
  }
  return out;
}

function translate(o, dx, dy) {
  const mv = (p) => [p[0] + dx, p[1] + dy];
  if (o.pts) o.pts = o.pts.map(mv);
  if (o.ring) o.ring = o.ring.map(mv);
  for (const k of ['a', 'b', 'c', 'p']) if (Array.isArray(o[k])) o[k] = mv(o[k]);
}

/* ---------- DXF (R12, AutoCAD'in her sürümü açar) ---------- */

const ACI = { '#00c853': 3, '#ff3b30': 1, '#ffb300': 2, '#00b8d4': 4, '#2979ff': 5, '#d500f9': 6, '#ffffff': 7 };

/* hText: ölçü yazı yüksekliği ve ok boyu (dünya birimi) */
function toDxf(shapes, measures, mFmt, hText) {
  const out = [];
  const put = (...kv) => { for (let i = 0; i < kv.length; i += 2) out.push(String(kv[i]), typeof kv[i + 1] === 'number' ? String(+kv[i + 1].toFixed(6)) : kv[i + 1]); };
  const enc = (s) => s.replace(/[^\x20-\x7e]/g, (ch) => '\\U+' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
  const head = (type, layer, col) => put(0, type, 8, layer, 62, ACI[col] || 7);
  const line = (a, b, layer, col) => { head('LINE', layer, col); put(10, a[0], 20, a[1], 30, 0, 11, b[0], 21, b[1], 31, 0); };
  const poly = (pts, closed, layer, col) => {
    if (pts.length === 2 && !closed) return line(pts[0], pts[1], layer, col);
    head('POLYLINE', layer, col);
    put(66, 1, 10, 0, 20, 0, 30, 0, 70, closed ? 1 : 0);
    for (const p of pts) put(0, 'VERTEX', 8, layer, 10, p[0], 20, p[1], 30, 0);
    put(0, 'SEQEND', 8, layer);
  };
  const text = (p, str, h, layer, col, align) => {
    head('TEXT', layer, col);
    put(10, p[0], 20, p[1], 30, 0, 40, h, 1, enc(str));
    if (align) put(72, align === 'right' ? 2 : 1, 11, p[0], 21, p[1], 31, 0, 73, 2);
  };
  const arrowHead = (tip, from, size, layer, col) => {
    const a = Math.atan2(from[1] - tip[1], from[0] - tip[0]);
    for (const s of [-0.4, 0.4]) line(tip, [tip[0] + size * Math.cos(a + s), tip[1] + size * Math.sin(a + s)], layer, col);
  };

  put(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$DWGCODEPAGE', 3, 'ANSI_1254', 0, 'ENDSEC');
  put(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, 2);
  put(0, 'LAYER', 2, 'BELGE_CIZIM', 70, 0, 62, 3, 6, 'CONTINUOUS');
  put(0, 'LAYER', 2, 'BELGE_OLCU', 70, 0, 62, 4, 6, 'CONTINUOUS');
  put(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');

  const L = 'BELGE_CIZIM';
  for (const d of shapes) {
    const col = d.col;
    if (d.t === 'circle') { head('CIRCLE', L, col); put(10, d.c[0], 20, d.c[1], 30, 0, 40, d.r); continue; }
    if (d.t === 'arc') {
      const k = arcInfo(...d.pts);
      if (k) {
        const deg = (x) => (normAng(x) * 180) / Math.PI;
        const [s, e] = k.sweep > 0 ? [k.a0, k.a0 + k.sweep] : [k.a0 + k.sweep, k.a0];
        head('ARC', L, col);
        put(10, k.c[0], 20, k.c[1], 30, 0, 40, k.r, 50, deg(s), 51, deg(e));
        continue;
      }
    }
    const g = shapeGeom(d);
    for (const p of g.polys) poly(p.pts, p.closed, L, col);
    for (const [a, b] of g.hatch || []) line(a, b, L, col);
    for (const [tip, from] of g.heads) arrowHead(tip, from, d.h * 1.2 || hText, L, col);
    for (const t of g.texts) text([t.p[0] + t.side * t.h * 0.3, t.p[1]], t.str, t.h, L, col, t.side < 0 ? 'right' : d.t === 'leader' ? 'left' : null);
  }
  for (const ms of measures) {
    const g = measureGeom(ms, mFmt);
    const col = ms.kind === 'area' ? '#ffb300' : '#00b8d4';
    for (const p of g.polys) poly(p.pts, p.closed, 'BELGE_OLCU', col);
    text(g.at, g.label.replace(/\s*•\s*/g, '  '), hText, 'BELGE_OLCU', col, 'center');
  }
  put(0, 'ENDSEC', 0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

/* ---------- panel simgeleri (40×40; .a sınıfı vurgu rengi) ---------- */

const svgIcon = (inner) => `<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const dot = (x, y) => `<rect class="a" x="${x - 2.5}" y="${y - 2.5}" width="5" height="5"/>`;
const arrowsLine = (x1, y1, x2, y2) => `<path class="a" d="M${x1} ${y1}L${x2} ${y2}"/><circle class="a f" cx="${x1}" cy="${y1}" r="2"/><circle class="a f" cx="${x2}" cy="${y2}" r="2"/>`;

const MEASURE_TOOLS = [
  { value: 'len', text: 'Hizalı', svg: svgIcon('<path d="M8 26l6 6M26 8l6 6"/>' + arrowsLine(11, 29, 29, 11)) },
  { value: 'lin', text: 'Doğrusal', svg: svgIcon('<path d="M8 12v16M32 12v16"/>' + arrowsLine(10, 20, 30, 20)) },
  { value: 'ang', text: 'Açı', svg: svgIcon('<path d="M6 32h28M6 32L28 8"/><path class="a" d="M24 32a18 18 0 0 0-4-12"/>') },
  { value: 'rad', text: 'Yarıçap', svg: svgIcon('<circle cx="20" cy="20" r="14"/>' + arrowsLine(20, 20, 29, 11)) },
  { value: 'dia', text: 'Çap', svg: svgIcon('<circle cx="20" cy="20" r="14"/>' + arrowsLine(11, 29, 29, 11)) },
  { value: 'arc', text: 'Yay boyu', svg: svgIcon('<path d="M8 32A24 24 0 0 1 32 8"/>' + dot(8, 32) + dot(32, 8) + '<path class="a" d="M15 30a17 17 0 0 1 14-14"/>') },
  { value: 'arc3', text: 'Üç noktalı yay', svg: svgIcon('<path d="M6 32A26 26 0 0 1 34 8" stroke-dasharray="3 4"/>' + dot(9, 26) + dot(17, 15) + dot(28, 10)) },
];

const DRAW_TOOLS = [
  { value: 'pline', text: 'Çoklu çizgi', svg: svgIcon('<path d="M14 8h-2a6 6 0 0 0 0 12v8h16"/>' + dot(14, 8) + dot(12, 28) + dot(28, 28)) },
  { value: 'line', text: 'Çizgi', svg: svgIcon('<path d="M9 9l22 22"/>' + dot(9, 9) + dot(31, 31)) },
  { value: 'text', text: 'Metin', svg: svgIcon('<path d="M11 32L20 8l9 24M14 24h12" stroke-width="3"/>') },
  { value: 'circle', text: 'Daire', svg: svgIcon('<circle cx="20" cy="20" r="14"/><path d="M20 20l-6-7"/>' + dot(20, 20)) },
  { value: 'arc', text: 'Yay', svg: svgIcon('<path d="M10 10a22 22 0 0 1 22 14"/><path d="M10 10l6 22 16-8"/>' + dot(10, 10) + dot(32, 24)) },
  { value: 'rect', text: 'Dikdörtgen', svg: svgIcon('<rect x="7" y="11" width="26" height="18"/>' + dot(7, 11) + dot(33, 11) + dot(7, 29) + dot(33, 29)) },
  { value: 'ellipse', text: 'Elips', svg: svgIcon('<ellipse cx="20" cy="20" rx="15" ry="9"/><path d="M20 20l-5-4"/>' + dot(20, 20)) },
  { value: 'sketch', text: 'Taslak', svg: svgIcon('<path class="a" d="M6 30c4-10 14 4 10-8S8 8 16 8s10 8 6 12"/><path d="M24 30l10-10 3 3-10 10h-3z"/>') },
  { value: 'smart', text: 'Akıllı kalem', svg: svgIcon('<circle class="a" cx="14" cy="24" r="7"/><path d="M20 22L34 6M31 6l3 3"/>') },
  { value: 'leader', text: 'Multileader', svg: svgIcon('<path d="M10 24l8 8 16-16" /><path class="a" d="M10 24l1 5 4-1z"/><text x="16" y="12" font-size="9" stroke="none" fill="currentColor">ABC</text>') },
  { value: 'cloud', text: 'Revizyon bulutu', svg: svgIcon('<path d="M11 30h19a6 6 0 0 0 0-12 9 9 0 0 0-17-2 7 7 0 0 0-2 14z" fill="currentColor"/>') },
  { value: 'break', text: 'Bölmek', svg: svgIcon('<path d="M8 32l9-9M23 17l9-9"/><path class="a" d="M14 14l4 4M26 26l-4-4"/>') },
  { value: 'hatch', text: 'Kapak', svg: svgIcon('<rect x="8" y="8" width="24" height="24"/><path class="a" d="M8 18l10-10M8 26l18-18M12 32l20-20M20 32l12-12M28 32l4-4"/>') },
];

const DRAW_COLORS = ['#00c853', '#ff3b30', '#2979ff', '#d500f9', '#ffffff'];

/* Toplanabilir değer: uzunluk türü ölçülerde {len}, alanda {area, per} (dünya birimi) */
function measureValue(ms) {
  if (ms.kind === 'len') return { len: dist(ms.a, ms.b) };
  if (ms.kind === 'lin') return { len: Math.max(Math.abs(ms.b[0] - ms.a[0]), Math.abs(ms.b[1] - ms.a[1])) };
  if (ms.kind === 'arc') return { len: polyLen(ms.pts) };
  if (ms.kind === 'arc3') { const k = arcInfo(...ms.pts); return k ? { len: k.r * Math.abs(k.sweep) } : {}; }
  if (ms.kind === 'area') return { area: polyArea(ms.pts), per: polyLen(ms.pts, true) };
  return {};
}

/* Çizimin dönüştürülmüş kopyası. f: nokta → nokta, k: ölçek katsayısı (boy, yarıçap, yazı için).
   keepRect false ise dikdörtgen çoklu çizgiye çevrilir (döndürünce eksenle hizası bozulur). */
function transformShape(d, f, k = 1, keepRect = true) {
  const o = JSON.parse(JSON.stringify(d));
  if (o.t === 'rect' && !keepRect) { o.t = 'pline'; o.pts = rectPts(...o.pts); o.closed = true; }
  if (o.pts) o.pts = o.pts.map(f);
  if (o.ring) o.ring = o.ring.map(f);
  for (const key of ['a', 'b', 'c', 'p']) if (Array.isArray(o[key])) o[key] = f(o[key]);
  for (const key of ['r', 'h', 'bump', 'sp']) if (typeof o[key] === 'number') o[key] *= k;
  if (o.t === 'cloud') { const q = rectPts(...o.pts); o.pts = [[Math.min(...q.map((p) => p[0])), Math.min(...q.map((p) => p[1]))], [Math.max(...q.map((p) => p[0])), Math.max(...q.map((p) => p[1]))]]; }
  return o;
}

/* Ekranda gösterilen birimlerin mm karşılığı */
const DISP_MM = { mm: 1, cm: 10, m: 1000, 'inç': 25.4, ft: 304.8 };
