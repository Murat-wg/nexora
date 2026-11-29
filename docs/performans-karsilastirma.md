# Tarayıcı performans karşılaştırması

> Ölçüm tarihi: 2026-11-29T20:33:40.452Z · Nexora 1.3.0.0 · win32 10.0.26200 (x64)

Bu rapor `npm run perf:compare` ile aynı makinede, geçici profillerle, harici ağ ve eklenti olmadan üretilmiştir. Tüm sayılar **düşük daha iyidir**. Kapsam üç tarayıcıdır: Nexora, Microsoft Edge ve Google Chrome. Edge, Chromium/Blink tabanlı olduğu için Chrome ölçülemediğinde Blink vekili olarak kullanılır; vekil sonucu Chrome sonucu yerine geçmez.

| Tarayıcı | Durum | Sürüm / not |
| --- | --- | --- |
| Nexora (paketli) | ölçüldü | 1.3.0.0 |
| Microsoft Edge | ölçüldü | 158.0.4370.45 · Blink vekili |
| Google Chrome | ölçüldü | 158.0.8127.89 |

## Yöntem

- **Açılış:** Her tarayıcı 3 kez yeni profille soğuk başlatıldı; ilk sayfanın `document.readyState === 'complete'` olmasına kadar geçen süre ölçüldü. Tablo medyan, en iyi ve en kötü değeri gösterir.
- **Bellek:** Aynı yerel HTML örneğinden 20 sekme açıldı; Windows işlem ağacının toplam çalışma kümesi ve CDP işlem türüne göre renderer çalışma kümesi kaydedildi. Sekme başına değer, aynı örnekte sekmeler açılmadan önceki renderer tabanı çıkarılarak bulunan **artış** / açık sekmedir; uygulamanın kendi arayüz renderer'ları sekme maliyeti sayılmaz. Brüt renderer/sekme değeri de raporda tutulur. Her yük 5 kez tekrarlandı; her tekrarda sabit yük boyunca 4 örnek alınıp medyan kullanıldı.
- **CPU:** 20 sekme saniyede bir DOM güncellerken 10 sn boyunca tüm tarayıcı süreçlerinin kullanıcı+çekirdek CPU zamanı ölçüldü. Yüzde, tek çekirdeği 100 kabul eder.
- **JS yığını:** Her sekmede CDP `Performance.getMetrics` ile `JSHeapUsedSize` okundu; medyan sekme başına değer verildi.

## Sonuçlar

### Açılış süresi

| Tarayıcı | Medyan | En iyi | En kötü | Göreli |
| --- | ---: | ---: | ---: | --- |
| Nexora (paketli) | 917 ms | 892 ms | 1021 ms | 1.22× |
| Microsoft Edge | 1123 ms | 1068 ms | 1280 ms | 1.49× |
| Google Chrome | 754 ms | 663 ms | 833 ms | 1× |

### Sekme belleği

| Tarayıcı | Toplam çalışma kümesi | Renderer toplamı | Sekme başına renderer | JS yığını (medyan/sekme) | Süreç |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nexora (paketli) | 2363.48 MiB | 2041.36 MiB | 93.57 MiB (2.19×) | 0.86 MiB | 25 |
| Microsoft Edge | 1619.25 MiB | 1238.09 MiB | 42.75 MiB (1×) | 0.55 MiB | 31 |
| Google Chrome | 1544.02 MiB | 1225.31 MiB | 47.44 MiB (1.11×) | 0.55 MiB | 35 |

### Bellek hedefi kararlılığı

- Doğrulama ölçütü: **≤ 24 MiB/sekme özel bayt (commit)**, tolerans **±2 MiB**, **5** bağımsız yük tekrarı. Çalışma kümesi işletim sistemi tarafından kırpılıp önbelleklendiği için karar ölçütü olarak kullanılmaz.
- Sonuç: **hedef kararlı** — özel bayt medyanı 23.17 MiB, aralık 22.93–23.81 MiB (yayılım 0.88 MiB).
- Tekrarların 5/5 tanesi özel bayt hedefinin altında, 5/5 tanesi tolerans bandında.
- Çalışma kümesi artışı: medyan 93.57 MiB, aralık 93.49–94.19 MiB (yayılım 0.7 MiB); 3/5 tekrar 90 MiB hedefinin 4 MiB tolerans bandında.
- Aynı makinede farklı turlarda çalışma kümesi artışı 89,2–94,2 MiB arasında kaydı; işletim sistemi çalışma kümesini kırpıp önbelleğe aldığı için bu değer tek başına karar ölçütü değildir. Özel bayt aynı turlarda 21,8–23,8 MiB/sekme aralığında kaldı.

