# Eklenti kapsamı

**Kısa cevap:** Nexora, Chrome Web Store’un birebir klonu değildir. Paketli yerel katalogdan, CRX2/CRX3 veya ZIP dosyasından ve kullanıcının seçtiği klasörden Blink eklentisi yükler; izinleri sorar, güncellemeleri yalnızca kullanıcı istediğinde HTTPS üzerinden denetler.

Bu belge, “destekliyoruz” ile “desteklemiyoruz” arasındaki çizgiyi ürün ve güvenlik açısından netleştirir. Kaynak: [`src/main/extensions.js`](../src/main/extensions.js), [`src/main/extension-update.js`](../src/main/extension-update.js), [`src/main/crx.js`](../src/main/crx.js), [`src/store/catalog.json`](../src/store/catalog.json), [`scripts/test-extension-update.js`](../scripts/test-extension-update.js).

## Desteklenenler

| Yetenek | Nasıl çalışır | Kanıt |
| --- | --- | --- |
| Manifest biçimleri | `manifest.json` içinde `manifest_version: 2` veya `3` kabul edilir; `name` ve `version` zorunludur | `ExtensionManager.manifestAt()` |
| Sıkıştırılmamış klasör | Kullanıcı klasör seçer, `session.loadExtension()` ile kalıcı oturuma yüklenir | `internal:extensions:add` |
| CRX2 / CRX3 | `Cr24` imzası ve sürüm başlığı okunur, ZIP damgası doğrulanır, güvenli dizine açılır | `parseCRX()`, `extractCRX()` |
| Düz ZIP | ZIP damgası doğrulanır, aynı güvenli çıkarma yolundan geçer | `extractZipFile()` |
| Paketli mağaza | `src/store/catalog.json` uygulama ile birlikte gelir; çevrimdışı kurulum yapılır, hesap/giriş istenmez | `internal:extensions:catalog`, `install-store` |
| İzin onayı | `.crx`/`.zip` kurulumunda `permissions` ve `host_permissions` ayrı ayrı listelenir; varsayılan seçenek **Vazgeç**’tir | `installFromFile()` içindeki `dialog.showMessageBox` |
| Aç/kapat/kaldır | Yükleme durumu olaylarla izlenir; devre dışı eklentiler `disabledExtensions` içinde saklanır | `setEnabled()`, `disable()`, `remove()` |
| Yeniden yükleme ve geri kurma | Uygulama açılırken etkin kayıtlar yeniden yüklenir; hatalar eklenti satırında gösterilir | `restore()`, `list()` |
| Gizli pencere ayrımı | Eklentiler yalnızca `persist:nexora` oturumunda çalışır; gizli pencerelerde yüklenmez | `ExtensionManager` kurucusu |
| Güncelleme denetimi | Kullanıcı menüden istediğinde çalışır; `extensionAutoUpdate` açıksa uygulama açıldıktan 60 sn sonra ve 12 saatte bir sessiz denetim yapılır | `checkExtensionUpdates()`, `autoUpdateExtensions()` |
| Güncelleme bildirimi | JSON `{addon:{version,url}}` veya Chrome `gupdate` XML’i (`updatecheck@codebase`) ayrıştırılır | `parseUpdateManifest()` |
| Güncelleme kurulumu | Bildirimdeki CRX ikinci istekle indirilir; izin değişmeyen güncellemeler sessiz kurulur, izin değişenler onay bekler | `installUpdate()`, `autoUpdateExtensions()` |
| Uzak mağaza kataloğu | `extensionCatalogUrl` ile HTTPS katalog çekilir, önbelleğe alınır, çevrimdışı geri dönüş yapılır | `refreshCatalog()`, `catalog()` |
| Native messaging | Kullanıcı onaylı host manifest kaydı, HKCU kayıt defteri entegrasyonu ve stdio host çalıştırma | `NativeMessagingManager` |
| Sekme/pencere köprüsü | Eklenti/pop-up tarafından açılan normal web sekmeleri ve pencereleri Nexora modeline bağlanır | `web-contents-created`, `browser-window-created` |
| chrome.runtime köprüsü | `chrome.runtime.getManifest/getURL/getTheme/getBackground` sorgu API’si ve Theme/MV3 background bilgisi | `ExtensionManager`, `chrome:extensions-runtime-*`, `internal:extensions:runtime-*` |
| Web Store mağazası | Uzun süreçli HTTPS katalog (`extensionCatalogUrl`), mağazadan uzak CRX indirme, izin onayı ve güncelleme akışı | `refreshCatalog()`, `installStore()`, `installUpdate()`, `checkUpdates()` |

## Güvenlik sınırları

