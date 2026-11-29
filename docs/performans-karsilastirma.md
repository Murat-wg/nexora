# Tarayıcı performans karşılaştırması

> Ölçüm tarihi: 2026-11-29T15:31:24.165Z · Nexora 1.3.0.0 · win32 10.0.26200 (x64)

Bu rapor `npm run perf:compare` ile aynı makinede, geçici profillerle, harici ağ ve eklenti olmadan üretilmiştir. Tüm sayılar **düşük daha iyidir**. Kapsam üç tarayıcıdır: Nexora, Microsoft Edge ve Google Chrome. Edge, Chromium/Blink tabanlı olduğu için Chrome ölçülemediğinde Blink vekili olarak kullanılır; vekil sonucu Chrome sonucu yerine geçmez.

| Tarayıcı | Durum | Sürüm / not |
| --- | --- | --- |
| Nexora (paketli) | ölçüldü | 1.3.0.0 |
| Microsoft Edge | ölçüldü | 158.0.4370.45 · Blink vekili |
| Google Chrome | ölçülmedi | Bu makinede yürütülebilir dosya bulunamadı |

## Yöntem

- **Açılış:** Her tarayıcı 3 kez yeni profille soğuk başlatıldı; ilk sayfanın `document.readyState === 'complete'` olmasına kadar geçen süre ölçüldü. Tablo medyan, en iyi ve en kötü değeri gösterir.
- **Bellek:** Aynı yerel HTML örneğinden 20 sekme açıldı; Windows işlem ağacının toplam çalışma kümesi ve CDP işlem türüne göre renderer çalışma kümesi kaydedildi. Sekme başına değer renderer toplamı / açık sekmedir.
- **CPU:** 20 sekme saniyede bir DOM güncellerken 10 sn boyunca tüm tarayıcı süreçlerinin kullanıcı+çekirdek CPU zamanı ölçüldü. Yüzde, tek çekirdeği 100 kabul eder.
- **JS yığını:** Her sekmede CDP `Performance.getMetrics` ile `JSHeapUsedSize` okundu; medyan sekme başına değer verildi.

## Sonuçlar

### Açılış süresi

| Tarayıcı | Medyan | En iyi | En kötü | Göreli |
| --- | ---: | ---: | ---: | --- |
| Nexora (paketli) | 705 ms | 646 ms | 868 ms | 1× |
| Microsoft Edge | 1766 ms | 1557 ms | 10436 ms | 2.5× |
| Google Chrome | ölçülmedi — Bu makinede yürütülebilir dosya bulunamadı | — | — | — |

### Sekme belleği

| Tarayıcı | Toplam çalışma kümesi | Renderer toplamı | Sekme başına renderer | JS yığını (medyan/sekme) | Süreç |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nexora (paketli) | 2188.21 MiB | 1861.07 MiB | 93.05 MiB (1.52×) | 0.85 MiB | 24 |
| Microsoft Edge | 1630.72 MiB | 1226.97 MiB | 61.35 MiB (1×) | 0.55 MiB | 32 |
| Google Chrome | ölçülmedi — Bu makinede yürütülebilir dosya bulunamadı | — | — | — | — |

### CPU (sabit yük)

| Tarayıcı | CPU zamanı | Tek çekirdek | Tüm çekirdekler | CDP görev süresi | Grafik |
| --- | ---: | ---: | ---: | ---: | --- |
| Nexora (paketli) | 0.11 sn | 1.1% (1×) | 0.27% | 3.5 ms | ██░░░░░░░░░░░░░░░░░░░░░░ |
| Microsoft Edge | 1.41 sn | 14.1% (12.82×) | 3.52% | 13.73 ms | ████████████████████████ |
| Google Chrome | ölçülmedi — Bu makinede yürütülebilir dosya bulunamadı | — | — | — | — |

## Yorum

- En hızlı soğuk açılış: **Nexora (paketli)** (705 ms).
- Sekme başına en düşük renderer belleği: **Microsoft Edge** (61.35 MiB).
- Sabit yükte en düşük CPU: **Nexora (paketli)** (1.1% tek çekirdek).
- Nexora, aynı Blink motorunu kullandığı için saf sayfa işleme performansı benzerdir; farklar kabuk, arayüz ve arka plan servislerinden kaynaklanır.
- Sekme belleği iyileştirmesi: arka plan sekmelerinin `WebContentsView`’leri görünüm hiyerarşisinden ayrılır; yalnızca etkin ve bölünmüş ekrandaki görünümler kompozitör yüzeyi tutar. Sayfa durumu ve `WebContents` korunur.
- Bu veriler Chrome kopyası iddiası değil, [konumlandırma](konumlandirma.md) belgesindeki niş kullanıcı için açılış/CPU/iş akışı kanıtıdır; kalan bellek farkı iyileştirme alanı olarak açıkça durur.
- Edge/Chrome, uzun süredir olgunlaştırılmış süreç birleştirme ve arka plan planlamasına sahiptir; Nexora ölçümleri bu olgunluk seviyesinin hedef değildir, iyileştirme alanlarını gösterir.
- Üçlü kapsamda ölçülmeyen tarayıcı: Google Chrome (yürütülebilir dosya bulunamadı); Edge sonuçları Blink vekili olarak raporlanır, Chrome yerine geçmez.

## Sınırlar

- Tek makine, tek kullanıcı oturumu ve sınırlı tekrar sayısı; sonuçlar genel bir ürün sıralaması değildir.
- CPU ve bellek Windows işlem sayaçlarından, JS yığını CDP’den gelir; farklı yöntemlerdir ve birbirleriyle toplanmamalıdır.
- Gerçek günlük kullanımda eklentiler, senkronizasyon, uzantı servisleri, GPU sürücüsü ve ağ koşulları sonuçları değiştirir.
- Ölçüm sırasında arka plan güncellemeleri ve telemetri devre dışı bırakıldı; Nexora’da güncelleme denetimi zaten yalnızca geçerli HTTPS feed varsa çalışır.

Ham veri: [`performans-karsilastirma.json`](performans-karsilastirma.json) · betik: [`scripts/compare-browsers.js`](../scripts/compare-browsers.js) · konumlandırma: [`konumlandirma.md`](konumlandirma.md)
