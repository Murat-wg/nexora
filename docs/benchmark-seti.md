# Nexora standart benchmark seti

> Ölçüm tarihi: 2026-12-02T11:00:02.976Z · Nexora 1.3.0.0 · win32 10.0.26200 (x64)

Bu rapor `npm run bench:standard` ile aynı makinede, geçici profillerle, harici ağ ve eklenti olmadan üretilmiştir. Tüm sayılar **yüksek daha iyidir**. Dizin, varsa Nexora; yoksa ilk ölçülen tarayıcı 100 kabul edilerek hesaplanır.

| Tarayıcı | Durum | Sürüm / not |
| --- | --- | --- |
| Nexora (paketli) | ölçüldü | 1.3.0.0 |
| Microsoft Edge | ölçüldü | 158.0.4370.45 |
| Google Chrome | ölçüldü | 158.0.8127.89 |

## Yöntem

- Her senaryo 3 kez, her tekrar için sayfa yeniden yüklenerek 2000 ms boyunca çalıştırıldı; tabloda medyan kullanılır.
- Senaryolar yerel bir HTTP fixture sunucusundan gelir; dış ağ isteği, eklenti ve gerçek kullanıcı profili yoktur.
- **DOM güncelleme:** 300 satırın her turda yeniden yazılması; işlem/sn.
- **JS hesaplama:** tam sayı, tipik dizi, metin ve sıralama iş yükü; puan (yaklaşık iç işlem/sn).
- **Canvas çizim:** kare başına 200 daire; FPS.
- **Yerleşim (layout):** 200 satırda yazma/okuma dönüşümlü zorunlu yerleşim; işlem/sn.
- Arka plan zamanlayıcı ve pencere kısıtlamaları Chromium anahtarlarıyla azaltıldı; yine de sonuçlar pencere görünürlüğüne ve vsync’e duyarlıdır.

## Sonuçlar

| Tarayıcı | DOM (işlem/sn) | JS (puan) | Canvas (FPS) | Yerleşim (işlem/sn) | Dizin |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nexora (paketli) | 54.251 | 34.658.410 | 75,3 | 1.244.038 | 100 |
| Microsoft Edge | 53.978 | 39.962.036 | 75,1 | 1.417.100 | 106,8 |
| Google Chrome | 45.590 | 36.576.225 | 75,7 | 1.138.300 | 95 |

## Yorum

- En yüksek DOM güncelleme: **Nexora (paketli)** (54.251 işlem/sn).
- En yüksek JS hesaplama: **Microsoft Edge** (39.962.036 puan).
- En yüksek Canvas çizim: **Google Chrome** (75,7 FPS).
- En yüksek Yerleşim (layout): **Microsoft Edge** (1.417.100 işlem/sn).
- Göreli dizin tabanı: **Nexora (paketli)** = 100.

## Sınırlar

- Bu set resmî Speedometer, JetStream veya MotionMark sonuçları değildir; aynı fikirlere dayanan yerel ve tekrarlanabilir sentetik bir settir.
- Tek makine ve tek oturum; arka plan yükleri, güç profili ve sürücüler sonuçları değiştirir.
- Canvas FPS’i pencere görünürlüğüne ve vsync’e bağlıdır; CI ortamında dalgalanabilir.
- JS ve yerleşim senaryoları tek iş parçacığında çalışır; tarayıcıların süreç/izolasyon mimarisi tam yansıtılmaz.
- Sonuçlar genel bir ürün sıralaması değildir; aynı makinede tekrarlanan turlar arasındaki farkı gösterir.

Ham veri: [`benchmark-seti.json`](benchmark-seti.json) · betik: [`scripts/benchmark-suite.js`](../scripts/benchmark-suite.js)