| Tekrar | Özel bayt/sekme | Çalışma kümesi/sekme | Brüt/sekme | Örnekler (MiB) |
| --- | ---: | ---: | ---: | --- |
| 1 | 23.17 MiB | 93.57 MiB | 102.07 MiB | 94.08, 94.01, 93.12, 93.13 |
| 2 | 23.81 MiB | 94.19 MiB | 102.68 MiB | 94.68, 94.62, 93.74, 93.75 |
| 3 | 22.93 MiB | 93.52 MiB | 101.94 MiB | 94, 93.93, 93.09, 93.1 |
| 4 | 23.69 MiB | 94.11 MiB | 102.72 MiB | 94.58, 94.53, 93.68, 93.69 |
| 5 | 23.11 MiB | 93.49 MiB | 102.11 MiB | 93.98, 93.93, 93.04, 93.05 |

### CPU (sabit yük)

| Tarayıcı | CPU zamanı | Tek çekirdek | Tüm çekirdekler | CDP görev süresi | Grafik |
| --- | ---: | ---: | ---: | ---: | --- |
| Nexora (paketli) | 0.13 sn | 1.02% (1×) | 0.26% | 8.59 ms | █░░░░░░░░░░░░░░░░░░░░░░░ |
| Microsoft Edge | 0.53 sn | 4.17% (4.09×) | 1.04% | 7.06 ms | ███░░░░░░░░░░░░░░░░░░░░░ |
| Google Chrome | 4.56 sn | 35.04% (34.35×) | 8.76% | 9.79 ms | ████████████████████████ |

## Yorum

- En hızlı soğuk açılış: **Google Chrome** (754 ms).
- Sekme başına en düşük renderer belleği: **Microsoft Edge** (42.75 MiB).
- Sabit yükte en düşük CPU: **Nexora (paketli)** (1.02% tek çekirdek).
- Nexora, aynı Blink motorunu kullandığı için saf sayfa işleme performansı benzerdir; farklar kabuk, arayüz ve arka plan servislerinden kaynaklanır.
- Sekme belleği iyileştirmesi: arka plan sekmelerinin `WebContentsView`’leri görünüm hiyerarşisinden ayrılır; yalnızca etkin ve bölünmüş ekrandaki görünümler kompozitör yüzeyi tutar. Sayfa durumu ve `WebContents` korunur.
- Bu veriler Chrome kopyası iddiası değil, [konumlandırma](konumlandirma.md) belgesindeki niş kullanıcı için açılış/CPU/iş akışı kanıtıdır; kalan bellek farkı iyileştirme alanı olarak açıkça durur.
- Edge/Chrome, uzun süredir olgunlaştırılmış süreç birleştirme ve arka plan planlamasına sahiptir; Nexora ölçümleri bu olgunluk seviyesinin hedef değildir, iyileştirme alanlarını gösterir.

## Sınırlar

- Tek makine, tek kullanıcı oturumu ve sınırlı tekrar sayısı; sonuçlar genel bir ürün sıralaması değildir.
- CPU ve bellek Windows işlem sayaçlarından, JS yığını CDP’den gelir; farklı yöntemlerdir ve birbirleriyle toplanmamalıdır. CPU, ardışık örneklerde aynı PID’in işlemci zamanı artışlarından toplanır; süreç yeniden oluşumunda kümülatif toplam kullanılmaz.
- Toplam çalışma kümesi paylaşılan kod sayfalarını içerir ve OS önbelleğine göre değişir; özel bayt (commit) yalnızca sürecin kendisine ait taahhüt edilmiş bellektir. İki ölçüt birbirinin yerine kullanılamaz.
- Gerçek günlük kullanımda eklentiler, senkronizasyon, uzantı servisleri, GPU sürücüsü ve ağ koşulları sonuçları değiştirir.
- Ölçüm sırasında arka plan güncellemeleri ve telemetri devre dışı bırakıldı; Nexora’da güncelleme denetimi zaten yalnızca geçerli HTTPS feed varsa çalışır.

Ham veri: [`performans-karsilastirma.json`](performans-karsilastirma.json) · tekrarlı bellek doğrulaması: [`artifacts/performance/memory-target.json`](../artifacts/performance/memory-target.json) · betikler: [`scripts/compare-browsers.js`](../scripts/compare-browsers.js), [`scripts/check-memory-target.js`](../scripts/check-memory-target.js) · konumlandırma: [`konumlandirma.md`](konumlandirma.md)