- **Adres:** `update_url` ve indirme adresi yalnızca `https:` veya yerel test için `localhost` / `127.0.0.1` / `[::1]` olabilir. Kullanıcı bilgisi (`k:s@…`) içeren adresler reddedilir.
- **Ağ:** Denetim kullanıcı eylemiyle başlar; bildirim isteği 10 sn, CRX indirme 15 sn ile sınırlıdır ve iptal edilebilir (`AbortController`). Telemetri bu akışa dahil değildir.
- **Arşiv:** `..`, mutlak yol, ters eğik çizgi ve sembolik bağlantı içeren girdiler reddedilir; 10.000 girdi / 200 MB çıkarma sınırı vardır. Hedef dizin dışına yazılamaz.
- **Yürütülebilirler:** Yükleme yalnızca Blink eklenti dizinini `loadExtension()` ile yükler. `.exe`, `.bat`, `.msi` gibi dosyalar çalıştırılmaz; indirilen yürütülebilirler zaten güvenli dosya sayfasında tutulur.
- **Dosya ilişkilendirme:** Eklenti kurulumu varsayılan uygulamayı değiştirmez, “Birlikte aç” listesine ekleme yapmaz.
- **Gizli alanlar:** Eklenti kayıtlarında `aiKey`, `syncPass`, `translationKey`, `telemetryId`, `telemetryEndpoint` tutulmaz; senkron paketine girmez.
- **Bilinmeyen meta:** `load()` tanınmayan meta alanlarını korur; ancak `id`, `path`, `grantedPermissions` gibi kayıt alanlarının üstüne yazılmasına `RESERVED_META_KEYS` izin vermez.

## Bilinçli olarak kapsam dışı

| Kapsam dışı | Neden |
| --- | --- |
| Tam `chrome.*` API eşdeğerliği | Blink uyumluluğu vardır; her Chrome API’sini birebir sunmak ürün hedefi değildir. Sekme/pencere köprüsü temel akışları Nexora modeline bağlar. `chrome.runtime` sorgu yüzeyi ve Theme/MV3 background bilgisi bu aşamada eklenmiştir. |
| MV3 service worker yaşam döngüsü eşdeğerliği | MV3 manifest kabul edilir; uzun süreli worker, alarm ve olay yeniden başlatma davranışı Chrome ile birebir garanti edilmez. |
| Chrome Web Store girişi, satın alma, uzantı senkronizasyonu | Hesap zorunluluğu yoktur; uzak HTTPS katalog ve paket içi katalog desteklenir, tam mağaza API’si desteklenmez. |
| Sessiz/otomatik eklenti güncellemesi | `extensionAutoUpdate` açıksa HTTPS güncellemeleri denetlenir; izin değişmeyenler sessiz kurulur, izin değişenler onay bekler. |
| `nativeMessaging`, yerel ikili yardımcı çalıştırma | Kullanıcı onaylı host manifest ve kayıt defteri entegrasyonu ile desteklenir; varsayılan kapalıdır. |
| `.exe` veya yürütülebilir eklenti kurulumu | Kabul edilen biçimler yalnızca klasör, CRX2/CRX3 ve ZIP’tir; yürütülebilir eklenti kurulumu güvenlik nedeniyle desteklenmez. |
| Eklenti izinlerini sessizce onaylama | Onay yoksa kurulum iptal edilir ve geçici dizin silinir. |
| Eklenti kayıtlarını buluta gönderme | Senkron gizli alan dışlaması `npm run test:sync` ile denetlenir. |

## Karar

**Güncel durum:** Faz 1–5 uygulandı: sessiz ve güvenli eklenti güncellemesi,
uzak HTTPS katalog, native messaging ve temel sekme/pencere köprüsü eklendi.
Yukarıdaki kapsam dışı maddelerden yalnızca “yürütülebilir eklenti kurulumu”
ve “tam `chrome.*`/WebStore/MV3 yaşam döngüsü eşdeğerliği” bilinçli olarak
desteklenmez. Nexora’nın farkı Chrome ile API birebir eşdeğerlik değil; yerel
katalog, hesapsız kullanım, kullanıcı onayı ve yürütülebilir dosya
çalıştırmayan güvenlik modelidir.

Yeniden değerlendirme eşiği: somut bir kullanıcı iş akışı, bu yeteneğin
olmadan tamamlanamadığını gösterdiğinde; ağ/izin/senkronizasyon etkisi ayrı
bir güvenlik incelemesinden geçtiğinde ve ilgili CDP/IPC testi aynı koşuda
eklendiğinde karar güncellenir. Tek başına “Chrome’da var” gerekçe değildir.

## Doğrulama

- `npm run test:extensions` — bildirim ayrıştırıcı, HTTPS/loopback kuralı, chrome.runtime köprü sözleşmesi, Web Store katalog/akış kaynak denetimi ve mağaza UI sözleşmesi (10 kontrol).
- `npm run dist:smoke:cdp` — paketli uygulamada uzak katalog → mağaza sayfası → istatistik paneli → sıralama/filtre → ayrıntı diyaloğu → kurulum → rozetler → güncelleme → kaldırma Web Store akışını uçtan uca doğrular (52 kontrol).
- `npm run test:security` — yürütülebilir uzantı engelleme, indirme/dosya yolları, güncelleme feed doğrulaması (10 kontrol).
- `npm run test:sync` — gizli alanların senkron paketine girmemesi (9 kontrol).
- `npm run test:parity` — preload ve `ipcMain` kanal eşleşmesi; eklenti kanalları dahil 210/210.
- `npm run test:privacy` — temiz profilde 14 saniyede dış ağ isteği **0**; güncelleme denetimi tetiklenmediği sürece eklenti ağı da sessizdir.

Bu kapsam, [konumlandırma](konumlandirma.md) belgesindeki “tam Chrome eklenti API parity — hayır” maddesinin uygulama karşılığıdır.
