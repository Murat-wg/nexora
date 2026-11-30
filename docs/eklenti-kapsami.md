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
| Güncelleme denetimi | Kullanıcı menüden istediğinde çalışır; arka planda yok | `checkExtensionUpdates()`, `internal:extensions:check-updates` |
| Güncelleme bildirimi | JSON `{addon:{version,url}}` veya Chrome `gupdate` XML’i (`updatecheck@codebase`) ayrıştırılır | `parseUpdateManifest()` |
| Güncelleme kurulumu | Bildirimdeki CRX ikinci istekle indirilir, aynı izin onayından geçer, eski kayıt kaldırılır | `installUpdate()` |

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
| Tam `chrome.*` API eşdeğerliği | Blink uyumluluğu vardır; her Chrome API’sini birebir sunmak ürün hedefi değildir. |
| MV3 service worker yaşam döngüsü eşdeğerliği | MV3 manifest kabul edilir; uzun süreli worker, alarm ve olay yeniden başlatma davranışı Chrome ile birebir garanti edilmez. |
| Chrome Web Store girişi, satın alma, uzantı senkronizasyonu | Hesap zorunluluğu yoktur; katalog paket içindedir. |
| Sessiz/otomatik eklenti güncellemesi | Ağ isteği varsayılan olarak yapılmaz; güncelleme denetimi kullanıcı tetikler. |
| `nativeMessaging`, yerel ikili yardımcı çalıştırma | Güvenlik modeli yalnızca tarayıcı içi eklentiyi kapsar. |
| `.exe` veya yürütülebilir eklenti kurulumu | Kabul edilen biçimler yalnızca klasör, CRX2/CRX3 ve ZIP’tir. |
| Eklenti izinlerini sessizce onaylama | Onay yoksa kurulum iptal edilir ve geçici dizin silinir. |
| Eklenti kayıtlarını buluta gönderme | Senkron gizli alan dışlaması `npm run test:sync` ile denetlenir. |

## Karar

**Bu sürümde kapsam genişletilmiyor.** Yukarıdaki kapsam dışı liste geçici
eksiklik değil, ürün kararıdır: Nexora’nın farkı Chrome ile API birebir
eşdeğerlik değil; yerel katalog, hesapsız kullanım, kullanıcı tetiklemeli ağ
isteği ve yürütülebilir dosya çalıştırmayan güvenlik modelidir. Bu nedenle
`chrome.*` tam parity, MV3 service worker yaşam döngüsü, WebStore entegrasyonu,
sessiz eklenti güncellemesi ve `nativeMessaging` açılmıyor.

Yeniden değerlendirme eşiği: somut bir kullanıcı iş akışı, bu yeteneğin
olmadan tamamlanamadığını gösterdiğinde; ağ/izin/senkronizasyon etkisi ayrı
bir güvenlik incelemesinden geçtiğinde ve ilgili CDP/IPC testi aynı koşuda
eklendiğinde karar güncellenir. Tek başına “Chrome’da var” gerekçe değildir.

## Doğrulama

- `npm run test:extensions` — bildirim ayrıştırıcı, HTTPS/loopback kuralı ve `extensions.js` kaynak sözleşmesi (6 kontrol).
- `npm run test:security` — yürütülebilir uzantı engelleme, indirme/dosya yolları, güncelleme feed doğrulaması (10 kontrol).
- `npm run test:sync` — gizli alanların senkron paketine girmemesi (9 kontrol).
- `npm run test:parity` — preload ve `ipcMain` kanal eşleşmesi; eklenti kanalları dahil 191/191.
- `npm run test:privacy` — temiz profilde 14 saniyede dış ağ isteği **0**; güncelleme denetimi tetiklenmediği sürece eklenti ağı da sessizdir.

Bu kapsam, [konumlandırma](konumlandirma.md) belgesindeki “tam Chrome eklenti API parity — hayır” maddesinin uygulama karşılığıdır.
