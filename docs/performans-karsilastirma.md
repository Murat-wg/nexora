# Tarayıcı performans karşılaştırması

> Ölçüm tarihi: 2026-11-29T14:52:01.641Z · Nexora 1.3.0.0 · win32 10.0.26200 (x64)

Bu rapor `npm run perf:compare` ile aynı makinede, geçici profillerle, harici ağ ve eklenti olmadan üretilmiştir. Tüm sayılar **düşük daha iyidir**. Edge, Chromium/Blink tabanlı olduğu için Chrome erişilemediğinde Chrome karşılaştırması için vekil olarak kullanılmıştır.

## Yöntem

- **Açılış:** Her tarayıcı 3 kez yeni profille soğuk başlatıldı; ilk sayfanın `document.readyState === 'complete'` olmasına kadar geçen süre ölçüldü. Tablo medyan, en iyi ve en kötü değeri gösterir.
- **Bellek:** Aynı yerel HTML örneğinden 20 sekme açıldı; Windows işlem ağacının toplam çalışma kümesi ve CDP işlem türüne göre renderer çalışma kümesi kaydedildi. Sekme başına değer renderer toplamı / açık sekmedir.
- **CPU:** 20 sekme saniyede bir DOM güncellerken 10 sn boyunca tüm tarayıcı süreçlerinin kullanıcı+çekirdek CPU zamanı ölçüldü. Yüzde, tek çekirdeği 100 kabul eder.
- **JS yığını:** Her sekmede CDP `Performance.getMetrics` ile `JSHeapUsedSize` okundu; medyan sekme başına değer verildi.

## Sonuçlar

### Açılış süresi

| Tarayıcı | Medyan | En iyi | En kötü | Göreli |
| --- | ---: | ---: | ---: | --- |
| Nexora (paketli) | 912 ms | 776 ms | 1091 ms | 1× |
| Microsoft Edge | 1732 ms | 1700 ms | 1860 ms | 1.9× |

### Sekme belleği

| Tarayıcı | Toplam çalışma kümesi | Renderer toplamı | Sekme başına renderer | JS yığını (medyan/sekme) | Süreç |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nexora (paketli) | 2041.49 MiB | 1763.28 MiB | 88.16 MiB (1.45×) | 0.85 MiB | 24 |
| Microsoft Edge | 1596.25 MiB | 1218.6 MiB | 60.93 MiB (1×) | 0.55 MiB | 31 |

### CPU (sabit yük)

| Tarayıcı | CPU zamanı | Tek çekirdek | Tüm çekirdekler | CDP görev süresi | Grafik |
| --- | ---: | ---: | ---: | ---: | --- |
| Nexora (paketli) | 0.06 sn | 0.6% (1×) | 0.15% | 1.75 ms | ██░░░░░░░░░░░░░░░░░░░░░░ |
| Microsoft Edge | 0.67 sn | 6.7% (11.17×) | 1.67% | 9.07 ms | ████████████████████████ |

## Yorum

- En hızlı soğuk açılış: **Nexora (paketli)** (912 ms).
- Sekme başına en düşük renderer belleği: **Microsoft Edge** (60.93 MiB).
- Sabit yükte en düşük CPU: **Nexora (paketli)** (0.6% tek çekirdek).
- Nexora, aynı Blink motorunu kullandığı için saf sayfa işleme performansı benzerdir; farklar kabuk, arayüz ve arka plan servislerinden kaynaklanır.
- Sekme belleği iyileştirmesi: arka plan sekmelerinin `WebContentsView`’leri görünüm hiyerarşisinden ayrılır; yalnızca etkin ve bölünmüş ekrandaki görünümler kompozitör yüzeyi tutar. Sayfa durumu ve `WebContents` korunur.
- Bu veriler Chrome kopyası iddiası değil, [konumlandırma](konumlandirma.md) belgesindeki niş kullanıcı için açılış/CPU/iş akışı kanıtıdır; kalan bellek farkı iyileştirme alanı olarak açıkça durur.
- Edge/Chrome, uzun süredir olgunlaştırılmış süreç birleştirme ve arka plan planlamasına sahiptir; Nexora ölçümleri bu olgunluk seviyesinin hedef değildir, iyileştirme alanlarını gösterir.
- Bu makinede bulunamayan tarayıcı: Google Chrome.

## Sınırlar

- Tek makine, tek kullanıcı oturumu ve sınırlı tekrar sayısı; sonuçlar genel bir ürün sıralaması değildir.
- CPU ve bellek Windows işlem sayaçlarından, JS yığını CDP’den gelir; farklı yöntemlerdir ve birbirleriyle toplanmamalıdır.
- Gerçek günlük kullanımda eklentiler, senkronizasyon, uzantı servisleri, GPU sürücüsü ve ağ koşulları sonuçları değiştirir.
- Ölçüm sırasında arka plan güncellemeleri ve telemetri devre dışı bırakıldı; Nexora’da güncelleme denetimi zaten yalnızca geçerli HTTPS feed varsa çalışır.

Ham veri: [`performans-karsilastirma.json`](performans-karsilastirma.json) · betik: [`scripts/compare-browsers.js`](../scripts/compare-browsers.js) · konumlandırma: [`konumlandirma.md`](konumlandirma.md)
