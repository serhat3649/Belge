/* DWG üstüne çizilenleri düzenleme: budama, uzatma, öteleme, köşe yuvarlatma ve köşe kırpma.
   Değişen her zaman uygulamada çizilenlerdir; DWG çizgileri sınır olarak ve ötelemede kaynak olarak kullanılır. */
'use strict';

const EDIT_TOOLS = [
  { value: 'trim', text: 'Düzelt', svg: svgIcon('<path d="M6 20h10"/><path class="a" d="M22 20h12" stroke-dasharray="3 3"/><path d="M14 34L28 6"/>') },
  { value: 'extend', text: 'Uzat', svg: svgIcon('<path d="M4 20h10"/><path class="a" d="M14 20h10" stroke-dasharray="3 3"/><path d="M24 34L36 6"/>') },
  { value: 'offset', text: 'Ötele', svg: svgIcon('<path d="M8 34V14h10V6h14v14H22v14"/><path class="a" d="M12 34V18h10V10h6v6H18v18"/>') },
  { value: 'fillet', text: 'Köşe yuvarlat', svg: svgIcon('<path class="a" d="M8 32A24 24 0 0 1 32 8"/><path d="M8 32h24V8" stroke-dasharray="3 3"/>') },
  { value: 'chamfer', text: 'Köşe kırp', svg: svgIcon('<path class="a" d="M8 32L32 8"/><path d="M8 32h24V8" stroke-dasharray="3 3"/>') },
  { value: 'copy', text: 'Kopyala', svg: svgIcon('<rect x="6" y="14" width="16" height="16"/><rect class="a" x="18" y="6" width="16" height="16"/>') },
  { value: 'rotate', text: 'Döndür', svg: svgIcon('<rect x="8" y="16" width="16" height="12"/><path class="a" d="M30 10a14 14 0 0 1 2 16M30 10l-5 1M30 10l1 5"/>' + dot(8, 28)) },
  { value: 'mirror', text: 'Ayna', svg: svgIcon('<path d="M20 4v32" stroke-dasharray="3 3"/><path d="M16 10L6 30h10z"/><path class="a" d="M24 10l10 20H24z"/>') },
  { value: 'scale', text: 'Ölçekle', svg: svgIcon('<rect x="6" y="20" width="12" height="12"/><rect class="a" x="6" y="6" width="26" height="26"/><path d="M18 20l10-10"/>') },
  { value: 'array', text: 'Dizi', svg: svgIcon('<rect x="5" y="14" width="8" height="8"/><rect class="a" x="16" y="14" width="8" height="8"/><rect class="a" x="27" y="14" width="8" height="8"/>') },
];

const EDIT_HINT = {
  trim: 'Önce sınır çizgisine, sonra kesilip atılacak parçaya dokun. Boş yere dokununca sınır bırakılır',
  extend: 'Önce sınır çizgisine, sonra uzatılacak çizginin ucuna dokun',
  offset: 'Bir çizgiye dokun, sonra kopyanın gideceği tarafa dokun',
  fillet: 'Birleşecek iki çizgiye sırayla dokun',
  chamfer: 'Kırpılacak köşenin iki çizgisine sırayla dokun',
  copy: 'Kopyalanacak çizime dokun, sonra yeni yerine dokun; art arda kopyalayabilirsin',
  rotate: 'Döndürülecek çizime dokun, sonra dönme merkezine dokun',
  mirror: 'Çizime dokun, sonra ayna çizgisinin iki noktasına dokun',
  scale: 'Ölçeklenecek çizime dokun, sonra merkeze dokun',
  array: 'Çoğaltılacak çizime dokun, adet ve aralığı yaz, sonra yöne dokun',
};

/* Mesafe soran araçlar ve sorusu */
const EDIT_ASK = { offset: 'Öteleme mesafesi', fillet: 'Yuvarlatma yarıçapı', chamfer: 'Kırpma mesafesi' };

/* ---------- geometri ---------- */

/* Düzenlenebilen çizimin köşe noktaları */
function polyOf(d) {
  if (d.t === 'rect') return { pts: rectPts(...d.pts), closed: true };
  return { pts: d.pts, closed: !!d.closed };
}

