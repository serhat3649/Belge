# Belge

Kutlu Elektromekanik — telefonda PDF, Word ve Excel okuma/düzeltme uygulaması (Android).

## Özellikler
- **PDF:** görüntüleme, arama, yazı notu, kalem, imza/kaşe kitaplığı, sayfa döndürme/silme/sıralama, birleştirme, fotoğraf ekleme, sayfa ayırma, küçültme
- **Fotoğraftan PDF:** kamera/galeri, köşelerden düzeltme, belge modu
- **Word (.docx):** metin düzeltme, kalın/italik/altı çizili, tabloya satır ekleme/silme, bul/değiştir, PDF'e çevirme; biçim, tablo, resim, üst/alt bilgi korunur
- **Excel (.xlsx/.xlsm):** hücre değeri ve formül düzeltme, kalın/dolgu rengi, satır/sütun ekleme-silme (formüller kayar), sıralama, PDF'e çevirme; formüller ekranda hesaplanır
- **DWG/DXF:** katmanlar, nesne bilgisi ve koordinat, uzunluk/alan ölçme, metraj (katman uzunlukları, blok adetleri → Excel), yazı arama, paftalar, çizgi tipleri, revizyon notu (bulut/ok/yazı), kayıtlı görünümler, iki çizimi karşılaştırma, görünüm ve ölçekli PDF
- Araç düğmeleri ekranın altında (tek elle kullanım); her bölümde 🗑 Sil
- DWG ölçümünde basılı tutunca büyüteç; ölçüler çizim üstünde kalıcı yazılır
- Yeni boş Word/Excel, son açılanlar, Kaydet / Farklı kaydet / Paylaş, iki parmakla yakınlaştırma
- Dosya yöneticisinden "Birlikte aç → Belge"

## Kurulum
`main` dalına her yüklemede GitHub Actions APK'yı derler. **Releases** bölümünden `Belge.apk` dosyasını telefona indirip kur.

## Yapı
- `app/src/main/java/.../MainActivity.kt` — WebView kabuğu, dosya açma/kaydetme köprüsü
- `app/src/main/assets/www/` — arayüz (`js/core.js`, `js/pdf-editor.js`, `js/scan.js`, `js/word-editor.js`, `js/excel-editor.js`, `js/dwg-scene.js`, `js/dwg-viewer.js`)
- `assets/www/lib/` — pdf.js, pdf-lib, JSZip, SheetJS, DejaVu Sans yazı tipi, libredwg-web (GPL-3.0, DWG okuma)
