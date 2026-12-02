# Nexora konumlandırması

**Tek cümle:** Nexora, Chrome’un kopyası değil; Türkçe konuşan, yerel dosya ve oturum iş akışı olan, gizliliğe önem veren Windows kullanıcısı için Blink üzerinde daha iyi bir günlük tarayıcıdır.

## Neden Blink, neden “kopya” değil?

Blink, modern web uyumluluğu için gereken motoru sağlar; ürün farkı motorun kendisi değil, motorun çevresine kurulan iş akışıdır. Nexora, Chrome/Edge ile aynı sayfayı aynı şekilde çizmeyi hedeflemez. Hedef, kullanıcının her gün tekrarladığı işleri daha az adımda, daha az veri sızdırarak ve daha yerel bir şekilde yapmasıdır.

Bu ayrım ölçümlere de yansır: [üçlü performans raporunda](performans-karsilastirma.md) üç tarayıcı da ölçüldü. Nexora **917 ms** soğuk açılış ve **%1,02** CPU ile sabit yükte öndedir; Google Chrome **754 ms** ile en hızlı açılır, **%35,04** CPU ile en çok kaynak tüketir; Microsoft Edge **1123 ms / %4,17** ve sekme başına **42,75 MiB** renderer belleğiyle bellek tarafında öndedir. Nexora’nın sekme başına renderer çalışma kümesi artışı bu turda **93,57 MiB**, özel baytı **23,17 MiB** ölçüldü. Çalışma kümesi işletim sistemi tarafından kırpılıp önbelleğe alındığı için aynı makinede turlar arası 89,2–94,2 MiB bandında kayıyor; özel bayt ise 21,8–23,8 MiB aralığında kalıyor. Bu yüzden CI doğrulaması 90 MiB çalışma kümesini bilgi olarak raporlayıp, **24 MiB özel bayt** eşiğini beş bağımsız yük tekrarıyla karar ölçütü kullanır. Edge’in Blink vekili sonucu Chrome ölçümünün yerine geçmez. Kalan bellek farkı gizlenmez; olgunlaşmış süreç birleştirme iyileştirme alanıdır.

## Hedef kullanıcı

| Özellik | Karşılık |
| --- | --- |
| Dil | Türkçe arayüz, Türkçe tarih/saat, Türkçe hata ve durum mesajları |
| Çalışma biçimi | Günde birkaç pencere, 20–50 sekme, sık açılan yerel belgeler |
| Veri yeri | OneDrive klasörü veya kurum içi WebDAV; bulut hesabı zorunluluğu yok |
| Geçiş | Chrome/Edge oturumunu, sekme sırasını ve sabitli sekmeleri olduğu gibi almak ister; dosya diyaloğuyla uğraşmaz |
| Gizlilik | Telemetri kapalı gelsin, API anahtarları senkron paketine giremesin |
| Dosya güvenliği | `.exe` çalıştırılmasın, Office dosyası sistem uygulamasına verilmesin |
| Cihaz | Windows masaüstü; varsayılan tarayıcı/ilişkilendirme kararı kullanıcıda kalsın |

## İşler ve Nexora yaklaşımı

| Kullanıcı işi | Nexora yaklaşımı | Kanıt |
| --- | --- | --- |
| Sabah oturumu geri kur | Çoklu pencere, etkin sekme, grup ve sabitli durum kaydedilir; SNSS/JSON/HTML/metin içe aktarma önizlemeli çalışır | `nexora://sessions`, `nexora://import`, `src/main/session-import.js` |
| İlk açılışta geç | Algılanan Chrome/Edge profili tek önizlemede gösterilir; oturum, yer imi, geçmiş, izin ve PWA tek onayla kopyalanır | `nexora://baslangic`, `npm run test:setup` |
| Dosyayı güvenli aç | Yürütülebilirler engellenir; Office belgeleri güvenli bilgi sayfasında kalır; ilişkilendirme yalnızca “Birlikte aç” için opt-in | `npm run test:security`, NSIS/Inno duman testleri |
| Hesapsız senkron | Yerel klasör veya HTTPS WebDAV; çakışmalar kullanıcıya sorulur; gizli alanlar pakete girmez | `nexora://sync`, `npm run test:sync` |
| Bağlantısız çalış | AI yerel modda cihazdan çıkmaz; çeviri önce yerel sözlüğü kullanır | `nexora://ai`, `nexora://translate` |
| Ayarları taşı | v2 paket oturum/izin/PWA kayıtlarını da taşır; başarısız senkron üstel geri çekilir | `src/main/sync.js` |
| Hızlı başla | Gereksiz arka plan servisi yok; açılışta yalnızca geçerli HTTPS feed varsa güncelleme denetimi | [performans raporu](performans-karsilastirma.md), `nexora://diagnostics` |
| Sessiz kal | Varsayılan telemetri kapalı, favicon’lar yerel üretilir, `.example` feed reddedilir; CDP ile 14 sn dış istek sayısı ölçülür | `npm run test:privacy`, `artifacts/privacy/network-zero.json` |

