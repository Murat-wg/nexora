# Tarayıcı performans karşılaştırması

> Ölçüm tarihi: 2026-11-29T11:10:34.819Z · Nexora 1.3.0.0 · win32 10.0.26200 (x64)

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
| Nexora (paketli) | 1126 ms | 718 ms | 1198 ms | 1× |
| Microsoft Edge | 1705 ms | 1578 ms | 1842 ms | 1.51× |

### Sekme belleği

| Tarayıcı | Toplam çalışma kümesi | Renderer toplamı | Sekme başına renderer | JS yığını (medyan/sekme) | Süreç |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nexora (paketli) | 2291.57 MiB | 2013.34 MiB | 100.67 MiB (1.64×) | 0.85 MiB | 25 |
| Microsoft Edge | 1603.57 MiB | 1228.23 MiB | 61.41 MiB (1×) | 0.55 MiB | 31 |

### CPU (sabit yük)

| Tarayıcı | CPU zamanı | Tek çekirdek | Tüm çekirdekler | CDP görev süresi | Grafik |
| --- | ---: | ---: | ---: | ---: | --- |
| Nexora (paketli) | 0.3 sn | 3% (1×) | 0.75% | 1.49 ms | █████████████░░░░░░░░░░░ |
| Microsoft Edge | 0.56 sn | 5.59% (1.86×) | 1.4% | 7.48 ms | ████████████████████████ |

## Yorum

- En hızlı soğuk açılış: **Nexora (paketli)** (1126 ms).
- Sekme başına en düşük renderer belleği: **Microsoft Edge** (61.41 MiB).
- Sabit yükte en düşük CPU: **Nexora (paketli)** (3% tek çekirdek).
- Nexora, aynı Blink motorunu kullandığı için saf sayfa işleme performansı benzerdir; farklar kabuk, arayüz ve arka plan servislerinden kaynaklanır.
- Bu veriler Chrome kopyası iddiası değil, [konumlandırma](konumlandirma.md) belgesindeki niş kullanıcı için açılış/CPU/iş akışı kanıtıdır; bellek farkı iyileştirme alanı olarak açıkça durur.
- Edge/Chrome, uzun süredir olgunlaştırılmış süreç birleştirme ve arka plan planlamasına sahiptir; Nexora ölçümleri bu olgunluk seviyesinin hedef değildir, iyileştirme alanlarını gösterir.
- Bu makinede bulunamayan tarayıcı: Google Chrome.

## Sınırlar

- Tek makine, tek kullanıcı oturumu ve sınırlı tekrar sayısı; sonuçlar genel bir ürün sıralaması değildir.
- CPU ve bellek Windows işlem sayaçlarından, JS yığını CDP’den gelir; farklı yöntemlerdir ve birbirleriyle toplanmamalıdır.
- Gerçek günlük kullanımda eklentiler, senkronizasyon, uzantı servisleri, GPU sürücüsü ve ağ koşulları sonuçları değiştirir.
- Ölçüm sırasında arka plan güncellemeleri ve telemetri devre dışı bırakıldı; Nexora’da güncelleme denetimi zaten yalnızca geçerli HTTPS feed varsa çalışır.

Ham veri: [`performans-karsilastirma.json`](performans-karsilastirma.json) · betik: [`scripts/compare-browsers.js`](../scripts/compare-browsers.js) · konumlandırma: [`konumlandirma.md`](konumlandirma.md)