/* Çizimi yeni noktalarla çizgi ya da çoklu çizgi yapar (dikdörtgen de çoklu çizgiye döner). */
function setPoly(d, pts, closed) {
  d.t = pts.length === 2 && !closed ? 'line' : 'pline';
  d.pts = pts;
  if (d.t === 'pline') d.closed = closed; else delete d.closed;
  return d;
}

/* İki doğru parçasının kesişimi: t ilk parçada, u ikincide (0..1) */
function segX(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]];
  const s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  return { t, u, p: [a[0] + r[0] * t, a[1] + r[1] * t] };
}

/* Çoklu çizgi üstünde s parametresindeki nokta (s = parça no + parça içi oran) */
function pointAt(P, s) {
  const i = Math.min(Math.floor(s), P.length - 2);
  const t = s - i;
  return [P[i][0] + (P[i + 1][0] - P[i][0]) * t, P[i][1] + (P[i + 1][1] - P[i][1]) * t];
}

/* s0..s1 arasındaki parça */
function slicePoly(P, s0, s1) {
  const out = [pointAt(P, s0)];
  for (let k = Math.floor(s0) + 1; k < s1 - 1e-9; k++) out.push(P[k]);
  out.push(pointAt(P, s1));
  return out;
}

/* Paralel kopya: + sol, − sağ. Köşeler komşu parçaların kesişimiyle birleşir. */
function offsetPoly(pts, closed, D) {
  const P = pts.filter((p, i) => !i || dist(p, pts[i - 1]) > 1e-9);
  if (closed && dist(P[0], P[P.length - 1]) < 1e-9) P.pop();
  const n = P.length;
  const segs = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = P[i];
    const b = P[(i + 1) % n];
    const L = dist(a, b);
    const o = [(-(b[1] - a[1]) / L) * D, ((b[0] - a[0]) / L) * D];
    segs.push([[a[0] + o[0], a[1] + o[1]], [b[0] + o[0], b[1] + o[1]]]);
  }
  const join = (s1, s2) => lineX(s1[0], s1[1], s2[0], s2[1]) || s1[1];
  if (!closed) return [segs[0][0], ...segs.slice(1).map((s, i) => join(segs[i], s)), segs[segs.length - 1][1]];
  return segs.map((s, i) => join(segs[(i + segs.length - 1) % segs.length], s));
}

const unit = (v) => { const L = Math.hypot(...v) || 1; return [v[0] / L, v[1] / L]; };

/* Seçilen çizimi taşıyan/çoğaltan araçlar */
const TRANSFORMS = new Set(['copy', 'rotate', 'mirror', 'scale', 'array']);

/* ---------- görüntüleyiciye eklenen düzenleme işlevleri ---------- */

