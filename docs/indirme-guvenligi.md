# İndirme yöneticisi ve güvenliği

Nexora'nın indirme yöneticisi Chromium'un `will-download` akışını temel alır; kuyruk,
hız sınırı, SHA-256, isteğe bağlı parçalı indirme ve Windows Defender taraması bu akışın
üzerine eklenir. Hiçbir özet, dosya adı veya tarama sonucu dışarı gönderilmez.

## Özellikler

| Özellik | Açıklama |
| --- | --- |
| **Duraklat / devam** | Aktif indirme duraklatılabilir ve kaldığı yerden devam edilebilir |
| **Çoklu kuyruk** | `downloadConcurrency` ile eşzamanlı indirme sayısı sınırlandırılır; diğerleri sıraya alınır |
| **SHA-256** | Tamamlanan her dosya için yerel özet hesaplanır; beklenen özetle doğrulama ve panoya kopyalama |
| **Kötü amaçlı yazılım taraması** | Windows Defender (MpCmdRun.exe) ile yerel tarama; tehdit bulunan dosya açılmaz |
| **İndirme geçmişi** | Yerel `nexora.json` dosyasında saklanır; gizli oturum kayıtları yazılmaz |
| **Hız limitleme** | KB/s cinsinden toplam üst sınır; native ve parçalı indirmelerde uygulanır |
| **Bölünmüş indirme** | HTTP Range ile paralel parça indirme; desteklenmeyen sunucularda native akışa döner |
| **C++ TCP aktarımı** | Deneysel; düz `http://` parçalı indirmelerinde yerleşik Winsock motorunu kullanır (ayrıntı: [`tcp-katmani.md`](tcp-katmani.md)) |
| **FTP / FTPS** | `ftp://`, `ftps://` ve `ftpes://` indirmeleri; pasif/aktif mod, açık/örtük TLS, `SIZE`/`REST` yokluğunda tek akış |
| **EXE/MSI uyarısı** | Varsayılanı **İptal** olan onay diyaloğu; yürütülebilir dosyalar otomatik açılmaz |
| **Kategori sistemi** | Dosya uzantısı/MIME ile otomatik kategorileme (görsel, video, ses, arşiv, belge, yürütülebilir, diğer) |
| **Hız grafiği** | Ayrıntı diyaloğunda son 40 hız örneğinin çubuk grafiği |
| **Zamanlanmış indirme** | Belirli bir tarihte indirmeyi başlatma (en fazla 24 gün ileri) |
| **Otomatik yeniden deneme** | Başarısız indirmeler aralıklı olarak tekrar denenir (maks deneme ve gecikme ayarlanabilir) |
| **Aynalı sunucu** | Birden fazla URL fallback desteği; bir ayna başarısız olursa bir sonraki denenir |
| **Proxy desteği** | HTTP(S) proxy kuralları (PAC veya `http=host:port;https=host:port;bypass=localhost`) |
| **HTTP/2 / HTTP/3 / QUIC** | Chromium alt yapısı tarafından otomatik yönetilir (sunucu destekliyorsa) |

## Varsayılan ayarlar

| Ayar | Varsayılan | Açıklama |
| --- | --- | --- |
| `downloadConcurrency` | `3` | Aynı anda etkin indirme sayısı (1–8) |
| `downloadSpeedLimit` | `0` | KB/s cinsinden toplam sınır; `0` sınırsız |
| `downloadSegments` | `4` | Parçalı indirme aralık sayısı (2–8) |
| `segmentedDownloads` | `false` | HTTP Range parçalı indirme (deneysel) |
| `downloadTcpEngine` | `false` | Düz HTTP parçalı indirmelerinde C++ TCP motoru |
| `ftpVerifyTls` | `true` | FTPS sertifika doğrulaması (sistem güven deposu) |
| `scanDownloads` | `true` | Riskli dosyaları Defender ile tara |
| `warnInstallers` | `true` | EXE/MSI onayı isteme |
| `downloadAutoRetry` | `true` | Başarısız indirmeleri otomatik tekrar dene |
| `downloadMaxRetries` | `3` | Maks otomatik yeniden deneme sayısı (0–10) |
| `downloadRetryDelay` | `10` | İlk yeniden deneme gecikmesi (saniye, 1–3600) |
| `downloadSpeedGraph` | `true` | Ayrıntı diyaloğunda hız grafiği |
| `downloadProxy` | `''` | Proxy kuralları (boş = sistem proxy'si) |

Ayarlar `nexora://settings` sayfasındaki **İndirmeler** bölümünden değiştirilir.
Tüm anahtarlar yerel `nexora.json` dosyasında tutulur; senkron paketine girmez.

## Protokol notları

- **HTTP/2**: Chromium'un ağ katmanı tarafından otomatik kullanılır; sunucu destekliyorsa negotiation otomatik yapılır.
- **HTTP/3 / QUIC**: Chromium ayarlarına bağlı olarak otomatik etkinleştirilir; indirme yöneticisi ek yapılandırma gerektirmez.
- **FTP**: Chromium FTP desteğini kaldırdığı için `ftp://`, `ftps://` ve `ftpes://` adresleri yakalanıp indirme yöneticisine devredilir. Pasif mod (EPSV→PASV) yoksa aktif moda (EPRT/PORT) geçilir. `SIZE`/`REST` yoksa dosya tek akışla indirilir. FTPS sertifikaları `ftpVerifyTls` açıkken sistem güven deposuyla doğrulanır.
- **Torrent**: Yerel olarak desteklenmez; WebTorrent gibi bir kütüphane eklenmesi gerekir.
- **Proxy**: Electron `session.setProxy` üzerinden uygulanır; yalnızca `will-download` akışında etkilidir.

## Test

```powershell
npm run test:downloads   # 11 kontrol: kuykur, Range, SHA-256, Defender, otomatik deneme, zamanlama
npm run test:tcp         # 11 kontrol: C++ TCP / JS net yedeği, HTTP Range, chunked, yönlendirme
npm run test:ftp         # 20 kontrol: pasif/aktif FTP, FTPS (açık/örtük/aktif TLS), SIZE/REST yokluğu, akış indirmesi
npm run test:security    # yürütülebilir açma engeli ve IPC yolları
npm run test:parity      # preload ↔ ipcMain kanal eşleşmesi (214 kanal)
npm run dist:smoke:cdp   # 54 kontrol: normal + parçalı indirme, SHA-256, geçici dosya temizliği
```

`test:downloads` gerçek bir loopback HTTP sunucusuna karşı `206 Partial Content`
akışını, dört parçanın birleştirilmesini ve mevcut parçadan devam etmeyi sınar;
harici ağ veya eklenti gerekmez.

## İlgili dosyalar

- `src/main/downloads.js` — kuyruk, hız, tarama, uyarı, zamanlama, otomatik deneme, ayna, proxy, kategori, hız grafiği
- `src/main/download-utils.js` — saf yardımcılar (Range, SHA-256, Defender çıktısı)
- `src/main/segmented-download.js` — HTTP Range motoru ve hız sınırlayıcı
- `src/pages/downloads.js` — arama, kategori filtresi, hız grafiği, zamanlama, ayna, ayrıntı arayüzü
- `src/pages/settings.js` — proxy, otomatik deneme, hız grafiği ayarları
- `src/preload/internal.js` — `nexora.downloads` köprüsü (mirrors, schedule, speedHistory, category, autoRetry)
- `scripts/test-download-manager.js` — birim ve loopback entegrasyon testleri
