"""Uygulamada kullanılan Tabler simgelerinden küçük bir yazı tipi üretir.

Kullanım: python3 tools/ikonlar.py <tabler-icons-webfont/dist klasörü>
(npm i @tabler/icons-webfont ile indirilir.) Yeni simge eklediğinde yeniden çalıştır.
Çıktı: app/src/main/assets/www/lib/icons/icons.ttf ve icons.css
"""
import pathlib
import re
import sys

from fontTools import subset

ROOT = pathlib.Path(__file__).resolve().parent.parent
WWW = ROOT / 'app/src/main/assets/www'
OUT = WWW / 'lib/icons'

dist = pathlib.Path(sys.argv[1])
css = (dist / 'tabler-icons.css').read_text()
codes = dict(re.findall(r'\.ti-([a-z0-9-]+):before\s*\{\s*content:\s*"\\([0-9a-f]+)"', css))

# Kaynaklardaki tüm 'ad' dizgileri ve ti-ad sınıfları; Tabler'da olanlar alınır.
text = ''.join(p.read_text() for p in [*WWW.glob('js/*.js'), WWW / 'index.html'])
used = sorted({n for n in re.findall(r"'([a-z0-9-]+)'|ti-([a-z0-9-]+)", text) for n in n if n in codes})

OUT.mkdir(parents=True, exist_ok=True)
opts = subset.Options()
opts.layout_features = []
font = subset.load_font(str(dist / 'fonts/tabler-icons.ttf'), opts)
sub = subset.Subsetter(opts)
sub.populate(unicodes=[int(codes[n], 16) for n in used])
sub.subset(font)
subset.save_font(font, str(OUT / 'icons.ttf'), opts)

rules = '\n'.join(f'.ti-{n}:before {{ content: "\\{codes[n]}"; }}' for n in used)
(OUT / 'icons.css').write_text(
    '/* tools/ikonlar.py ile üretildi — elle düzenleme. Tabler Icons (MIT) */\n'
    '@font-face { font-family: "tabler-icons"; src: url("icons.ttf") format("truetype"); }\n'
    '.ti { font-family: "tabler-icons" !important; speak: none; font-style: normal; font-weight: normal; '
    'font-variant: normal; text-transform: none; line-height: 1; -webkit-font-smoothing: antialiased; }\n'
    + rules + '\n')
print(len(used), 'simge:', ' '.join(used))