Object.assign(DwgViewer.prototype, {
  async editPanel() {
    const v = await this.tilePanel('Düzenleme aracı', EDIT_TOOLS, this.etype);
    if (!v) return;
    this.etype = v;
    localStorage.setItem('dwgduzTur', v);
    if (EDIT_ASK[v] && !(await this.askEditValue())) return;
    App.select('mode', this.btnEdit);
    this.setMode('edit');
    App.toast(EDIT_HINT[v]);
  },

  /* Mesafe/yarıçap çizim biriminde sorulur; araç başına hatırlanır. */
  async askEditValue() {
    const key = 'dwgduz:' + this.etype;
    const str = await App.ask(`${EDIT_ASK[this.etype]} (${this.unit})`, localStorage.getItem(key) || '');
    const v = parseFloat(String(str || '').replace(',', '.'));
    if (!(v >= 0) || (this.etype === 'offset' && !v)) { if (str !== null) App.toast('Geçerli bir sayı yaz'); return false; }
    localStorage.setItem(key, String(v));
    return true;
  },

  editValue() { return parseFloat(localStorage.getItem('dwgduz:' + this.etype)); },

  /* Düzenle düğmesine kısa basınca son araç; mesafe hiç girilmediyse önce sorulur. */
  async editStart() {
    if (EDIT_ASK[this.etype] && !(this.editValue() >= 0) && !(await this.askEditValue())) return;
    this.setMode('edit');
  },

  editTap(X, Y) {
    if (TRANSFORMS.has(this.etype)) return this.transformTap(X, Y);
    if (this.etype === 'trim' || this.etype === 'extend') return this.trimExtendTap(X, Y);
    if (this.etype === 'offset') return this.offsetTap(X, Y);
    return this.cornerTap(X, Y);
  },

  /* Kendi çizdiğin çizgi/çoklu çizgi/dikdörtgende dokunulan parça */
  ownSegAt(X, Y) {
    const w = this.toWorld(X, Y);
    let best = null;
    let bd = 18 / this.s;
    for (const d of this.draws) {
      if (!['line', 'pline', 'rect'].includes(d.t)) continue;
      const { pts, closed } = polyOf(d);
      const P = closed ? [...pts, pts[0]] : pts;
      for (let i = 1; i < P.length; i++) {
        const f = projSeg(w, P[i - 1], P[i]);
        if (f.d < bd) { bd = f.d; best = { d, i: i - 1, t: Math.min(1, Math.max(0, f.t)), q: f.q, a: P[i - 1], b: P[i] }; }
      }
    }
    return best;
  },

  /* Dokunulan nesnenin tamamı: kendi çizimin ya da DWG nesnesi → {segs, poly, closed, circle?, d?} */
  objectAt(X, Y) {
    const sg = this.segAt(X, Y);
    if (sg && sg.d) {
      const d = sg.d;
      const g = shapeGeom(d).polys[0];
      const segs = [];
      const P = g.closed ? [...g.pts, g.pts[0]] : g.pts;
      for (let i = 1; i < P.length; i++) segs.push({ a: P[i - 1], b: P[i] });
      const circle = d.t === 'circle' ? { c: d.c, r: d.r } : d.t === 'arc' ? circle3(...d.pts) : null;
      return { segs, poly: g.pts, closed: !!g.closed, circle, d };
    }
    const w = this.toWorld(X, Y);
    const o = this.space.pick(w[0], w[1], 18 / this.s, this.visible);
    if (!o) return null;
    const P = [];
    for (let i = 0; i < o.pts.length; i += 2) P.push([o.pts[i], o.pts[i + 1]]);
    const segs = P.slice(1).map((b, i) => ({ a: P[i], b }));
    const closed = P.length > 3 && dist(P[0], P[P.length - 1]) < 1e-6 * (o.len || 1);
    const n = P.length;
    const circle = o.type === 'CIRCLE' || o.type === 'ARC' ? circle3(P[0], P[Math.floor(n / 3)], P[Math.floor((2 * n) / 3)]) : null;
    return { segs, poly: closed ? P.slice(0, -1) : P, closed, circle, arc: o.type === 'ARC' };
  },

  /* ---------- budama ve uzatma ---------- */

  trimExtendTap(X, Y) {
    if (!this.eBound) {
      const b = this.objectAt(X, Y);
      if (!b) return App.toast('Önce sınır olacak bir çizgiye dokun');
      this.eBound = b;
      App.hint('dwgsinir', this.etype === 'trim' ? 'Şimdi kesilip atılacak parçaya dokun' : 'Şimdi uzatılacak çizginin ucuna dokun');
      return this.draw();
    }
    const r = this.ownSegAt(X, Y);
    if (!r || r.d === this.eBound.d) { this.eBound = null; this.draw(); return App.toast(r ? 'Sınırın kendisi düzenlenemez' : 'Sınır bırakıldı'); }
    if (this.etype === 'trim') this.trim(r); else this.extend(r, this.toWorld(X, Y));
  },

  /* Dokunulan parçayı sınırla kesişen iki nokta arasından (ya da uca kadar) siler. */
  trim(r) {
    const { pts, closed } = polyOf(r.d);
    const P = closed ? [...pts, pts[0]] : pts;
    const n = P.length - 1;
    const cuts = [];
    for (let i = 0; i < n; i++) {
      for (const bs of this.eBound.segs) {
        const x = segX(P[i], P[i + 1], bs.a, bs.b);
        if (x && x.t > 1e-9 && x.t < 1 - 1e-9 && x.u >= -1e-9 && x.u <= 1 + 1e-9) cuts.push(i + x.t);
      }
    }
    cuts.sort((a, b) => a - b);
    const s = r.i + r.t;
    const lo = cuts.filter((c) => c < s).pop();
    const hi = cuts.find((c) => c > s);
    let parts;
    if (closed) {
      if (cuts.length < 2) return App.toast('Kapalı şekli kesmek için sınır onu iki yerden kesmeli');
      const L = lo ?? cuts[cuts.length - 1] - n;
      const H = hi ?? cuts[0] + n;
      parts = [slicePoly([...P, ...P.slice(1)], H, L + n)];
    } else {
      if (lo === undefined && hi === undefined) return App.toast('Bu çizgi sınırla kesişmiyor');
      parts = [];
      if (lo !== undefined) parts.push(slicePoly(P, 0, lo));
      if (hi !== undefined) parts.push(slicePoly(P, hi, n));
    }
    this.history.push();
    const k = this.draws.indexOf(r.d);
    this.draws.splice(k, 1, ...parts.filter((p) => polyLen(p) > 1e-9).map((p) => setPoly({ col: r.d.col }, p, false)));
    this.saveDraws();
  },

  /* Açık çizginin dokunulan ucunu sınıra kadar uzatır. */
  extend(r, w) {
    const { pts, closed } = polyOf(r.d);
    if (closed) return App.toast('Kapalı şekil uzatılamaz');
    const start = dist(w, pts[0]) < dist(w, pts[pts.length - 1]);
    const E = start ? pts[0] : pts[pts.length - 1];
    const F = start ? pts[1] : pts[pts.length - 2];
    const far = [E[0] + (E[0] - F[0]), E[1] + (E[1] - F[1])];
    let best = Infinity;
    for (const bs of this.eBound.segs) {
      const x = segX(E, far, bs.a, bs.b);   // t birimi: son parçanın boyu
      if (x && x.t > 1e-9 && x.u >= -1e-6 && x.u <= 1 + 1e-6) best = Math.min(best, x.t);
    }
    if (best === Infinity) return App.toast('Bu yönde sınıra ulaşmıyor');
    this.history.push();
    const p = [E[0] + (E[0] - F[0]) * best, E[1] + (E[1] - F[1]) * best];
    const np = [...pts];
    np[start ? 0 : np.length - 1] = p;
    setPoly(r.d, np, false);
    this.saveDraws();
  },

  /* ---------- öteleme ---------- */

  offsetTap(X, Y) {
    if (!this.eOff) {
      const o = this.objectAt(X, Y);
      if (!o) return App.toast('Ötelenecek çizgiye dokun');
      this.eOff = o;
      App.hint('dwgotele', 'Kopyanın gideceği tarafa dokun');
      return this.draw();
    }
    const o = this.eOff;
    this.eOff = null;
    const D = this.wLen(this.editValue());
    const w = this.toWorld(X, Y);
    let shape;
    if (o.circle && (o.d ? o.d.t === 'circle' || o.d.t === 'arc' : true)) {
      const nr = o.circle.r + (dist(w, o.circle.c) > o.circle.r ? D : -D);
      if (nr <= 0) { this.draw(); return App.toast('Mesafe yarıçaptan büyük; içe ötelenemez'); }
      const sc = (p) => [o.circle.c[0] + ((p[0] - o.circle.c[0]) * nr) / o.circle.r, o.circle.c[1] + ((p[1] - o.circle.c[1]) * nr) / o.circle.r];
      const isArc = o.d ? o.d.t === 'arc' : o.arc;
      if (!isArc) shape = { t: 'circle', c: o.circle.c, r: nr };
      else {
        const P = o.d ? o.d.pts : [o.poly[0], o.poly[o.poly.length >> 1], o.poly[o.poly.length - 1]];
        shape = { t: 'arc', pts: P.map(sc) };
      }
    } else {
      // Tarafı, dokunulan yere en yakın parçaya göre bul
      let best = null;
      let bd = Infinity;
      for (const sg of o.segs) { const f = projSeg(w, sg.a, sg.b); if (f.d < bd) { bd = f.d; best = sg; } }
      const side = Math.sign((best.b[0] - best.a[0]) * (w[1] - best.a[1]) - (best.b[1] - best.a[1]) * (w[0] - best.a[0])) || 1;
      shape = setPoly({}, offsetPoly(o.poly, o.closed, side * D), o.closed);
    }
    this.addShape(shape);
  },

  /* ---------- köşe yuvarlatma / kırpma ---------- */

  cornerTap(X, Y) {
    const r = this.ownSegAt(X, Y);
    if (!r) return App.toast('Kendi çizdiğin bir çizgiye dokun');
    if (!this.eFirst) { this.eFirst = r; return this.draw(); }
    const f = this.eFirst;
    this.eFirst = null;
    if (f.d === r.d && f.i === r.i) { this.draw(); return App.toast('İkinci olarak başka bir çizgiye dokun'); }
    const P = lineX(f.a, f.b, r.a, r.b);
    if (!P) { this.draw(); return App.toast('Çizgiler paralel; köşe yok'); }
    // Her çizginin dokunulan tarafı korunur
    const dir = (s) => unit(dist(s.q, P) > 1e-9 ? [s.q[0] - P[0], s.q[1] - P[1]] : [s.b[0] - s.a[0], s.b[1] - s.a[1]]);
    const u1 = dir(f);
    const u2 = dir(r);
    const th = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
    if (th < 1e-3 || th > Math.PI - 1e-3) { this.draw(); return App.toast('Çizgiler aynı doğrultuda; köşe yok'); }
    const V = this.wLen(this.editValue());
    const fillet = this.etype === 'fillet';
    const t = fillet ? V / Math.tan(th / 2) : V;
    const T1 = [P[0] + u1[0] * t, P[1] + u1[1] * t];
    const T2 = [P[0] + u2[0] * t, P[1] + u2[1] * t];
    const reach = (s, u) => Math.max(...[s.a, s.b].map((p) => (p[0] - P[0]) * u[0] + (p[1] - P[1]) * u[1]));
    if (t > reach(f, u1) + 1e-9 || t > reach(r, u2) + 1e-9) { this.draw(); return App.toast(fillet ? 'Yarıçap bu çizgiler için çok büyük' : 'Mesafe bu çizgiler için çok büyük'); }
    let mid = [];
    if (fillet && V > 0) {
      const bis = unit([u1[0] + u2[0], u1[1] + u2[1]]);
      const C = [P[0] + (bis[0] * V) / Math.sin(th / 2), P[1] + (bis[1] * V) / Math.sin(th / 2)];
      mid = [[C[0] - bis[0] * V, C[1] - bis[1] * V]];
    }
    const joint = t > 0 ? [T1, ...mid, T2] : [P];   // köşenin yerine gelecek noktalar (T1 tarafından T2'ye)
    if (f.d === r.d) {
      const first = this.adjacentFirst(f, r);
      if (!first) { this.draw(); return App.toast('Aynı çoklu çizgide bitişik iki parçaya dokun'); }
      this.history.push();
      this.cornerSamePoly(f, first, joint);
    } else {
      const k1 = this.endIndex(f, P);
      const k2 = this.endIndex(r, P);
      if (k1 < 0 || k2 < 0) { this.draw(); return App.toast('Çoklu çizginin ortasındaki köşe için iki parçası da aynı çizgide olmalı'); }
      this.history.push();
      this.setVertex(f.d, k1, t > 0 ? T1 : P);
      this.setVertex(r.d, k2, t > 0 ? T2 : P);
      if (t > 0) this.draws.push(mid.length ? { t: 'arc', pts: joint, col: f.d.col } : { t: 'line', pts: [T1, T2], col: f.d.col });
    }
    this.saveDraws();
  },

  /* Ayrı çizgilerde köşeye yakın uç: açık çizginin ucu değilse −1 */
  endIndex(s, P) {
    const { pts, closed } = polyOf(s.d);
    const k = dist(pts[s.i], P) <= dist(pts[(s.i + 1) % pts.length], P) ? s.i : (s.i + 1) % pts.length;
    return closed || (k !== 0 && k !== pts.length - 1) ? -1 : k;
  },

  setVertex(d, k, p) {
    const np = [...polyOf(d).pts];
    np[k] = p;
    setPoly(d, np, false);
  },

  /* Aynı çoklu çizgideki iki parça bitişikse sıradaki ilkini döndürür */
  adjacentFirst(f, r) {
    const { pts, closed } = polyOf(f.d);
    const segs = closed ? pts.length : pts.length - 1;
    return (f.i + 1) % segs === r.i ? f : (r.i + 1) % segs === f.i ? r : null;
  },

  /* Aynı çoklu çizgide ortak köşe yuvarlatılır ya da kırpılır. joint f tarafından r tarafına sıralı. */
  cornerSamePoly(f, first, joint) {
    const { pts, closed } = polyOf(f.d);
    const k = (first.i + 1) % pts.length;   // ortak köşe
    const mids = joint.length === 3 ? arc3Pts(...joint) : joint;   // yay çoklu çizgide noktalarla
    const np = [...pts];
    np.splice(k, 1, ...(first === f ? mids : [...mids].reverse()));
    setPoly(f.d, np, closed);
  },

  /* ---------- kopyala, döndür, ayna, ölçekle, dizi ---------- */

  async transformTap(X, Y) {
    const t = this.etype;
    if (!this.eSel) {
      const i = this.drawAt(X, Y);
      if (i < 0) return App.toast('Kendi çizdiğin bir nesneye dokun');
      this.eSel = { d: this.draws[i], base: this.nextPoint(X, Y), pts: [] };
      if (t === 'array') return this.arrayAsk();
      App.hint('dwgsec-' + t, { copy: 'Şimdi yeni yerine dokun', rotate: 'Şimdi dönme merkezine dokun', mirror: 'Ayna çizgisinin ilk noktasına dokun', scale: 'Şimdi ölçek merkezine dokun' }[t]);
      return this.draw();
    }
    const sel = this.eSel;
    const p = this.nextPoint(X, Y);
    if (t === 'copy') {
      const dx = p[0] - sel.base[0];
      const dy = p[1] - sel.base[1];
      return this.addCopy(transformShape(sel.d, (q) => [q[0] + dx, q[1] + dy]));
    }
    if (t === 'array') return this.arrayMake(p);
    if (t === 'mirror' && !sel.pts.length) { sel.pts.push(p); return this.draw(); }
    this.eSel = null;
    if (t === 'rotate' || t === 'scale') {
      const v = parseFloat(String(await App.ask(t === 'rotate' ? 'Açı (derece, saat tersine +)' : 'Ölçek katsayısı (ör. 2 ya da 0,5)', localStorage.getItem('dwgduz:' + t) || '') || '').replace(',', '.'));
      if (!Number.isFinite(v) || (t === 'scale' && v <= 0)) { this.draw(); return App.toast('Geçerli bir sayı yaz'); }
      localStorage.setItem('dwgduz:' + t, String(v));
      const a = (v * Math.PI) / 180;
      const f = t === 'rotate'
        ? (q) => [p[0] + (q[0] - p[0]) * Math.cos(a) - (q[1] - p[1]) * Math.sin(a), p[1] + (q[0] - p[0]) * Math.sin(a) + (q[1] - p[1]) * Math.cos(a)]
        : (q) => [p[0] + (q[0] - p[0]) * v, p[1] + (q[1] - p[1]) * v];
      return this.replaceShape(sel.d, transformShape(sel.d, f, t === 'scale' ? v : 1, t === 'scale'));
    }
    // Ayna: iki noktadan geçen doğruya göre yansıma
    const [a, b] = [sel.pts[0], p];
    if (!dist(a, b)) { this.draw(); return App.toast('Ayna çizgisi için iki ayrı nokta gerekli'); }
    const u = unit([b[0] - a[0], b[1] - a[1]]);
    const f = (q) => {
      const k = (q[0] - a[0]) * u[0] + (q[1] - a[1]) * u[1];
      const m = [a[0] + u[0] * k, a[1] + u[1] * k];
      return [2 * m[0] - q[0], 2 * m[1] - q[1]];
    };
    const keep = await App.choose('Asıl çizim kalsın mı?', [
      { icon: 'copy', text: 'Kalsın (ayna kopya ekle)', value: 'keep' },
      { icon: 'trash', text: 'Silinsin', value: 'del' },
    ]);
    if (!keep) return this.draw();
    const m = transformShape(sel.d, f, 1, false);
    if (keep === 'keep') this.addCopy(m); else this.replaceShape(sel.d, m);
  },

  addCopy(o) {
    this.history.push();
    this.draws.push(o);
    this.saveDraws();
  },

  replaceShape(d, o) {
    this.history.push();
    this.draws.splice(this.draws.indexOf(d), 1, o);
    this.saveDraws();
  },

  /* Dizi: sütun adedi ve aralığı (istenirse satır), sonra yöne dokunulur */
  async arrayAsk() {
    const f = (label, key, def) => {
      const inp = el('input', { inputmode: 'decimal', value: localStorage.getItem('dwgdizi:' + key) || def });
      return [el('label', { text: label }), inp];
    };
    const [l1, n] = f('Adet (yöne doğru)', 'n', '5');
    const [l2, gap] = f(`Aralık (${this.unit})`, 'gap', '');
    const [l3, rows] = f('Satır sayısı (tek sıra için 1)', 'rows', '1');
    const [l4, rgap] = f(`Satır aralığı (${this.unit})`, 'rgap', '');
    const ok = await App.modal(el('div', {}, l1, n, l2, gap, l3, rows, l4, rgap), [{ text: 'Vazgeç', value: false }, { text: 'Tamam', value: true, primary: true }]);
    const num = (inp) => parseFloat(inp.value.replace(',', '.'));
    const A = { n: Math.round(num(n)), gap: num(gap), rows: Math.max(1, Math.round(num(rows)) || 1), rgap: num(rgap) || 0 };
    if (!ok || !(A.n >= 1) || !(A.gap > 0) || (A.rows > 1 && !(A.rgap > 0))) { this.eSel = null; this.draw(); return ok && App.toast('Adet ve aralık gerekli'); }
    if (A.n * A.rows > 400) { this.eSel = null; return App.toast('En fazla 400 kopya'); }
    for (const [k, inp] of [['n', n], ['gap', gap], ['rows', rows], ['rgap', rgap]]) localStorage.setItem('dwgdizi:' + k, inp.value);
    this.eSel.arr = A;
    App.toast('Dizinin yönünü göstermek için dokun');
    this.draw();
  },

  /* Sütunlar dokunulan yöne, satırlar onun soluna dizilir. */
  arrayMake(p) {
    const sel = this.eSel;
    this.eSel = null;
    const u = unit([p[0] - sel.base[0], p[1] - sel.base[1]]);
    const v = [-u[1], u[0]];
    const A = sel.arr;
    const gap = this.wLen(A.gap);
    const rgap = this.wLen(A.rgap);
    this.history.push();
    for (let r = 0; r < A.rows; r++) {
      for (let c = 0; c < A.n; c++) {
        if (!r && !c) continue;
        const dx = u[0] * gap * c + v[0] * rgap * r;
        const dy = u[1] * gap * c + v[1] * rgap * r;
        this.draws.push(transformShape(sel.d, (q) => [q[0] + dx, q[1] + dy]));
      }
    }
    this.saveDraws();
  },

  /* Seçilen sınır, ilk çizgi ya da ötelenecek nesne vurgulanır */
  drawEditMarks(g, S) {
    if (this.eSel) {
      this.paintShape(g, { ...this.eSel.d, col: '#ff9100' }, S, false);
      for (const q of [this.eSel.base, ...this.eSel.pts]) dotAt(g, S(q), 6, '#ff9100');
    }
    const segs = this.eBound ? this.eBound.segs : this.eOff ? this.eOff.segs : this.eFirst ? [this.eFirst] : [];
    if (!segs.length) return;
    g.strokeStyle = '#ff9100';
    g.lineWidth = 5;
    g.globalAlpha = 0.8;
    g.beginPath();
    for (const sg of segs) { g.moveTo(...S(sg.a)); g.lineTo(...S(sg.b)); }
    g.stroke();
    g.globalAlpha = 1;
  },
});
