# Belge

Kutlu Elektromekanik — telefonda PDF, Word ve Excel okuma/düzeltme uygulaması (Android).

## Özellikler
- **PDF:** görüntüleme, arama, yazı notu, kalem, imza/kaşe kitaplığı, sayfa döndürme/silme/sıralama, birleştirme, fotoğraf ekleme, sayfa ayırma, küçültme
- **Fotoğraftan PDF:** kamera/galeri, köşelerden düzeltme, belge modu
- **Word (.docx):** metin düzeltme, bul/değiştir; biçim, tablo, resim, üst/alt bilgi korunur
- **Excel (.xlsx/.xlsm):** hücre değeri ve formül düzeltme, satır ekleme/silme (formüller kayar); biçimler korunur, formüller ekranda hesaplanır
- **DWG/DXF:** görüntüleme, katmanlar, uzunluk ölçme (uç noktaya yapışır), görünümü PDF yapma
- Yeni boş Word/Excel, son açılanlar, Kaydet / Farklı kaydet / Paylaş, iki parmakla yakınlaştırma
- Dosya yöneticisinden "Birlikte aç → Belge"

## Kurulum
`main` dalına her yüklemede GitHub Actions APK'yı derler. **Releases** bölümünden `Belge.apk` dosyasını telefona indirip kur.

## Yapı
- `app/src/main/java/.../MainActivity.kt` — WebView kabuğu, dosya açma/kaydetme köprüsü
- `app/src/main/assets/www/` — arayüz (`js/core.js`, `js/pdf-editor.js`, `js/scan.js`, `js/word-editor.js`, `js/excel-editor.js`, `js/dwg-viewer.js`)
- `assets/www/lib/` — pdf.js, pdf-lib, JSZip, SheetJS, DejaVu Sans yazı tipi, libredwg-web (GPL-3.0, DWG okuma)
