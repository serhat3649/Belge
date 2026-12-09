/* Ana ekran: telefonda dosya arama ve İndirilenler (WhatsApp/Telegram belgeleri dahil). */
'use strict';

const Files = {
  query: '',
  showAll: false,

  init() {
    if (!Bridge.files) return;
    $('#searchBox').hidden = false;
    let timer = 0;
    $('#q').addEventListener('input', () => {
      clearTimeout(timer);
      $('#qx').hidden = !$('#q').value;
      timer = setTimeout(() => this.search($('#q').value.trim()), 350);
    });
    $('#qx').onclick = (e) => { e.preventDefault(); this.clear(); };
    this.refresh();
  },

  /* İzin yoksa izin kartı, varsa İndirilenler listesi */
  refresh() {
    if (!Bridge.files) return;
    if (!Bridge.hasFileAccess()) {
      $('#downloads').innerHTML = '';
      $('#downloads').append(el('div', { class: 'perm' },
        el('div', {}, el('b', { text: 'Telefondaki dosyaları göster' }),
          el('p', { text: 'İndirilenler ve WhatsApp belgelerini burada listelemek ve aramak için dosya erişimi izni gerekir. Dosyalar telefondan dışarı çıkmaz.' })),
        el('button', { class: 'on', onclick: () => Bridge.requestFileAccess() }, ic('lock-open'), el('span', { text: 'İzin ver' }))));
      return;
    }
    Bridge.findFiles('dl', '');
  },

  search(q) {
    this.query = q;
    $('#recent').hidden = $('#downloads').hidden = !!q;
    $('#results').innerHTML = '';
    if (!q) return;
    if (q.length < 2) return;
    if (!Bridge.hasFileAccess()) { $('#results').append(el('p', { class: 'hint', text: 'Arama için önce dosya erişimine izin ver.' })); return; }
    $('#results').append(el('p', { class: 'hint', text: 'Aranıyor…' }));
    Bridge.findFiles('q:' + q, q);
  },

  clear() {
    $('#q').value = '';
    $('#qx').hidden = true;
    this.search('');
  },

  /* Android'den sonuç: {files: [...], note: "boş kalırsa sebebi"} */
  onFiles(token, res) {
    const list = res.files;
    this.note = res.note;
    if (token === 'dl') return this.renderDownloads(list);
    if (token !== 'q:' + this.query) return;   // eski aramanın sonucu
    const box = $('#results');
    box.innerHTML = '';
    box.append(el('h2', { text: list.length ? `${list.length}${list.length >= 200 ? '+' : ''} sonuç` : 'Bulunamadı' }));
    if (!list.length) box.append(el('p', { class: 'hint', text: 'Taranan: ' + this.note }));
    list.forEach((f) => box.append(this.row(f)));
  },

  renderDownloads(list) {
    const box = $('#downloads');
    box.innerHTML = '';
    if (!list.length) {
      box.append(el('h2', { text: 'İndirilenler' }), el('div', { class: 'perm' },
        el('p', { text: 'İndirilenler ve WhatsApp klasörlerinde PDF, Word, Excel, DWG ya da zip bulunamadı. (' + this.note + ')' }),
        el('button', { onclick: () => { box.innerHTML = ''; this.refresh(); } }, ic('refresh'), el('span', { text: 'Yenile' }))));
      return;
    }
    const shown = this.showAll ? list : list.slice(0, 8);
    box.append(el('h2', { text: 'İndirilenler' }));
    shown.forEach((f) => box.append(this.row(f)));
    if (list.length > 8) {
      box.append(el('button', { class: 'more', onclick: () => { this.showAll = !this.showAll; this.renderDownloads(list); } },
        el('span', { text: this.showAll ? 'Daha az göster' : `Tümünü göster (${list.length})` })));
    }
  },

  row(f) {
    const sub = `${f.dir} · ${new Date(f.t).toLocaleDateString('tr-TR')} · ${fmtSize(f.size)}`;
    return el('div', { class: 'recent' },
      el('button', { class: 'open', onclick: () => App.openDoc(JSON.parse(Bridge.openPath(f.path))) },
        ic(ICON[kindOf({ name: f.name, mime: '' })] || 'file'),
        el('span', { class: 'nm' }, el('span', { text: f.name }), el('small', { text: sub }))));
  },
};