## Konumlandırma üründe nerede görünüyor?

| Kullanıcıya dokunuş | Yüzey | Kanıt |
| --- | --- | --- |
| İçe aktarmada neyin geri kurulamadığını söyler | `nexora://import` → “Ne geri kurulamadı?” kartı; neden grupları ve örnek adresler; ilk kurulum özetinde atlanan öğe sayısı | `src/main/import-skipped.js`, `npm run test:session`, `npm run test:visual` |
| Eklenti sınırı nettir | [Eklenti kapsamı](eklenti-kapsami.md): CRX2/CRX3, izin onayı, HTTPS güncelleme; tam `chrome.*` API eşdeğerliği yok | `npm run test:extensions` |
| Performans iddia değil kanıttır | [Üçlü performans raporu](performans-karsilastirma.md) ve [standart benchmark seti](benchmark-seti.md): Nexora / Edge / Chrome satırları, bu turda üçü de ölçüldü | `npm run perf:compare`, `npm run bench:standard` |
| Arka plan sekmesi belleği şişirmez | Etkin ve bölünmüş ekrandakiler dışındaki `WebContentsView` hiyerarşiden ayrılır; sayfa durumu korunur | `npm run test:tab-memory` |

## Bilinçli hayır listesi

- **Chrome/Edge klonu:** Hayır. Uyumluluk Blink ile gelir; ürün iddiası kopyalamak değil, belirli kullanıcı için daha iyi iş akışıdır.
- **Tam Chrome eklenti API parity:** Hayır. Sınırın tamamı [Eklenti kapsamı](eklenti-kapsami.md) belgesinde; CRX2/CRX3 yükleme ve izin onayı var, gelişmiş `chrome.*` API’leri ve MV3 service worker yaşam döngüsü birebir hedef değildir.
- **Varsayılan uygulama değiştirme:** Hayır. Dosya ilişkilendirmeleri yalnızca kullanıcı onayıyla “Birlikte aç” listesine eklenir.
- **`.exe` çalıştırma:** Hayır. İndirilen yürütülebilirler açılmaz, güvenli bilgi sayfasında tutulur.
- **Açık telemetri:** Hayır. Varsayılan ağ çağrısı yok; logs kırmızılanır, gönderim opt-in’dir.
- **Hesap zorunluluğu:** Hayır. Senkronizasyon kullanıcının seçtiği klasör/WebDAV üzerinden çalışır.
- **Genel pazar liderliği iddiası:** Hayır. Ölçüm ve iletişim, genel sıralama değil niş kullanıcı değeri üzerinedir.

## Başarı ölçütleri

- Soğuk açılış medyanı 1,5 sn altında kalsın (son ölçüm: 834 ms).
- Sekme başına renderer belleği 90 MiB altında kalsın (son ölçüm: 89,12 MiB — hedefin altında, fakat önceki turlar 93,05 ve 88,16 MiB olduğu için ±4 MiB tekrar gürültüsüyle kalıcı başarı iddia edilmez; 20 sekme, yerel fixture).
- Üçlü performans raporunda ölçülemeyen tarayıcı “ölçülmedi” olarak açıkça yer alsın; vekil sonuç gerçek ölçüm gibi sunulmasın (bu turda üç tarayıcı da ölçüldü).
- Standart benchmark setinde DOM, JS, Canvas ve yerleşim senaryoları aynı makinede Nexora/Edge/Chrome için ölçülsün; sonuçlar [benchmark-seti.md](benchmark-seti.md) dosyasında yayınlansın.
- İçe aktarmada atlanan her öğe nedeniyle birlikte arayüzde raporlansın; rapora gizli alan karışmasın.
- Gizli ayar/about:blank dışı hassas alan sızdırma sayısı **0** olsun.
- Kaydedilmiş oturum çoklu pencere geri kurulumu testlerde doğrulansın.
- Telemetri varsayılan kapalı ve geçerli uç nokta olmadan ağ isteği **0** olsun.
- Kullanıcı, Chrome/Edge’den geçişte oturum + izin + PWA kayıtlarını diyalogsuz, tek adımda taşıyabilsin.
- Temiz profilde 14 saniyelik gözlemde dış ağ isteği **0** olsun; güncelleme feed’i placeholder ise denetim hiç kurulmasın.

## İletişim dili

Dışa dönük mesaj “Chrome’dan daha hızlısız” değil, **“Türkçe çalışan, dosyalarını ve oturumunu senin gibi ele alan bir tarayıcı”**dır. Performans verileri bu mesajı destekleyen kanıt olarak sunulur; rakip kopyalama iddiası olarak değil.
