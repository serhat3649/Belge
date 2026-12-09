/* DWG görüntüleyiciye ek: ölçü kutusu (yazarak çizim, koordinat, Dik), ölçü toplamı,
   ölçek tanıtma ve görünümü resim olarak paylaşma. */
'use strict';

const num = (s) => parseFloat(String(s).trim().replace(',', '.'));
const polar = (c, r, deg) => [c[0] + r * Math.cos((deg * Math.PI) / 180), c[1] + r * Math.sin((deg * Math.PI) / 180)];

Object.assign(DwgViewer.prototype, {
  /* ---------- ölçü kutusu ---------- */

  /* O anki araca ve konan nokta sayısına göre kutudaki alanlar */
  barSpec() {
    if (this.space !== this.dwg.model) return null;
    const { mode: m, dtype: t } = this;
    const n = this.pts.length;
    const L = this.unit;
    const xy = { key: 'xy', fields: ['X', 'Y'] };
    const la = { key: 'la', fields: [`Uzunluk (${L})`, 'Açı ° (boşsa dokun)'] };
    let spec = null;
    if (m === 'area') spec = n ? la : xy;
    else if (m === 'measure' && ['len', 'lin'].includes(this.mtype)) spec = n ? la : xy;
    else if (m === 'measure' && this.mtype === 'arc3') spec = xy;
    else if (m === 'draw') {
      if (t === 'line' || t === 'pline') spec = n ? la : xy;
      else if (t === 'rect') spec = n ? { key: 'wh', fields: [`Genişlik (${L})`, `Yükseklik (${L})`] } : xy;
      else if (t === 'circle') spec = n ? { key: 'r', fields: [`Yarıçap (${L})`, 'ya da çap'] } : xy;
      else if (t === 'ellipse') spec = n === 1 ? { key: 'ab', fields: ['Yatay yarı eksen', 'Düşey yarı eksen'] } : xy;
      else if (t === 'arc') spec = n === 1 ? { key: 'arc', fields: [`Yarıçap (${L})`, 'Baş. °', 'Bitiş °'] } : xy;
      else if (t === 'text' || t === 'leader') spec = xy;
    }
    if (!spec) return null;
    if (this.barXY) spec = xy;
    const orthoAble = m === 'area' || (m === 'measure' && ['len', 'lin'].includes(this.mtype)) || (m === 'draw' && (t === 'line' || t === 'pline'));
    return { ...spec, orthoAble, xyAble: spec.key !== 'xy' || this.barXY };
  },

  /* Kutu yalnız alanlar değişince yeniden kurulur (yazarken klavye kapanmasın). */
  updateBar() {
    const spec = this.barSpec();
    const key = spec ? [spec.key, spec.fields.join(), spec.orthoAble, this.ortho, this.barXY].join('|') : '';
    if (key === this.barKey) return;
    this.barKey = key;
    const bar = this.bar;
    bar.innerHTML = '';
    bar.hidden = !spec;
    if (!spec) return;
    this.barInputs = spec.fields.map((ph) => el('input', {
      placeholder: ph,
      inputmode: spec.key === 'xy' ? 'text' : 'decimal',
      enterkeyhint: 'done',
      onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); this.barSubmit(spec.key); } },
    }));
    const btn = (icon, title, on, fn) => {
      const b = el('button', { class: on ? 'on' : '', title, onmousedown: (e) => e.preventDefault(), onclick: fn }, ic(icon));
      return b;
    };
    bar.append(...this.barInputs);
    if (spec.xyAble) bar.append(btn('map-pin', 'Koordinatla nokta', this.barXY, () => { this.barXY = !this.barXY; this.draw(); }));
    if (spec.orthoAble) {
      bar.append(btn('border-corner-square', 'Dik çizim', this.ortho, () => {
        this.ortho = !this.ortho;
        localStorage.setItem('dwgDik', this.ortho ? '1' : '');
        App.toast(this.ortho ? 'Dik açık: yalnız yatay ve düşey' : 'Dik kapalı');
        this.draw();
      }));
    }
    bar.append(btn('check', 'Uygula', true, () => this.barSubmit(spec.key)));
  },

  barSubmit(key) {
    const v = this.barInputs.map((i) => num(i.value));
    const ok = (x) => Number.isFinite(x);
    const c = this.pts[this.pts.length - 1];
    const done = () => {
      this.barInputs.forEach((i) => { i.value = ''; });
      this.barXY = false;
      this.barInputs[0].focus();
    };
    if (key === 'xy') {
      if (!ok(v[0]) || !ok(v[1])) return App.toast('X ve Y yaz');
      done();
      return this.barPoint([v[0], v[1]]);
    }
    if (key === 'la') {
      if (!(v[0] > 0)) return App.toast('Uzunluk yaz');
      done();
      if (ok(v[1])) return this.barPoint(polar(c, this.wLen(v[0]), v[1]));
      this.pend = { len: this.wLen(v[0]) };
      return App.toast(`${this.lenText(this.pend.len)}: yönü göstermek için dokun`);
    }
    if (key === 'wh') {
      if (!(Math.abs(v[0]) > 0) || !(Math.abs(v[1]) > 0)) return App.toast('Genişlik ve yükseklik yaz');
      done();
      this.pend = { rect: [this.wLen(Math.abs(v[0])), this.wLen(Math.abs(v[1]))] };
      return App.toast('Dikdörtgenin açılacağı tarafa dokun');
    }
    let shape = null;
    if (key === 'r') {
      const r = v[0] > 0 ? v[0] : v[1] / 2;
      if (!(r > 0)) return App.toast('Yarıçap ya da çap yaz');
      shape = { t: 'circle', c, r: this.wLen(r) };
    } else if (key === 'ab') {
      if (!(v[0] > 0) || !(v[1] > 0)) return App.toast('İki ekseni de yaz');
      shape = { t: 'ellipse', pts: [c, [c[0] + this.wLen(v[0]), c[1]], [c[0], c[1] + this.wLen(v[1])]] };
    } else if (key === 'arc') {
      if (!(v[0] > 0) || !ok(v[1]) || !ok(v[2]) || v[1] === v[2]) return App.toast('Yarıçap ve iki farklı açı yaz');
      const r = this.wLen(v[0]);
      const sweep = (((v[2] - v[1]) % 360) + 360) % 360;   // saat tersine
      shape = { t: 'arc', pts: [polar(c, r, v[1]), polar(c, r, v[1] + sweep / 2), polar(c, r, v[2])] };
    }
    done();
    this.pts = [];
    this.addShape(shape);
  },

  barPoint(p) {
    if (this.mode === 'draw' || this.mode === 'area' || this.mode === 'measure') this.addPoint(p);
  },

  /* ---------- ölçü toplamı (Seç modunda ölçü etiketlerine dokunarak) ---------- */

  sumToggle(m) {
    const set = (this.sumSel ||= new Set());
    if (set.has(m)) set.delete(m); else set.add(m);
    if (!set.size) { this.sumSel = null; return this.closeCard(); }
    let len = 0;
    let area = 0;
    let per = 0;
    let other = 0;
    for (const ms of set) {
      const v = measureValue(ms);
      if (v.len !== undefined) len += v.len;
      else if (v.area !== undefined) { area += v.area; per += v.per; } else other++;
    }
    const k = this.dwg.unitMm / 1000;
    const rows = [['Seçili', `${set.size} ölçü`]];
    if (len) rows.push(['Toplam uzunluk', this.lenText(len)]);
    if (area) rows.push(['Toplam alan', `${fmtNum(area * k * k)} m²`], ['Toplam çevre', `${fmtNum(per * k)} m`]);
    if (other) rows.push(['Toplanmayan', `${other} (açı, yarıçap, çap)`]);
    this.card(rows, []);
    App.hint('dwgtoplam', 'Eklemek ya da çıkarmak için başka ölçü etiketlerine dokun');
    this.draw();
  },

  /* ---------- ölçek tanıtma ---------- */

  calibStart() {
    App.select('mode', null);
    this.setMode('calib');
  },

  calibTap(X, Y) {
    this.history.push();
    this.pts.push(this.nextPoint(X, Y));
    if (this.pts.length < 2) return this.draw();
    const [a, b] = this.pts;
    this.pts = [];
    this.draw();
    if (dist(a, b) < 1e-9) return App.toast('İki ayrı noktaya dokun');
    this.calibAsk(dist(a, b));
  },

  async calibAsk(d) {
    const val = el('input', { inputmode: 'decimal', placeholder: 'Örn: 90' });
    const unitSel = el('select');
    for (const u of ['mm', 'cm', 'm']) unitSel.append(el('option', { value: u, text: u }));
    unitSel.value = DISP_MM[this.unit] && this.unit !== 'inç' && this.unit !== 'ft' ? this.unit : 'cm';
    const ok = await App.modal(el('div', {}, el('label', { text: 'Bu iki nokta arası gerçekte ne kadar?' }), el('div', { class: 'row' }, val, unitSel)),
      [{ text: 'Vazgeç', value: false }, { text: 'Tamam', value: true, primary: true }]);
    const v = num(val.value);
    if (!ok) return this.setModeButton('pan');
    if (!(v > 0)) return App.toast('Geçerli bir uzunluk yaz');
    this.unit = unitSel.value;
    this.dwg.unitMm = (v * DISP_MM[this.unit]) / d;
    DwgStore.set(this.keys.unit, [this.unit, this.dwg.unitMm]);
    this.setModeButton('pan');
    App.toast(`Ölçek tanıtıldı: tüm ölçüler ${this.unit} olarak yeniden hesaplandı`);
  },

  /* ---------- görünümü resim olarak paylaş ---------- */

  async shareImage() {
    await App.busy(async () => {
      const k = Math.min(3, 1800 / Math.max(this.W, this.H));
      const img = this.renderTo(Math.round(this.W * k), Math.round(this.H * k), k);
      const lines = this.measures.map((ms, i) => `${i + 1}. ${MEASURE_NAME[ms.kind]}: ${measureGeom(ms, this.mfmt).label.replace(/\s*•\s*/g, '   ')}`);
      const shown = lines.slice(0, 15);
      if (lines.length > 15) shown.push(`… ve ${lines.length - 15} ölçü daha`);
      const f = Math.round(15 * k);
      const lh = Math.round(f * 1.5);
      const pad = Math.round(14 * k);
      const c = el('canvas');
      c.width = img.width;
      c.height = img.height + pad * 2 + lh * (1 + shown.length);
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0);
      g.fillStyle = '#d0d5dc';
      g.fillRect(0, img.height, c.width, Math.max(1, k));
      g.fillStyle = '#111111';
      g.textBaseline = 'top';
      g.font = `bold ${f}px DejaVu, sans-serif`;
      const date = new Date().toLocaleDateString('tr-TR');
      g.fillText(`${App.info.name}   •   ${date}`, pad, img.height + pad);
      g.font = `${f}px DejaVu, sans-serif`;
      shown.forEach((t, i) => g.fillText(t, pad, img.height + pad + lh * (i + 1)));
      const bytes = new Uint8Array(await (await new Promise((r) => c.toBlob(r, 'image/png'))).arrayBuffer());
      App.saving = 'export';
      Bridge.save(baseName(App.info.name) + '_olculer.png', 'image/png', bytes, 'share', null);
    });
  },
});
