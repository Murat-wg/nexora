# Nexora konumlandırması

**Tek cümle:** Nexora, Chrome’un kopyası değil; Türkçe konuşan, yerel dosya ve oturum iş akışı olan, gizliliğe önem veren Windows kullanıcısı için Blink üzerinde daha iyi bir günlük tarayıcıdır.

## Neden Blink, neden “kopya” değil?

Blink, modern web uyumluluğu için gereken motoru sağlar; ürün farkı motorun kendisi değil, motorun çevresine kurulan iş akışıdır. Nexora, Chrome/Edge ile aynı sayfayı aynı şekilde çizmeyi hedeflemez. Hedef, kullanıcının her gün tekrarladığı işleri daha az adımda, daha az veri sızdırarak ve daha yerel bir şekilde yapmasıdır.

Bu ayrım ölçümlere de yansır: [performans karşılaştırmasında](performans-karsilastirma.md) Nexora soğuk açılışta ve sabit yükte CPU’da öndedir; sekme başına renderer belleğinde Edge öndedir. Bellek farkı gizlenmez; olgunlaşmış süreç birleştirme bir iyileştirme alanıdır.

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

## Bilinçli hayır listesi

- **Chrome/Edge klonu:** Hayır. Uyumluluk Blink ile gelir; ürün iddiası kopyalamak değil, belirli kullanıcı için daha iyi iş akışıdır.
- **Tam Chrome eklenti API parity:** Hayır. CRX2/CRX3 yükleme ve izin onayı var; gelişmiş `chrome.*` API’leri ve MV3 service worker yaşam döngüsü birebir hedef değildir.
- **Varsayılan uygulama değiştirme:** Hayır. Dosya ilişkilendirmeleri yalnızca kullanıcı onayıyla “Birlikte aç” listesine eklenir.
- **`.exe` çalıştırma:** Hayır. İndirilen yürütülebilirler açılmaz, güvenli bilgi sayfasında tutulur.
- **Açık telemetri:** Hayır. Varsayılan ağ çağrısı yok; logs kırmızılanır, gönderim opt-in’dir.
- **Hesap zorunluluğu:** Hayır. Senkronizasyon kullanıcının seçtiği klasör/WebDAV üzerinden çalışır.
- **Genel pazar liderliği iddiası:** Hayır. Ölçüm ve iletişim, genel sıralama değil niş kullanıcı değeri üzerinedir.

## Başarı ölçütleri

- Soğuk açılış medyanı 1,5 sn altında kalsın.
- Gizli ayar/about:blank dışı hassas alan sızdırma sayısı **0** olsun.
- Kaydedilmiş oturum çoklu pencere geri kurulumu testlerde doğrulansın.
- Telemetri varsayılan kapalı ve geçerli uç nokta olmadan ağ isteği **0** olsun.
- Kullanıcı, Chrome/Edge’den geçişte oturum + izin + PWA kayıtlarını diyalogsuz, tek adımda taşıyabilsin.
- Temiz profilde 14 saniyelik gözlemde dış ağ isteği **0** olsun; güncelleme feed’i placeholder ise denetim hiç kurulmasın.

## İletişim dili

Dışa dönük mesaj “Chrome’dan daha hızlısız” değil, **“Türkçe çalışan, dosyalarını ve oturumunu senin gibi ele alan bir tarayıcı”**dır. Performans verileri bu mesajı destekleyen kanıt olarak sunulur; rakip kopyalama iddiası olarak değil.
