# Tarayıcı performans karşılaştırması

> Ölçüm tarihi: 2026-11-29T15:47:06.917Z · Nexora 1.3.0.0 · win32 10.0.26200 (x64)

Bu rapor `npm run perf:compare` ile aynı makinede, geçici profillerle, harici ağ ve eklenti olmadan üretilmiştir. Tüm sayılar **düşük daha iyidir**. Kapsam üç tarayıcıdır: Nexora, Microsoft Edge ve Google Chrome. Bu turda üçü de ölçüldü. Edge, Chromium/Blink tabanlı olduğu için Chrome ölçülemediğinde Blink vekili olarak kullanılır; bu turdaki Edge vekil sonucu Chrome ölçümünün yerine geçmez.

| Tarayıcı | Durum | Sürüm / not |
| --- | --- | --- |
| Nexora (paketli) | ölçüldü | 1.3.0.0 |
| Microsoft Edge | ölçüldü | 158.0.4370.45 · Blink vekili |
| Google Chrome | ölçüldü | 158.0.8127.89 |

## Yöntem

- **Açılış:** Her tarayıcı 3 kez yeni profille soğuk başlatıldı; ilk sayfanın `document.readyState === 'complete'` olmasına kadar geçen süre ölçüldü. Tablo medyan, en iyi ve en kötü değeri gösterir.
- **Bellek:** Aynı yerel HTML örneğinden 20 sekme açıldı; Windows işlem ağacının toplam çalışma kümesi ve CDP işlem türüne göre renderer çalışma kümesi kaydedildi. Sekme başına değer renderer toplamı / açık sekmedir.
- **CPU:** 20 sekme saniyede bir DOM güncellerken 10 sn boyunca tüm tarayıcı süreçlerinin kullanıcı+çekirdek CPU zamanı ölçüldü. Yüzde, tek çekirdeği 100 kabul eder.
- **JS yığını:** Her sekmede CDP `Performance.getMetrics` ile `JSHeapUsedSize` okundu; medyan sekme başına değer verildi.

## Sonuçlar

### Açılış süresi

| Tarayıcı | Medyan | En iyi | En kötü | Göreli |
| --- | ---: | ---: | ---: | --- |
| Nexora (paketli) | 834 ms | 732 ms | 1154 ms | 1.33× |
| Microsoft Edge | 1047 ms | 967 ms | 1248 ms | 1.67× |
| Google Chrome | 628 ms | 621 ms | 696 ms | 1× |

### Sekme belleği

| Tarayıcı | Toplam çalışma kümesi | Renderer toplamı | Sekme başına renderer | JS yığını (medyan/sekme) | Süreç |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nexora (paketli) | 2095.65 MiB | 1782.39 MiB | 89.12 MiB (1.56×) | 0.85 MiB | 24 |
| Microsoft Edge | 1541.14 MiB | 1141.76 MiB | 57.09 MiB (1×) | 0.55 MiB | 32 |
| Google Chrome | 1534.97 MiB | 1214.58 MiB | 60.73 MiB (1.06×) | 0.55 MiB | 31 |

### CPU (sabit yük)

| Tarayıcı | CPU zamanı | Tek çekirdek | Tüm çekirdekler | CDP görev süresi | Grafik |
| --- | ---: | ---: | ---: | ---: | --- |
| Nexora (paketli) | 0.09 sn | 0.9% (1×) | 0.22% | 9.27 ms | █░░░░░░░░░░░░░░░░░░░░░░░ |
| Microsoft Edge | 0.88 sn | 8.79% (9.77×) | 2.2% | 9.88 ms | ███████░░░░░░░░░░░░░░░░░ |
| Google Chrome | 3.02 sn | 30.18% (33.53×) | 7.55% | 9.29 ms | ████████████████████████ |

## Yorum

- En hızlı soğuk açılış: **Google Chrome** (628 ms).
- Sekme başına en düşük renderer belleği: **Microsoft Edge** (57.09 MiB).
- Sabit yükte en düşük CPU: **Nexora (paketli)** (0.9% tek çekirdek).
- Nexora, aynı Blink motorunu kullandığı için saf sayfa işleme performansı benzerdir; farklar kabuk, arayüz ve arka plan servislerinden kaynaklanır.
- Sekme belleği iyileştirmesi: arka plan sekmelerinin `WebContentsView`’leri görünüm hiyerarşisinden ayrılır; yalnızca etkin ve bölünmüş ekrandaki görünümler kompozitör yüzeyi tutar. Sayfa durumu ve `WebContents` korunur.
- Bu veriler Chrome kopyası iddiası değil, [konumlandırma](konumlandirma.md) belgesindeki niş kullanıcı için açılış/CPU/iş akışı kanıtıdır; kalan bellek farkı iyileştirme alanı olarak açıkça durur.
- Edge/Chrome, uzun süredir olgunlaştırılmış süreç birleştirme ve arka plan planlamasına sahiptir; Nexora ölçümleri bu olgunluk seviyesinin hedef değildir, iyileştirme alanlarını gösterir.

## Sınırlar

- Tek makine, tek kullanıcı oturumu ve sınırlı tekrar sayısı; sonuçlar genel bir ürün sıralaması değildir.
- CPU ve bellek Windows işlem sayaçlarından, JS yığını CDP’den gelir; farklı yöntemlerdir ve birbirleriyle toplanmamalıdır.
- Gerçek günlük kullanımda eklentiler, senkronizasyon, uzantı servisleri, GPU sürücüsü ve ağ koşulları sonuçları değiştirir.
- Ölçüm sırasında arka plan güncellemeleri ve telemetri devre dışı bırakıldı; Nexora’da güncelleme denetimi zaten yalnızca geçerli HTTPS feed varsa çalışır.

Ham veri: [`performans-karsilastirma.json`](performans-karsilastirma.json) · betik: [`scripts/compare-browsers.js`](../scripts/compare-browsers.js) · konumlandırma: [`konumlandirma.md`](konumlandirma.md)
