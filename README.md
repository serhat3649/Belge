# Belge

Kutlu Elektromekanik — telefonda PDF, Word ve Excel okuma/düzeltme uygulaması (Android).

## Özellikler
- **PDF:** görüntüleme, yakınlaştırma, yazı notu, kalemle çizim, sayfa döndürme/silme/sıralama, PDF birleştirme
- **Word (.docx):** metin düzeltme; biçim, tablo, resim, üst/alt bilgi korunur
- **Excel (.xlsx/.xlsm):** hücre değeri ve formül düzeltme; renk, kenarlık, grafik korunur, formüller ekranda yeniden hesaplanır
- Kaydet (aynı dosyaya), Farklı kaydet, Paylaş
- Dosya yöneticisinden "Birlikte aç → Belge"

## Kurulum
`main` dalına her yüklemede GitHub Actions APK'yı derler. **Releases** bölümünden `Belge.apk` dosyasını telefona indirip kur.

## Yapı
- `app/src/main/java/.../MainActivity.kt` — WebView kabuğu, dosya açma/kaydetme köprüsü
- `app/src/main/assets/www/` — arayüz (`js/core.js`, `js/pdf-editor.js`, `js/word-editor.js`, `js/excel-editor.js`)
- `assets/www/lib/` — pdf.js, pdf-lib, JSZip, SheetJS, DejaVu Sans yazı tipi
