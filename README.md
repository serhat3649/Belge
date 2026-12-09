# Belge

Kutlu Elektromekanik — telefonda PDF, Word ve Excel okuma/düzeltme uygulaması (Android).

## Özellikler
- **PDF:** görüntüleme, arama, yazı notu, kalem, imza/kaşe kitaplığı, sayfa döndürme/silme/sıralama, birleştirme, fotoğraf ekleme, sayfa ayırma, küçültme
- **Belge tarama:** kamera/galeri, köşelerden düzeltme, belge modu; kaydederken biçim: PDF, aranabilir PDF, Word (yazı tanıma), JPG
- **Yazı tanıma (OCR):** Türkçe, internetsiz (Tesseract); taranmış PDF'ten metin, Word ya da aranabilir PDF
- **Ana ekran:** yıldızlı dosyalar en üstte, koyu tema, ekran döndürme kilidi (Ayarlar)
- **Zip:** içindeki PDF/Word/Excel/DWG dosyalarını açma
- **Word (.docx):** metin düzeltme, kalın/italik/altı çizili, tabloya satır ekleme/silme, bul/değiştir, PDF'e çevirme; biçim, tablo, resim, üst/alt bilgi korunur
- **Excel (.xlsx/.xlsm):** hücre değeri ve formül düzeltme, basılı tutup kaydırarak çoklu seçim (toplam/ortalama), otomatik toplam, fırça gibi dolgu (basılı tut: renk), kalın/dolgu rengi, satır/sütun ekleme-silme (formüller kayar), sıralama, filtre, başlık sabitleme (dondurma), hücre birleştirme, kenarlık, PDF'e çevirme; formüller ekranda hesaplanır
- **DWG/DXF:** katmanlar, nesne bilgisi ve koordinat, ölçüler (hizalı, doğrusal, açı, yarıçap, çap, yay boyu, üç noktalı yay, alan), uç/orta/kesişim/dik/çizgi üstü yakalama, ölçü kutusu (uzunluk+açı, genişlik×yükseklik, yarıçap, koordinat) ve Dik (ORTHO), üstüne çizim (çoklu çizgi, çizgi, metin, daire, yay, dikdörtgen, elips, taslak, akıllı kalem, multileader, revizyon bulutu, bölme, tarama) düzenleme (budama, uzatma, öteleme, köşe yuvarlatma, köşe kırpma, kopyala, döndür, ayna, ölçekle, dizi), ölçü toplamı, ölçek tanıtma, görünümü resim olarak paylaşma ve DXF'e aktarma, metraj (→ Excel), yazı arama, paftalar, kayıtlı görünümler, iki çizimi karşılaştırma, görünüm ve ölçekli PDF
- Araç düğmeleri ekranın altında (tek elle kullanım); her bölümde Geri/İleri ve Sil
- DWG'de basılı tutunca büyüteç; ölçü ve çizim noktaları basılı tutup kaydırılarak düzeltilir
- Telefonda dosya arama ve İndirilenler/WhatsApp belgeleri listesi (Tüm dosyalara erişim izniyle), yeni boş Word/Excel, son açılanlar, Kaydet / Farklı kaydet / Paylaş, iki parmakla yakınlaştırma
- Dosya yöneticisinden "Birlikte aç → Belge"

## Kurulum
`main` dalına her yüklemede GitHub Actions APK'yı derler. **Releases** bölümünden `Belge.apk` dosyasını telefona indirip kur.

## Yapı
- `app/src/main/java/.../MainActivity.kt` — WebView kabuğu, dosya açma/kaydetme köprüsü
- `app/src/main/assets/www/` — arayüz (`js/core.js`, `js/files.js`, `js/pdf-editor.js`, `js/scan.js`, `js/ocr.js`, `js/word-editor.js`, `js/excel-editor.js`, `js/dwg-scene.js`, `js/dwg-draw.js`, `js/dwg-viewer.js`, `js/dwg-edit.js`, `js/dwg-extra.js`)
- `assets/www/lib/` — pdf.js, pdf-lib, JSZip, SheetJS, DejaVu Sans yazı tipi, libredwg-web (GPL-3.0, DWG okuma), Tesseract.js (Apache-2.0, yazı tanıma), Tabler simgeleri (MIT; `tools/ikonlar.py` ile alt küme)
