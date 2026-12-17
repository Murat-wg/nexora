# Nexora

Blink (Chromium) motoru üzerinde çalışan, sıfırdan yazılmış bir Windows web tarayıcısı.
Nexora, **Chrome’un kopyası olmak için değil**; Türkçe konuşan, yerel dosya ve oturum
iş akışına alışkın, telemetri istemeyen kullanıcı için daha iyi bir günlük tarayıcı
olmak için tasarlandı. Özel arayüz (frameless), sekmeler, renkli sekme grupları,
adres çubuğu önerileri, yer imleri, geçmiş, indirmeler, gizli pencereler, sayfa içi
arama ve karanlık/aydınlık tema gibi temel günlük deneyim eksiksizdir; fark motorda
değil, kullanıcının iş akışındadır.

## Konumlandırma

Hedef kitle, saniyeler içinde geri kurulan çok pencereli bir oturum, yerel
PDF/Office/arşiv dosyalarının güvenli açılışı, hesap gerektirmeyen klasör/WebDAV
senkronizasyonu ve varsayılan kapalı telemetri isteyen Windows kullanıcısıdır.
Ayrıntılar: [`docs/konumlandirma.md`](docs/konumlandirma.md). Eklentilerin destek sınırı
[`docs/eklenti-kapsami.md`](docs/eklenti-kapsami.md) belgesinde; ölçüm kanıtı
[`docs/performans-karsilastirma.md`](docs/performans-karsilastirma.md) ve
[`docs/benchmark-seti.md`](docs/benchmark-seti.md) raporlarında
(Nexora / Edge / Chrome; üçü de bu makinede ölçüldü).

## İlk kurulum ve tek adımlı geçiş

İlk açılışta `nexora://baslangic` açılır. Ekran, cihazdaki Chrome/Edge
profillerini **dosya diyaloğu açmadan** algılar; oturum (pencereler, sekme sırası,
gruplar, sabitli sekmeler), yer imleri, geçmiş, site izinleri ve PWA kayıtlarını
tek önizlemede gösterir. Kullanıcı tek onayla kopyalar veya “Sonra” diyerek
geçebilir; seçim yapılana kadar hiçbir ana süreç verisi gönderilmez. Menüdeki
**İlk kurulum ve geçiş** girdisi bu ekranı daha sonra yeniden açar.

Şifreler, çerezler ve ödeme bilgileri okunmaz. Dosya ilişkilendirmeleri varsayılan
kapalıdır ve açılırsa yalnızca “Birlikte aç” listesine eklenir; varsayılan
uygulama değişmez. Senkron klasörü isteğe bağlıdır, hesap gerekmez.

Geri kurulamayan öğeler olursa `nexora://import` sayfasındaki **Ne geri
kurulamadı?** kartı nedenleri (desteklenmeyen adres, yinelenen öğe, sınır
aşımı, okunamayan dosya vb.) ve örnek adresleri gösterir; rapor yalnızca bu
cihazda tutulur. İlk kurulum özeti de atlanan öğe sayısını bildirir. Kartın CDP
ekran görüntüsü `npm run test:visual` ile `artifacts/visual/import-skipped.png`
altına alınır.

## Teknoloji

- **Electron 45** (Chromium 156 / Blink) — motor ve çoklu süreç altyapısı
  > Chromium 158 kararlı Electron'da henüz yayınlanmadı (yalnızca `electron@46`
  > nightly/alpha kanalında). Nexora en yeni kararlı `45.6.1` sürümünde kalır;
  > 158 hazır olduğunda yükseltme tek satırlık bağımlılık güncellemesidir.
- `BaseWindow` + `WebContentsView` — her sekme ayrı bir Blink görünümü
- Vanilla JavaScript, HTML, CSS — derleme adımı yok, çerçeve yok
- Sayfa içi arayüzler `nexora://` özel protokolü ile sunulur

## Ekran görüntüleri

| Yeni sekme | Sayfada bul | İndirmeler |
| --- | --- | --- |
| ![Yeni sekme](docs/newtab.png) | ![Sayfada bul](docs/arama.png) | ![İndirmeler](docs/indirmeler.png) |

| Sekme grupları | Otomatik güncelleme | Nexora menüsü |
| --- | --- | --- |
| ![Sekme grupları](docs/tab-groups.png) | ![Otomatik güncelleme](docs/auto-update.png) | ![Nexora araç çubuğu / menü](docs/menu.png) |

> **Not:** Nexora menüsü native Electron açılır menüsü olarak çizilir; ekran
> görüntüsünde yalnızca menüyü açan düğme ve araç çubuğu görünür.

## Çalıştırma

```powershell
cd C:\Users\Murat\nexora
npm install
npm start
```

> **Not:** npm 11 bazı sistemlerde kurulum betiklerini engeller. `npm install`
> sonrasında Electron ikilisi indirilmediyse:
>
> ```powershell
> node node_modules\electron\install.js
> ```
>
> PowerShell betik yürütme ilkesi `npm.ps1` dosyasını engelliyorsa komutları
> `cmd /c npm install` biçiminde çalıştırın.

Doğrudan çalıştırma:

```powershell
.\node_modules\electron\dist\electron.exe .
```

## Özellikler

### Sekmeler ve pencere
- Özel çizilmiş pencere çubuğu; sekmeler, geri/ileri/yenile/ana sayfa, adres çubuğu
- Sekme sürükle-bırak ile sıralama, orta tık ile kapatma
- **Dikey sekmeler:** menü → Görünüm veya `Ctrl+Alt+Shift+V`; sekmeler soldaki 232 px'lik şeritte tam yükseklikte listelenir, sürükleme dikey eksende çalışır. İçerik görünümü kenar çubuğu kadar sağdan başlar; bölünmüş ekran ve tam ekran uyumludur
- Sekme bağlam menüsü: yenile, çoğalt, sesi kapat, yer imine ekle, diğerlerini kapat
- `target="_blank"` bağlantılar yeni sekmede açılır
- Kapatılan sekmeyi geri getirme (`Ctrl+Shift+T`)
- Pencere boyutu/konumu hatırlanır; yeni pencereler kademeli açılır
- F11 tam ekran, HTML5 tam ekran desteği, pencere durumu düğmeleri

### Sekme grupları
- Sekme çubuğunda renkli grup çipleri; sekmeleri gruplara atama
- Sekme bağlam menüsünden "Gruba ekle" alt menüsü ve "Yeni grup…"
- Grup çipine tıklayarak daralt/genişlet; çift tıklayarak yeniden adlandırma
- Grup bağlam menüsü: yeniden adlandır, renk (8 renk), daralt/genişlet,
  gruptaki sekmeleri kapat, gruptan çıkar
- Daraltılmış gruptaki etkin sekme otomatik olarak grubun dışına taşınır
- `Ctrl+Tab` döngüsü daraltılmış grupların sekmelerini atlar
- Gruplar ve üyelikleri oturumla birlikte kaydedilir, yeniden başlatmada geri yüklenir

### Oturumlar ve içe aktarma
- `nexora://sessions` ile oturum kaydetme/açma; çoklu pencere, etkin sekme, grup ve sabitli sekme durumu geri kurulur
- `nexora://import` içinde Chrome/Edge `Sessions`, `Tabs_*`, JSON, HTML veya metin oturum dosyaları seçilir; önizlemede pencere başlıkları ve sekme sırası gösterilir
- **Oturumu kaydet ve aç** düğmesi ayrıştırılmış oturumu kaydeder ve sekmeleri/pencereleri geri kurar; yalnızca yer imlerine eklemek için ayrı düğme kullanılır
- SNSS ikili akışı best-effort okunur; komut yapısı çözülemezse dosyadaki URL'ler taranır
- Geri kurulamayan öğeler nedenleriyle birlikte **Ne geri kurulamadı?** raporunda listelenir; özet ilk kurulum ekranında da gösterilir

### Adres çubuğu
- Canlı arama önerileri (Google/Bing/DuckDuckGo/Yandex — ayarlardan seçilir)
- Geçmiş ve yer imlerinden tamamlanan öneriler, klavye ile gezinme
- Arama motoru, URL algılama ve `nexora://` sayfalarına doğrudan erişim
- SSL kilidi / uyarı simgesi, sayfa yer imi yıldızı

### Sayfalar ve gezinme
- Gerçek Blink motoru: modern CSS, WebGL, medya, PWA benzeri sayfalar
- Yakınlaştırma (`Ctrl +/- / 0`), yazdırma, sayfayı kaydetme, kaynağı görüntüleme
- Yazdırma: sistem yazdırma penceresi (`Ctrl+P`), **PDF olarak kaydet**, Windows yazıcı ayarları
- Sayfa bağlam menüsü: bağlantı, resim, seçim ve düzenleme işlemleri
- Hata sayfası, çevrimdışı/yüklenemeyen adresler için açıklayıcı ekran
- Özel sayfa içi arama çubuğu: eşleşme sayacı, önceki/sonraki, vurgulama

### Bölünmüş ekran ve eklentiler
- Bölünmüş ekran: etkin sekme solda, seçilen sekme sağda; araç çubuğundan,
  menüden veya `Ctrl+Shift+S` ile aç/kapat
- Sağ panele tıklayınca paneller yer değiştirir; başka bir sekme seçilince bölünme kapanır
- Sekme çubuğunda bölünmüş panel rozeti; tam ekranda sağ panel gizlenir
- Eklentiler (`Ctrl+E`): sıkıştırılmamış eklenti klasörlerini yükleme, aç/kapat,
  yeniden yükleme, kaldırma ve klasörde gösterme
- CRX2/CRX3 dosyaları imza/ZIP doğrulaması ve izin onayıyla yüklenir
- `update_url` bildirimi JSON veya `gupdate` XML olabilir; sürüm ve CRX adresi
  ayrı okunur (aynı adresin ikili CRX sanılması hatası giderildi)
- Eklentiler kalıcı oturumda tutulur; gizli pencerelerde çalışmaz
- `chrome.runtime` eşdeğeri: `getManifest`, `getURL`, `getTheme`, `getBackground`;
  `Theme` renkleri ve MV3 `service_worker` / `scripts` background bilgisi içerir
- Eklenti desteği deneyseldir ve güvenlik uyarısı içerir; desteklenenler ve kapsam dışı API'ler [`docs/eklenti-kapsami.md`](docs/eklenti-kapsami.md) belgesinde

### Eklenti mağazası (Web Store entegrasyonu)
- `nexora://store` veya `Ctrl+Shift+E` ile eklenti mağazası
- Yerel katalog (`src/store/catalog.json`) + uzak Web Store katalog (`extensionCatalogUrl`,
  yalnızca HTTPS, 5 MB katalog sınırı ve güvenli adres doğrulaması)
- Katalog, kategori filtreleri, arama, ayrıntı penceresi ve izin listesi
- Mağaza içi istatistik paneli: katalog/öne çıkan sayısı, ortalama puan, toplam kurulum,
  yüklü-etkin eklenti, bekleyen güncelleme ve kategori dağılımı
- Sıralama (öne çıkanlar, puan, kurulum, isim), durum filtresi (tümü/yüklü/güncelleme),
  katalog yenileme ve yükleme iskeleti
- Kartlarda “Kurulu / Devre dışı / Güncelleme” rozetleri; klavye ile açılan,
  odak yönetimli ayrıntı diyaloğu
- Tek tıkla kurma/kaldırma/etkinleştirme/güncelleme; kurulu durum mağazada gösterilir
- Pakete dahil 20 eklenti (5 kategori, tamamı yerel MV3 içerik betiği, ağ çağrısı yapmaz):
  - **Görünüm:** Gece Gözü, Okuma İlerlemesi, Geniş İçerik, Sepya Okuma
  - **Üretkenlik:** Odak Modu, Okuma Süresi, Tablo Şeritleme, Bağlantıları Yeni Sekmede Aç, Başa Dön, Seçim Kopyalama, Video Hız Denetimi, Seçim Sayacı
  - **Gizlilik:** Bağlantı Temizleyici, İzleme Pikseli Engelleyici
  - **Erişilebilirlik:** Renk Körü Filtresi, Metin Boyutlandırıcı, Odak Halkası, Okuma Cetveli
  - **Geliştirici:** Bağlantı Önizleme, Görsel Bilgisi
- Her eklenti `src/store/extensions/<id>/manifest.json` ve `content.js` içerir; simgeleri
  `src/pages/shared/store-icons/*.svg` altındadır ve `nexora://assets/store-icons/…` ile sunulur.
  İçerik betikleri yalnızca `<all_urls>` host izni ister; `npm run test:store-catalog` katalog,
  manifest, simge, söz dizimi ve ağsız çalışma sözleşmesini denetler
- Mağaza kataloğu `src/store/catalog.json`; eklenti klasörleri `src/store/extensions/`
  (paketlenirken `asarUnpack` ile açılır, böylece Blink eklentileri yüklenebilir)
- Web Store entegrasyonu: uzak katalog → güvenli CRX indirme → izin onayı → kurulum →
  güncelleme akışı eklenti kapsam testleriyle doğrulanıyor; `npm run test:extensions`
  Web Store akışı kaynak denetimini içerir

### Yer imleri, geçmiş, indirmeler
- Yer imi çubuğu ve yıldız ile tek tık ekleme/çıkarma
- Yer imleri sayfası: arama, yeniden adlandırma, silme
- **Yer imi klasörleri:** iç içe klasör ağacı, her klasöre doğrudan yer imi ekleme, satırdaki klasör menüsüyle taşıma, çift tıklayarak yeniden adlandırma
- Klasör silindiğinde içindeki yer imleri ve alt klasörler üst klasöre taşınır; hiçbir yer imi silinmez
- Yer imi çubuğunda kök klasörler düğme olarak görünür; tıklanınca alt klasör ve yer imlerini gösteren açılır menü açılır
- Sağ tık → **Sayfayı yer imlerine ekle** alt menüsünden klasör seçimi; mevcut yer iminin klasörü aynı menüden değiştirilir
- Chrome/Edge `Bookmarks` JSON içe aktarmasında klasör yapısı korunur; düz JSON dizileri de okunur
- Geçmiş sayfası: günlere göre gruplama, arama, tek kayıt/tümünü temizleme
- İndirme yöneticisi: ilerleme, duraklat/devam/iptal, klasörde göster, aç
- Edge/Chromium gibi bağlantı, `window.open`, blob/data ve `Content-Disposition` indirmeleri
- Eşzamanlılık kuyruğu (varsayılan 3), KB/s cinsinden toplam hız sınırı ve kuyruk rozeti
- Tamamlanan her dosya için yerel SHA-256; beklenen özetle doğrulama ve panoya kopyalama
- Windows Defender ile isteğe bağlı yerel tarama; tehdit bulunan dosya açılmaz
- EXE/MSI indirmelerinde varsayılanı **İptal** olan güvenlik onayı; yürütülebilir dosyalar hiçbir yoldan otomatik açılmaz
- Deneysel HTTP Range parçalı indirme: sunucu desteklemiyorsa güvenli native akışa döner, kesilen indirme parçalarından devam eder
- Deneysel C++ TCP aktarımı: düz `http://` parçalı indirmelerinde yerleşik Winsock motorunu kullanır (N-API; JS `net` yedeğiyle); HTTPS/proxy/çerez Chromium'da kalır
- İndirmeler sayfasında arama, durum ve kategori filtresi (tümü/etkin/tamamlanan/başarısız), ayrıntı diyaloğu, hız grafiği ve yeniden tarama
- Kategori sistemi: dosya uzantısı/MIME ile otomatik kategorileme (görsel, video, ses, arşiv, belge, yürütülebilir, diğer)
- Zamanlanmış indirme: belirli bir tarihte indirme başlatma (en fazla 24 gün ileri)
- Otomatik yeniden deneme: başarısız indirmeler aralıklı olarak tekrar denenir (maks deneme ve gecikme ayarlanabilir)
- Aynalı sunucu desteği: birden fazla URL fallback; bir ayna başarısız olursa bir sonraki denenir
- Proxy desteği: HTTP(S) proxy kuralları (ör. `http=127.0.0.1:8080;https=127.0.0.1:8080;bypass=localhost`)
- Ayarlardan indirme klasörü seçme, **Kaydetmeden önce sor**, hız sınırı, eşzamanlılık, tarama, otomatik deneme, proxy ve uyarı seçenekleri
- İndirme geçmişi yeniden başlatmada korunur; geçmiş kayıtlarında aç/arşiv eylemleri çalışır (gizli oturumlar hariç)
- Kesilen indirmeler yeniden başlatılabilir ise **Devam et** düğmesi gösterilir
- Bildirim çubuğu ve araç çubuğunda indirme rozeti
- Ayrıntılar ve sınırlar: [`docs/indirme-guvenligi.md`](docs/indirme-guvenligi.md)

### Sıkıştırılmış dosyalar
- `nexora://archives`, araç çubuğundaki arşiv düğmesi, menü veya `Ctrl+Shift+A` ile arşiv görüntüleyici
- Desteklenen biçimler: ZIP (jar/apk/crx), TAR, TGZ/TAR.GZ, GZ, 7z, RAR, CAB, ISO, ARJ, LZH
- Klasörlerde gezinme, arşiv içi arama, metin/görsel/ikili dosya önizlemesi
- Tek dosya, seçili dosyaların tamamını veya tüm arşivi istediğiniz klasöre çıkarma
- Dosyayı doğrudan arşiv sayfasına sürükleyip bırakma; son açılanlar listesi
- İndirilen arşivler uzantı, MIME ve dosya imzasıyla algılanır; **Arşiv yöneticisinde aç** eylemi
- Windows "Birlikte aç" kaydı yalnızca Ayarlar → Dosya ilişkilendirmeleri onayıyla oluşturulur varsayılan uygulama değişmez
- ZIP/TAR işlemleri yerel kodla, 7z/RAR gibi biçimler pakete dahil 7-Zip ile yapılır
- Çıkarma sırasında zip-slip (yol kaçışı) ve toplam boyut denetimi yapılır

### PDF görüntüleyici (ek açıklamalar ve formlar)
- `nexora://pdf`, menü → **PDF dosyası aç…**, indirilen/açılan yerel PDF'ler veya adres çubuğuna `file:///…pdf` yazma; yerel PDF'ler Chromium'un yerleşik PDF motoruyla (`plugins: true`) tek sayfa halinde `nexora://pdf-file?id=…` akışından (Range/206 destekli) okunur
- **Ek açıklamalar:** vurgu, altı çizili, üstü çizili, not, metin kutusu ve serbest çizim (ink); 9 renk, opaklık kaydırıcısı, sayfa üzerinde sürükleme, seçim, silme ve `Delete`/`Esc` ile klavye kısayolları (`V/H/U/S/N/T/D/F/X`)
- **Formlar:** metin alanı, onay kutusu ve imza alanı; sayfaya sürükleyerek veya tıklayarak ekleme, alan adı/türü/değeri düzenleme, algılanan AcroForm (`/FT /Tx /Btn /Ch /Sig`) alanlarını listeye ekleyerek doldurma
- Sayfa/zoom kontrolleri, Chromium araç çubuğu ve kenar çubuğu gizlenmiş `#page=N&toolbar=0&navpanes=0&scrollbar=0&view=Fit` görünümü; yan panelde belge özeti, kayıt durumu, form listesi ve seçili öğe denetçisi
- **Yan kayıt (sidecar):** ek açıklamalar ve form değerleri orijinal PDF dosyasına yazılmaz; profil deposunda `pdfStudio.docs[documentId]` altında tutulur (otomatik kayıt, sayfa kapanırken bekleyen kaydı gönderme), senkron paketine dahil edilmez. **JSON dışa aktar** ile 1 tabanlı sayfa ve form verileri `.nexora-pdf.json` olarak kaydedilir, **Temizle** onayla yalnızca kaydı siler
- Sınırlar: en fazla 256 MB PDF, 5000 sayfa, 1000 ek açıklama, 200 form alanı, 300 form değeri, 200 belge; tüm işlemler cihazda kalır, harici ağ isteği yapılmaz
- `src/main/pdf.js` PDF doğrulama, sayfa/boyut/AcroForm ayrıştırma, kayıt doğrulama, Range akışı ve dışa aktarmayı; `src/pages/pdf.*` görüntüleyici arayüzünü içerir. `npm run test:pdf-viewer` ayrıştırma, sınırlar, kalıcılık, JSON dışa aktarma, 200/206/416 yanıtları, IPC/preload/menü/arayüz sözleşmesini denetler

### Dosya ilişkilendirmeleri
- Kurulum dosya ilişkilendirmesi oluşturmaz; **Ayarlar → Dosya ilişkilendirmeleri** anahtarı açıldığında kayıt yapılır
- Arşivler (zip, jar, apk, crx, tar, gz, 7z, rar, iso vb.), `.exe`, `.jpeg/.jpg`, `.png`, `.mp3`, `.mp4`, `.pdf` ve Office biçimleri **Birlikte aç → Nexora** listesine eklenir; varsayılan uygulama değişmez
- Kaldırıcı `Nexora.File` progid'ini ve tüm uzantı kayıtlarını hem HKCU hem HKLM'den temizler
- PDF'ler PDF görüntüleyicide; görsel, ses ve video dosyaları Nexora sekmesinde açılır
- Office dosyaları yalnızca dosya bilgi sayfasında açılır; makro riski nedeniyle bu sayfada **Sistem uygulamasıyla aç** sunulmaz
- `.exe`, `.bat`, `.cmd`, `.ps1`, `.msi`, `.hta`, `.js` gibi yürütülebilir dosyalar indirme listesinden veya dosya sayfasından açılmaz; yalnızca **Klasörde göster** sunulur
- NSIS kurulumunda kullanıcı/makine geneli kurulum seçimi sunulur (`perMachine: false`, `oneClick: false`)

### Çoklu işlem, sandbox ve güvenlik
- Her sekme kendi Blink renderer sürecinde; `WebContentsView` + `sandbox: true`,
  `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`
- `nexora://processes` veya menüden **Çoklu işlem ve güvenlik**: süreç/PID/CPU/bellek
  tablosu, sekme süreçleri ve yeniden başlatma, yardımcı süreç listesi
- Güvenlik kartı: sandbox, context isolation, Node entegrasyonu, web security,
  site izolasyonu, WebGPU, service worker ve donanım hızlandırma durumu
- `Shift+Esc` ile süreç panelini açma; site izolasyonu/WebGPU/donanım hızlandırma
  ayarları Chromium anahtarı olduğu için yeniden başlatma gerektirir
- HTTP/HTTPS istemcisi varsayılan olarak SSRF korumalıdır: özel/yerel ağ adresleri
  engellenir (`allowLocalNetworkRequests` ile istisna açılabilir).
- Native messaging varsayılan olarak kapalıdır; host çalıştırılabilirleri imza
  doğrulamasından geçer ve geçici/indirilenler/kullanıcı verisi klasörlerinden
  çalıştırılamaz.
- Uzak eklenti kataloğu yalnızca HTTPS üzerinden alınır; 5 MB boyut sınırı ve
  güvensiz adres kontrolü uygulanır.
- Site izolasyonu varsayılan olarak açık (`site-per-process` Chromium anahtarı);
  yeni kurulumlarda farklı site içerikleri ayrı renderer süreçlerinde çalışır
- Çökmüş bir sekme `nexora://crashed` sayfasına yönlendirilir; “Yeniden yükle”
  gerçek adresine döner, `Ctrl+R` ve bağlam menüsü **Yenile** aynı kurtarma yolunu
  kullanır; çökme bilgisi `telemetry.crash` günlüğüne yazılır

### DNS-over-HTTPS (DoH)
- Ayarlar → **Güvenlik ve performans** → DNS-over-HTTPS kartı
- **Varsayılan kapalıdır:** hiçbir sağlayıcı seçilmedikçe Chromium sistem DNS çözücüsünü kullanır ve ek DNS bağlantısı kurulmaz
- Sağlayıcılar: Kapalı, Otomatik (sistem), Cloudflare, Google, Quad9 ve Özel. Güvenli modda Chromium yalnızca seçilen HTTPS DoH sunucularına sorgu gönderir
- Özel sunucular virgül/satırla ayrılır; yalnızca `https://` kabul edilir, kimlik bilgisi içeren adresler reddedilir, en fazla 5 sunucu
- `app.configureHostResolver` ile uygulanır; geçersiz yapılandırma DoH'u kapatır ve tarayıcı sistem çözücüsüyle devam eder
- `npm run test:doh` adres doğrulama, sağlayıcı çözümleme, `configureHostResolver` çağrısı ve arayüz bağlarını denetler

### Güvenli gezinme (Safe Browsing + HTTPS önceliği)
- `safeBrowsing` varsayılan açıktır; yerleşik `src/store/safe-browsing.json`
  listesindeki **100.000** zararlı/kimlik avı alan adı ve alt alan adı
  engellenir. Kaynaklar: yerleşik test alan adları, OpenPhish Community Feed,
  CERT Polska uyarı listesi ve Phishing.Database (MIT); ad/adres/lisans
  bilgisi dosyanın `sources` alanında taşınır. Liste yalnızca geliştirme
  sırasında `npm run update:safe-browsing-list` ile yenilenir; uygulama
  varsayılan olarak hiçbir dış ağ çağırmaz ve listeyi **ilk sorguda**
  yükleyerek açılış yolunu beklemez
- İsteğe bağlı tehdit listesi yalnızca kullanıcı Ayarlar'da bir `https://`
  adresi verdiğinde alınır; JSON (`domains`/`hosts`) veya satır tabanlı
  liste (hosts dosyası, düz alan adı, URL, `||alan^`) desteklenir. 5 MB /
  100.000 alan adı sınırı ve 15 sn zaman aşımı uygulanır; önbellek profil
  klasöründe tutulur ve günde bir yenilenir
- Engellenen adres `nexora://blocked` sayfasına yönlendirilir; kullanıcı
  bilinçli olarak **Yine de aç** diyebilir. Aynı alan adından başlatılan
  indirmeler de engellenir
- `httpsUpgrade` varsayılan açıktır: üst düzey HTTP gezinmesi önce HTTPS ile
  denenir. Sertifika/bağlantı hatasında aynı adres bir kez HTTP üzerinden
  açılır ve o alan adı oturum boyunca tekrar yükseltilmez. `localhost`, özel
  ağ adresleri, tek etiketli host’lar, 80 dışı portlar ve `.onion` hariçtir
- **HTTPS-First tam implementasyon:** Ayarlar → Güvenli gezinme →
  **Sıkı HTTPS-First modu** açıkken HTTPS kurulamayan siteler otomatik HTTP’ye
  düşürülmez; `nexora://httpwarning` uyarı sayfası gösterilir. Kullanıcı
  iki adımlı onayla **7 gün boyunca** veya **her zaman** HTTP ile açabilir
- **Kalıcı HTTP istisnaları:** Onaylanan alan adları `httpsExceptions`
  olarak profilde saklanır (en fazla 200 kayıt, 7 günlük süre veya kalıcı,
  süre dolunca otomatik düşer, alt alan adlarını kapsar). Sağ tık menüsü →
  **Bu site için HTTP kullan (7 gün)** / **Bu site için HTTPS kullan** ile
  anında açılıp kapatılabilir; Ayarlar’daki listeden tek tek veya toplu
  kaldırılır. Gizli pencerelerde istisnalar yalnızca bellek içinde tutulur
  ve diske yazılmaz
- `src/main/https-first.js` ağ isteği yapmayan saf doğrulama/saklama
  mantığını içerir; `npm run test:https-first` istisna süresi, alan adı
  eşleşmesi, sıkı mod uyarı sayfasını ve arayüz bağlarını denetler
- Ayarlar → **Güvenli gezinme**; durum `nexora://processes` güvenlik kartında
  ve `npm run test:safe-browsing` denetiminde görünür

### Çökme kurtarma ve süreç izolasyonu
- Site izolasyonu (`site-per-process`) varsayılan açık; sandbox/context isolation
  aynı renderer içinde korunur
- Renderer çökmesi (`render-process-gone`) sekme bazında tespit edilir; `clean-exit`
  normal kapanışı yalnızca kaydeder
- Çöken sekme `nexora://crashed` çökmebandına yönlendirilir; adres çubuğundaki
  gerçek URL korunur, “Yeniden yükle” ile güvenli biçimde geri açılır
- `internal:processes:reload` çökmüş sekme için yeniden başlatır; sekme listesi ve
  güvenlik kartı çökmü sayısını, süreç izolasyon özetini ve site izolasyonu durumunu
  gösterir
- Otomatik yeniden yükleme yoktur; kullanıcı kararıyla kurtarma sayfasından ya da
  klavye ile geri yükleme yapılır
- `npm run test:isolation`: site izolasyonu varsayılanı, sandbox sözleşmesi, çökmeband
  akışı, yeniden yükleme ve telemetri kaydı denetimi

### Reklam engelleyici
- `nexora://adblock`, araç çubuğundaki kalkan düğmesi veya `Ctrl+Alt+A`
- Yerel `src/adblock/filters.txt` listesi; varsayılan olarak çevrimdışı çalışır
- `webRequest.onBeforeRequest` ile ağ isteği engelleme + CSS seçicileriyle öğe gizleme
- İzin verilen domainler, özel kurallar (`|| alan^`, `@@|| alan^`, `alan##.sinif`),
  test aracı ve engellenen istek istatistikleri
- **Filtre abonelikleri:** yalnızca kullanıcının eklediği HTTPS listeleri; liste
  yalnızca **Abone ol** veya **Yenile** düğmesine basıldığında indirilir, arka planda
  otomatik güncellenmez. Yerel/özel ağ adresleri, kimlik bilgili URL'ler ve HTTP
  reddedilir; kurallar cihazda önbelleğe alınır, abonelik tek tıkla kapatılabilir
- Araç çubuğunda engellenen istek rozeti; ayarlardan aç/kapat

### Okuyucu modu ve sesli okuma
- Etkin sayfada sağ tık → **Okuyucu modu**, menü veya `Ctrl+Alt+R`
- Sayfaya yalnızca geçici bir CSS ve kök sınıfı eklenir; gezinme, reklam ve kenar çubukları gizlenir, içerik 720 px genişlikte serif yazıyla okunur
- Alt ortadaki **okuyucu çubuğu**: oku/duraklat, durdur, 0,8×–1,5× hız ve ses seçimi
- **Sesli okuma (TTS)** tamamen yerel `speechSynthesis` ile çalışır; metin hiçbir ağ isteğine gönderilmez, ses cihazdan çıkmaz. `Ctrl+Alt+Shift+R` ile oku/duraklat
- Uzun cümleler 180 karakterlik parçalara bölünür; `article`/`main`/`body` sırasıyla okunabilir kök seçilir. Okuyucu modu kapanınca çubuk ve ses temizlenir
- `npm run test:reader-tts` CSS, metin ayıklama/parçalama, eylem doğrulama ve arayüz bağlarını denetler

### Çoklu dil desteği (12 arayüz dili)
- Desteklenen diller: Türkçe (`tr`), İngilizce (`en`), Almanca (`de`), Fransızca (`fr`), İspanyolca (`es`), İtalyanca (`it`), Portekizce (`pt`), Rusça (`ru`), Arapça (`ar`), Japonca (`ja`), Çince (`zh`), Korece (`ko`)
- Ayarlar → Görünüm → **Dil** seçicisi; `de-DE`, `pt_BR`, `zh-CN` gibi bölge ekleri taban koda indirgenir, bilinmeyen kodlar Türkçe’ye düşer
- Sözlük `src/pages/shared/strings.json` ve gömülü kopya `src/pages/shared/i18n.js` içinde 91 anahtar × 12 dille birebir eş tutulur; ana süreç `src/main/i18n.js` aynı sözlüğü kullanır
- Çeviri sırası: seçili dil → İngilizce → Türkçe → anahtar. Arapça seçildiğinde belge `lang="ar" dir="rtl"` olur; diğer diller `ltr`
- `npm run test:i18n-languages` dil sayısını, anahtar kapsamasını, `strings.json` ↔ `i18n.js` eşliğini, kod normalizasyonunu, RTL yönünü ve ayarlar seçicisini denetler

### AI Asistanı
- `nexora://ai`, araç çubuğundaki yıldız düğmesi veya `Ctrl+Alt+I`
- Varsayılan **Yerel** mod: Electron `utilityProcess` içinde çalışan heuristik
  özetleme/başlık çıkarma/soru yanıtlama; hiçbir veri cihazdan çıkmaz
- İsteğe bağlı OpenAI uyumlu uzak servis (endpoint, model, API anahtarı);
  anahtar yalnızca bu cihazda saklanır ve senkron paketine dahil edilmez
- Aktif sayfanın metnini bağlam olarak kullanma, sohbet ve hızlı işlemler

### Çeviri
- `nexora://translate`, `Ctrl+Alt+T` veya menüden **Çevir**: metin çeviri sayfası
- **Tam sayfa çeviri:** etkin web sayfasında sağ tık → **Sayfayı çevir** veya `Ctrl+Alt+Shift+T`; sayfa metni yerinde çevrilir, başlık ve `lang` etiketi güncellenir
- Varsayılan yerel sözlük; uzak servis yalnızca Ayarlar → Çeviri servisi bölümünde geçerli bir HTTPS uç noktası verilirse ve kullanıcı çeviriyi başlatırsa çağrılır; sayfa metni toplu JSON isteğiyle gönderilir
- Hedef dil **Sayfa çeviri dili** ayarından seçilir (Türkçe/English/Deutsch/Français); seçim menüdeki dil listesiyle eşlenir
- **Özgün sayfayı göster** çevrilmiş metinleri, başlığı ve dil etiketini geri yükler; yeni belgeye gezinince çeviri durumu sıfırlanır
- Kod/`pre`, form alanları, medya, `contenteditable`, `translate="no"` ve gizli öğeler çevrilmez; çevrilmiş sekmelerde "Ç" rozeti görünür

### Parola yöneticisi, üretici ve sızıntı denetimi
- `nexora://passwords` veya menüden **Şifreler**, `Ctrl+Alt+K`
- Kayıtlı parolalar işletim sisteminin güvenli deposunda (`safeStorage`) şifreli tutulur; düz metin diske yazılmaz
- **Parola üretici:** 8–64 karakter, küçük/büyük harf, rakam ve sembol seçimi; karışabilecek `I l 1 O 0 o` karakterleri gizlenebilir
- Üretim tarayıcının kriptografik rastgele kaynağıyla yapılır; parola hiçbir ağ isteğine eklenmez
- Yazılan ve üretilen parola için yaklaşık entropi tabanlı güç göstergesi (çok zayıf → çok güçlü)
- **Sızıntı denetimi:** yalnızca **Sızıntı denetle** düğmesine basıldığında Have I Been Pwned k-anonimlik API'sine SHA-1 özetinin ilk 5 karakteri gönderilir; parola veya özetin kalanı cihazdan çıkmaz
- Sızıntı sonucu kayıt satırında **Temiz** / **N sızıntı** rozetiyle gösterilir; otomatik denetim ve arka plan ağ çağrısı yoktur

### Bulut senkronizasyonu
- `nexora://sync` veya menüden **Bulut senkronizasyonu**, `Ctrl+Alt+Y`
- Yerel klasör (OneDrive vb.) veya WebDAV hedefi; kimlik bilgileri cihazda kalır
- WebDAV adresi yalnızca `https://` veya yerel `localhost`/`127.0.0.1` olabilir; uzak düz HTTP ile şifre açık gönderilmez
- **v2** paketinde yer imleri, yer imi klasörleri, geçmiş, eklentiler, kaydedilmiş oturumlar, site izinleri, PWA kayıtları ve gizli olmayan ayarlar profil/cihaz bilgisiyle birlikte taşınır
- Ayar ve site izni çakışmaları taban çizgisine göre tespit edilir; çakışan kayıtlar sayfada yerel/uzak seçeneğiyle çözülür
- Başarısız senkron için üstel yeniden deneme (30 sn → 15 dk); veri değişmediyse uzak dosya yeniden yazılmaz
- `aiKey`, `syncPass`, `translationKey`, `telemetryId`, `telemetryEndpoint`, `fileAssociations` ve eklenti yerel yolları hiçbir zaman gönderilmez
- Otomatik senkron (5/15/30/60 dk), elle yedek dışa/içe aktarma

### PWA ve WebGPU
- `nexora://apps` veya `Ctrl+Alt+P`: sitenin manifest dosyasını okuyup uygulama olarak kurar
- Uygulamalar `appMode` penceresinde (adres/sekmeler gizli) açılır; `manifest`,
  `start_url`, `scope`, tema rengi ve ikon desteklenir
- `nexora://devtools` veya `Ctrl+Alt+D`: DevTools açma, önbellek temizleme,
  WebGPU/WebGL durumu ve canlı konsol logları (`F12` / `Ctrl+Shift+I` klassik DevTools)
- WebGPU, site izolasyonu ve donanım hızlandırma ayarları Ayarlar → Güvenlik ve performans

### Gizlilik
- Gizli pencereler (`Ctrl+Shift+N`): ayrı oturum bölümü, kalıcı olmayan çerez/önbellek
- Gizli pencerede "Gizli" rozeti ve yeni sekmede bilgilendirme
- Gizli pencerede üst siteler/yer imleri önerileri gösterilmez
- Do Not Track başlığı, izinler yalnızca tam ekran/pointer lock ile sınırlı
- User-Agent içinden `Electron/...` ve `Nexora/...` temizlenir
- Yerel günlükler kırmızılanır; çökme raporları ve ağ gönderimi yalnızca açık onayla etkinleşir (`nexora://diagnostics`)

### Arayüz
- Karanlık, aydınlık ve sistem teması
- Yeni sekme sayfası: saat/tarih, arama kutusu, yer imi çipleri
- Tema, arama motoru, giriş sayfası, indirme klasörü, indirme kuyruğu/hız sınırı/tarama, yer imi çubuğu ayarları
- Nexora menüsü (`⋮`): yeni sekme/pencere, son kapatılan sekmeler, sekme çoğaltma,
  adres kopyalama, bölünmüş ekran, geçmiş/yer imleri/indirmeler, yakınlaştırma yüzdesi,
  tam ekran, tema ve arama motoru seçimi, yazıcı/PDF araçları (PDF dosyası açma dahil),
  sıkıştırılmış dosya açma, eklenti mağazası ve eklentiler
- Uygulama arayüzü Türkçe; site içeriği, tarayıcı motorunun İngilizce hata
  metinleri ve üçüncü taraf eklenti arayüzleri İngilizce kalabilir

### Güncelleme
- Kurulu sürümde, geçerli bir feed varsa açılıştan 12 sn sonra sessiz güncelleme denetimi
- `⋮ → Güncellemeleri denetle` ile elle denetim
- Araç çubuğu altında indirme ilerlemesi ve "Yeniden başlat" bildirimi
- `npm run dist:publish` ile generic sunucuya HTTP PUT yükleme + doğrulama
- `npm run test:update` derleme, yayın ve paketli uygulama durumunu tek koşuda doğrular
- Geliştirme modunda güncelleme denenmez, açıklayıcı mesaj gösterilir

## Mühendislik ve kalite

### Otomatik regresyon ve CI
- `npm run test:parity`: preload kanal çağrıları ile `ipcMain` kayıtlarını iki yönlü denetler, yinelenen kanal bulur
- `npm run test:chrome-api` (12 kontrol): `chrome.*` köprüsünün 12 API alanını, literal IPC kanallarını ve temel işlevlerini (tabs, storage, scripting, permissions, DNR) sahte ana süreç bağlamıyla doğrular
- `npm run test:session` (12 kontrol): SNSS/JSON ayrıştırma, atlanan öğe nedenleri ve rapor şekli; `npm run test:setup` (10 kontrol): diyalogsuz profil geçişi
- `npm run test:sync` / `npm run test:extensions`: gizli alan dışlamasını ve eklenti bildirimlerini denetler; `test:extensions` 10 kontrolle chrome.runtime, Web Store akışı ve mağaza UI sözleşmesini de doğrular
- `npm run test:tab-memory`: arka plan sekmelerinin view’ini bağlı tutmayan davranışı kaynak düzeyinde kilitler
- `npm run test:tab-sleep` (20 kontrol): sekme uykusu koşullarını/uyanma yolunu, ayar varsayılanlarını, süreç sayfasını, `chrome.tabs.discard` köprüsünü ve arayüz rozetini kaynak düzeyinde denetler
- `npm run test:page-translation` (23 kontrol): tam sayfa çeviri betiklerini (toplama/uygulama/geri yükleme), toplu çeviri sırasını ve parçalamayı, https zorunluluğunu, menü/kısayol/ayar/rozet bağlarını ve yeni ayarların eski profillere birleşmesini denetler
- `npm run test:bookmarks` (18 kontrol): klasör ağacı oluşturma/taşıma/silme-üst klasöre devretme, döngü ve derinlik sınırı, Chrome/Edge klasörlü içe aktarma, senkronizasyon süzgeci, IPC/preload kanalları ve arayüz bağlarını denetler
- `npm run test:passwords` (15 kontrol): parola üretici karakter kümelerini/uzunluk sınırlarını, entropi etiketlerini, SHA-1 ve HIBP yanıt ayrıştırmasını, yalnızca 5 karakterlik önek gönderimini, HTTPS zorunluluğunu, kasa `peek` sayacını ve arayüz/IPC bağlarını denetler
- `npm run test:vertical-tabs` (6 kontrol): dikey yerleşim grid'ini, kenar çubuğu genişliğinin içerik görünümüne uygulanmasını, dikey sürükleme eksenini, ayar/menü/kısayol ve IPC bağlarını denetler
- `npm run test:memory-saver` (10 kontrol): bellek tasarrufu modlarını, zaman aşımı/bellek baskısı planlamasını, sistem belleği eşiğini, istatistik sayaçlarını, site istisnalarını, IPC/preload köprüsünü ve ayarlar arayüzünü denetler
- `npm run test:store-catalog` (7 kontrol): en az 20 yerleşik eklentiyi, ad/id/klasör tekilliğini, katalog ↔ manifest tutarlılığını, `<all_urls>` dışında izin olmamasını, simge SVG'lerini, içerik betiklerinin söz dizimini ve ağsız çalışmasını, mağaza klasör kurulumu ve belge/test hattını denetler
- `npm run test:pdf-viewer` (15 kontrol): PDF sürüm/sayfa/boyut/dönüş ve AcroForm ayrıştırmasını, ek açıklama/form doğrulama ve sınırlarını, Range 200/206/416/404 akışını, yan kaydın profilde kalıcılığını ve temizlenmesini, 1 tabanlı JSON dışa aktarmayı, IPC/preload/menü/adres yönlendirme bağlarını, görüntüleyici CSP/arayüz sözleşmesini ve ağsız çalışmayı denetler
- `npm run test:i18n-languages` (8 kontrol): 12 dilin eksiksiz anahtar kapsamasını, gömülü sözlüğün `strings.json` ile eşliğini, dil kodu normalizasyonunu, ana süreç çevirisini, Arapça RTL yönünü ve ayarlar seçicisini denetler
- `npm run test:https-first` (9 kontrol): HTTPS-First alan adı normalizasyonunu, süresi dolmuş/bozuk istisnaların temizlenmesini, alt alan adı eşleşmesini, 7 gün/kalıcı/365 gün süre kurallarını, sıkı mod uyarı sayfasını, IPC/preload köprüsünü ve ayarlar arayüzünü denetler
- `npm run test:doh` (6 kontrol): DoH adres doğrulamasını (yalnızca HTTPS, kimlik bilgisi reddi, sunucu sınırı), sağlayıcı çözümlemesini, `configureHostResolver` çağrısını, varsayılan kapalılığı ve arayüz bağlarını denetler
- `npm run test:reader-tts` (7 kontrol): okuyucu CSS'ini, tamamen yerel `speechSynthesis` kullanımını, metin ayıklama/parçalama sınırlarını, eylem enjeksiyonu korumasını, kapatma temizliğini ve menü/klavye bağlarını denetler
- `npm run test:adblock-subscriptions` (13 kontrol): abonelik adresinde HTTPS/SSRF kurallarını, güvenli liste ayrıştırma ve CSS enjeksiyon korumasını, kural sınırını, yalnızca kullanıcı isteğiyle indirmeyi, önbellek/kapatma davranışını ve arayüz/IPC bağlarını denetler
- `npm run test:downloads` (11 kontrol): indirme kuyruğu/sözleşmeleri, Range ve SHA-256 yardımcıları, Defender çıktısı, gerçek loopback HTTP parçalı indirme ve mevcut parçadan devam
- `npm run test:tcp` (11 kontrol): C++ Winsock eklentisi veya JS `net` yedeğiyle loopback yankısı, HTTP Range/chunked/yönlendirme, `probeRange` ve dört parçalı TCP indirmesi; iki arka uç da sınanır
- `npm run test:ftp` (20 kontrol): loopback FTP/FTPS sunucusuna karşı pasif/aktif mod, `SIZE`/`REST` yokluğunda tek akış indirmesi, açık/örtük TLS, aktif TLS veri kanalı, kimlik doğrulama ve iptal yolları
- `npm run test:default-browser` (8 kontrol): opt-in `RegisteredApplications`/`Capabilities` kaydı, Windows `UserChoice`'a dokunmama, kaldırıcı temizliği ve IPC/preload eşleşmesi
- `npm run test:drm` (21 kontrol): yerel CDM taraması, EME probu ve bilgi çubuğu betikleri, bildirim tekilleştirme, dışa açma sınırı ve sistem tarayıcısı adayları
- `npm run update:safe-browsing-list`: OpenPhish, CERT Polska ve Phishing.Database kaynaklarını indirip yerleşik tehdit listesini üretir (yalnızca geliştirme sırasında ağ çağrısı yapar; uygulama asla çağırmaz)
- `npm run build:native`: C++ TCP eklentisini node-gyp ile derler (`--strict` ile hata koda yansır)
- `npm run dist:smoke:cdp` (54 kontrol): gerçek Electron/Blink sürecinde CDP üzerinden Web Store uçtan uca akışını (uzak katalog → mağaza sayfası → istatistik paneli → sıralama/filtre → ayrıntı diyaloğu → kurulum → rozetler → güncelleme → kaldırma), normal, parçalı ve C++ TCP indirmeyi (Range + SHA-256 + geçici dosya temizliği), arşiv, dosya ilişkilendirme durumu, AI, sync, PWA, telemetri, site izolasyonu/çökme kurtarma ve GPU akışlarını sınar
- `npm run test:isolation`: site izolasyonu varsayılanı, renderer sandbox sözleşmesi, çökmeband akışı ve yeniden yükleme davranışını kaynak düzeyinde denetler
- `npm run test:privacy`: temiz profille paketlenmiş uygulamayı 14 saniye CDP ile izler, placeholder güncelleme adresi varken dış ağ isteği sayısının **0** olduğunu kanıtlar; rapor `artifacts/privacy/network-zero.json`
- `npm run test:update`: `dist/` → `feed:prepare` → yerel PUT yayın → paketli uygulamada `latest.yml`, yeni sürüm, indirme ve placeholder reddini tek koşuda doğrular; rapor `artifacts/update/update-pipeline.json`
- `npm run test:visual`: içe aktarma raporunu paketli uygulamada CDP ile doğrular; ekran görüntüsü `artifacts/visual/import-skipped.png`, rapor `artifacts/visual/import-skipped.json`
- `npm run test:memory-target`: 20 sekme yükünü 5 kez tekrarlar, sekme başına renderer özel baytını **24 MiB** eşik ve ±2 MiB toleransla doğrular; ham veri `artifacts/performance/memory-target.json`
- `npm run test:benchmark`: standart benchmark setinin senaryo, fixture, gizlilik ve çıktı sözleşmesini tarayıcı başlatmadan denetler
- İndirme testleri gerçek bir loopback HTTP sunucusunda `206 Partial Content`, parça birleştirme ve SHA-256 akışını doğrular; yerel HTTP fixture sunucuları indirme ve PWA manifest senaryolarını besler, harici ağ gerekmez
- `.github/workflows/ci.yml`: statik denetimler, IPC paritesi, Windows'da **imzalı** kurulum/CDP/regresyon (her push'ta `cert:dev` → `dist:signed` → `verify-signature`), güncelleme hattı, görsel doğrulama, bellek hedefi, standart benchmark seti, performans profili ve yükleyici sözleşmesi
- `.github/workflows/release.yml`: `vX.Y.Z` etiği (package.json sürümüyle eşleşmeli) veya elle çalıştırmada secret'lardan imzalı sürüm üretir, imza zincirini `Valid` doğrular, `test:update` ile güncelleme hattını uçtan uca koşar ve `NEXORA_PUBLISH_TOKEN` tanımlıysa feed'i yayınlar
- CI çıktıları `dist/*.exe` ve `artifacts/{performance,privacy,cdp,update,visual,logs}/**` olarak yüklenir; CDP, güncelleme hattı, görsel ve bellek sonuçları iş sayfasının özetine de yazılır

### chrome.* API köprüsü
Nexora arayüzü ve iç sayfaları, Chrome uzantı API'lerinin bir alt kümesine
`window.chrome` üzerinden erişir (`window.nexoraChrome` takma adı da aynı
nesneyi gösterir; Chromium `window.chrome` tanımlıysa çakışma yutulur). Her API
alanı **tek bir IPC kanalı** kullanır
(`chrome:<alan>` gövdesi `{ method, args }`); böylece `test:parity` her alanı
tek tek görür ve yeni kanal sayısı 220'den 232'ye çıkar (yer imi klasörü,
taşıma, parola güvenliği, filtre aboneliği, dikey sekme kenar çubuğu, HTTPS-First istisna, bellek tasarrufu, site istisnası ve PDF görüntüleyici kanallarıyla toplam 263).

| Alan | Kanal | Metotlar |
| --- | --- | --- |
| `chrome.tabs` | `chrome:tabs` | `query`, `get`, `create`, `update`, `remove`, `reload`, `duplicate`, `discard` |
| `chrome.storage` | `chrome:storage` | `local`/`session` için `get`, `set`, `remove`, `clear` |
| `chrome.runtime` | `chrome:runtime` | `id`, `getManifest`, `getURL`, `getPlatformInfo` |
| `chrome.action` | `chrome:action` | `setBadgeText`, `setBadgeBackgroundColor`, `setTitle`, `setIcon`, `getState` |
| `chrome.contextMenus` | `chrome:context-menus` | `create`, `update`, `remove`, `removeAll`, `list` |
| `chrome.scripting` | `chrome:scripting` | `executeScript`, `insertCSS`, `removeCSS` |
| `chrome.webNavigation` | `chrome:web-navigation` | `getFrame`, `getAllFrames` |
| `chrome.webRequest` | `chrome:web-request` | `addListener`, `removeListener` (yalnızca gözlem) |
| `chrome.permissions` | `chrome:permissions` | `getAll`, `contains`, `request`, `remove` |
| `chrome.sidePanel` | `chrome:side-panel` | `setOptions`, `getOptions`, `setPanelBehavior`, `open`, `close` |
| `chrome.offscreen` | `chrome:offscreen` | `createDocument`, `closeDocument`, `hasDocument`, `sendMessage` |
| `chrome.declarativeNetRequest` | `chrome:dnr` | `update/getSessionRules`, `update/getDynamicRules`, `isRegexSupported` |

Kısıtlar: `chrome.webRequest` engelleme yapmaz; yalnızca
`chrome:web-request-completed` olayını iletir. Engelleme
`chrome.declarativeNetRequest` kurallarıyla uygulanır ve mevcut reklam filtresi
dinleyicisine sorulur (ayrı bir `onBeforeRequest` kaydı açılmaz, böylece reklam
engelleme bozulmaz). `chrome.sidePanel.open/close` arayüze
`chrome:side-panel` olayı gönderir; panelin görsel yerleşimi arayüz katmanındadır.
`chrome.offscreen` gizli bir `BrowserWindow` kullanır ve aynı anda tek belgeye izin verir.
Üçüncü taraf eklentiler Electron'un yerleşik `session.loadExtension` desteğini
kullanmaya devam eder; bu köprü Nexora'nın kendi sayfaları içindir.

### Bellek tasarrufu (Memory Saver)
- Chrome’un Memory Saver’ı gibi çalışan iki modlu politika: **Dengeli** (varsayılan; seçilen uyku süresi sonunda arka plan sekmesini uyutur) ve **Maksimum** (süre en fazla 1 dakika; sistem belleği %90’ı aştığında arka plan sekmelerini beklemeden uyutur)
- Ayarlar → Güvenlik ve performans → **Bellek tasarrufu (Memory Saver)**: `tabSleep` anahtarı, `memorySaverMode` seçicisi, `memorySaverPressure` baskı koruması ve `tabSleepMinutes` süresi
- Durum alanı anlık olarak mod, süre, uyuyan sekme sayısı, tahmini serbest bellek (uyuyan sekme başına 40 MB), toplam uyutulan/geri yüklenen sekme ve sistem bellek kullanımını gösterir; **Şimdi uyut**, **Tümünü uyandır** ve **İstatistikleri sıfırla** düğmeleriyle yönetilir
- **Bu siteler asla uyumasın** listesi: alan adı/URL girilerek eklenir (alt alan adları da eşleşir), etkin site tek tıkla eklenebilir; listedekiler zaman aşımında/baskıda/manuel "Tümünü uyut"ta uyutulmaz. Liste profil ayarlarında (memorySaverExceptions) tutulur, gizli pencerede yalnızca oturum belleğindedir.
- Uyuyan sekme; etkin/bölünmüş, sabitlenmiş, ses çalan, yüklenen, çökük veya dahili `nexora://` sayfası değilse ve indirme sürmüyorsa uyur; seçilince sayfa yeniden yüklenir, yer imi/geçmiş/sekme durumu korunur
- Sayaçlar profil deposunda (`memorySaverStats`) tutulur; gizli pencerelerde diske yazılmaz. Sağ tık menüsü → Araçlar altında “şimdi uyut / uyandır” eylemleri vardır
- `npm run test:memory-saver` mod/süre/baskı planlamasını, istatistikleri, site istisnalarını, IPC/preload köprüsünü ve ayarlar arayüzünü denetler

### Performans ve bellek profilleme
- `npm run perf:profile`: CDP `Performance.getMetrics` ile çok sekme, uzun oturum ve GPU/WebGPU senaryolarını örnekler
- `npm run perf:compare`: Nexora, Edge ve varsa Chrome için soğuk açılış, sekme belleği ve CPU karşılaştırması yapar; sonuçlar [`docs/performans-karsilastirma.md`](docs/performans-karsilastirma.md) dosyasına yazılır
- `npm run bench:standard`: Nexora, Edge ve varsa Chrome için yerel standart benchmark setini (DOM güncelleme, JS hesaplama, Canvas çizim, yerleşim) çalıştırır; sonuçlar [`docs/benchmark-seti.md`](docs/benchmark-seti.md) ve `artifacts/performance/benchmark-standard.json` dosyalarına yazılır
- `NEXORA_BENCH_RUNS` (varsayılan 3), `NEXORA_BENCH_DURATION_MS` (varsayılan 2000) ve `NEXORA_BENCH_BROWSERS` ile benchmark ayarlanır; resmî Speedometer/JetStream/MotionMark sonuçları değildir, yerel ve tekrarlanabilir sentetik bir settir
- `NEXORA_COMPARE_TABS` (varsayılan 20), `NEXORA_COMPARE_SECONDS` (varsayılan 10) ve `NEXORA_COMPARE_WORKLOAD_RUNS` (varsayılan 3) ile yük ayarlanır; `NEXORA_COMPARE_BROWSERS=nexora` tek tarayıcıya odaklanır
- Çalışma kümesi işletim sistemi önbelleğine göre kaydığı için bellek kararı özel bayt üzerinden verilir; 90 MiB çalışma kümesi değeri raporda bilgi olarak kalır
- Arka plan sekmelerinin `WebContentsView`’leri görünüm hiyerarşisinden ayrılır; yalnızca etkin/bölünmüş görünümler kompozitör yüzeyi tutar, sayfa durumu korunur
- **Sekme uykusu (bellek tasarrufu):** Ayarlar → Güvenlik ve performans altında `Sekme uykusu` açıksa, arka plana ayrılmış sekmeler varsayılan **5 dakika** sonra uyur (30 sn'de bir taranır). Uyuyan sekmenin `WebContentsView`'i ve renderer süreci kapatılır; adres, başlık, geri/ileri geçmişi, yakınlaştırma, ses ve grup durumu korunur. Sekme seçildiğinde ya da içerik erişimi gerektiğinde kayıtlı adresinden yeniden yüklenerek uyanır. Sabitlenmiş, ses çalan, yüklenen, çökmüş ve dahili `nexora://` sekmeler uyumaz; indirme sürerken tarama atlanır. Zamanlayıcı pencere kapanışında temizlenir, uyku durumu `nexora://processes` ve sekme rozetinde görünür
- JSON raporu `artifacts/performance/nexora-perf-<zaman>.json` yoluna yazılır; JS yığını, düğüm sayısı, layout/style ve görev süreleri karşılaştırılır
- Süreç belleği `nexora://processes`, GPU bilgisi `nexora://devtools` ve CDP `SystemInfo.getInfo` üzerinden toplanır

### Tanılama, telemetri ve çökme raporları
- Yerel günlükler her zaman `logs/nexora.log` altına kırmızılanmış olarak yazılır; parola/anahtar/token, `şifre: ...` / `token=...` biçimindeki serbest metin sırları ve URL sorgu gizlileri kaydedilmez
- `npm run test:security` (11 kontrol): yürütülebilir dosya engeli, WebDAV HTTPS kuralı, log kırmızılama, feed placeholder reddi ve **imzalı dağıtım hattı sözleşmesi** (`dist:signed` → `build.js` devri, imza doğrulama, CI'da zorunlu imzalı kurulum, yayın akışı secret/zincir kontrolleri) denetimlerini çalıştırır
- `npm run test:safe-browsing`: liste ayrıştırma, alan adı eşleşmesi, HTTPS yükseltme/geri dönüş kodları, uzak liste doğrulaması, gezinme/indirme kancaları ve yerleşik listenin büyüklüğü/kaynak metadata'sı (≥10.000 benzersiz kayıt, metadata bloklanmıyor) denetler
- Telemetri ve çökme raporları varsayılan kapalıdır; **Ayarlar → Tanılama ve çökme raporları** ile açılır
- Uç nokta yalnızca geçerli `https://` olabilir; `.example` ve kullanıcı bilgisi içeren adresler reddedilir
- `nexora://diagnostics` sayfası günlükleri, çökme raporlarını ve bekleyen kuyruk sayısını gösterir; kuyruk elle gönderilebilir, günlükler ve raporlar temizlenebilir (kuyruk için ayrı temizleme düğmesi yoktur)
- Ağ isteği yalnızca onay + geçerli uç nokta varsa yapılır; varsayılan kurulumda hiçbir telemetri trafiği yoktur
- Yeni sekme, yer imleri ve geçmiş faviconları adresin ilk harfinden yerel olarak üretilir; soğuk açılışta sitelere favicon isteği gönderilmez
- Güncelleme feed’i HTTPS veya yerel sunucu olabilir; `.example` placeholder’ı reddedilir ve 12 saniyelik arka plan denetimi kurulmaz
- `npm run test:privacy`, CDP `Target.setAutoAttach` + `Network.enable` ile tüm hedefleri izleyip 14 saniyede dış istek **0** olduğunu raporlar; ci.yml bu kapıyı Windows paketi üzerinde çalıştırır

## Klavye kısayolları

| Kısayol | İşlev |
| --- | --- |
| `Ctrl+T` / `Ctrl+Shift+T` | Yeni sekme / kapatılan sekmeyi aç |
| `Ctrl+W` / `Ctrl+Shift+W` | Sekmeyi kapat / çalışma alanını kaydet |
| `Ctrl+N` / `Ctrl+Shift+N` | Yeni pencere / gizli pencere |
| `Ctrl+Tab`, `Ctrl+Shift+Tab` | Sekmeler arasında geçiş |
| `Ctrl+1..9` | Sekmeye git (9 = son sekme) |
| `Ctrl+L` / `Alt+D` / `F6` | Adres çubuğuna odaklan |
| `Ctrl+K` | Adres çubuğunda arama modu |
| `Ctrl+R` / `F5`, `Ctrl+Shift+R` | Yenile / önbelleği yok sayarak yenile |
| `Alt+Sol` / `Alt+Sağ` | Geri / ileri |
| `Ctrl+F` / `F3` | Sayfa içinde ara |
| `Ctrl+G` / `Ctrl+Shift+G` | Sonraki / önceki eşleşme |
| `Ctrl+D` | Yer imine ekle / çıkar |
| `Ctrl+H` / `Ctrl+J` / `Ctrl+Shift+O` | Geçmiş / indirmeler / yer imleri |
| `Ctrl+Shift+B` | Yer imi çubuğunu aç/kapat |
| `Ctrl+P` / `Ctrl+S` / `Ctrl+U` | Yazdır / kaydet / kaynağı görüntüle |
| `Ctrl+Shift+S` | Bölünmüş ekranı aç/kapat |
| `Ctrl+E` | Eklentileri yönet |
| `Ctrl+Shift+E` | Eklenti mağazası |
| `Ctrl+Shift+A` | Arşivler |
| `Ctrl+Alt+A` | Reklam engelleyici |
| `Ctrl+Alt+I` | AI Asistanı |
| `Ctrl+Alt+T` / `Ctrl+Alt+Shift+T` | Metin çeviri sayfası / etkin sayfayı yerinde çevir |
| `Ctrl+Alt+R` / `Ctrl+Alt+Shift+R` | Okuyucu modu / sesli oku-duraklat |
| `Ctrl+Alt+Shift+V` | Dikey sekmeleri aç/kapat |
| `Ctrl+Alt+S` | Oturumlar |
| `Ctrl+Alt+K` | Şifre yöneticisi |
| `Ctrl+Alt+Y` | Bulut senkronizasyonu |
| `Ctrl+Alt+P` | PWA uygulamaları |
| `Ctrl+Alt+D` | Geliştirici paneli |
| `Shift+Esc` | Çoklu işlem ve güvenlik |
| `Ctrl+ +/- / 0` | Yakınlaştır / uzaklaştır / %100 |
| `Ctrl+,` | Ayarlar |
| `F11` / `F12` | Tam ekran / geliştirici araçları |

## Dosya düzeni

```
nexora/
├─ package.json               Electron ve electron-builder yapılandırması
├─ assets/                    Uygulama simgeleri
├─ native/tcp/                C++ Winsock TCP eklentisi (N-API, binding.gyp)
├─ .github/workflows/ci.yml  Statik, regresyon, performans ve yükleyici CI işleri
├─ .github/workflows/release.yml İmzalı sürüm/yayın akışı (secret'lar + dist:signed)
├─ scripts/                   İmzalama, test ve güncelleme akışı betikleri
│  ├─ build.js                electron-builder sarmalayıcısı (dist/dist:dir)
│  ├─ feed-config.js          Derleme zamanı feed doğrulaması
│  ├─ test-update-pipeline.js  Güncelleme/yayın hattı uçtan uca testi
│  ├─ make-dev-cert.js        Yerel test sertifikası (cert:dev)
│  ├─ signed-build.js         İmzalı derleme (dist:signed, --no-sign); build.js'e devreder ve çıktıyı doğrular
│  ├─ verify-signature.js     Authenticode imza/zincir doğrulaması (sign:verify, --require-valid, --json)
│  ├─ check-release.js        Yayın secret'ları ve etiket↔sürüm kontrolü (release.yml)
│  ├─ build-inno.js           Inno Setup derlemesi (dist:inno)
│  ├─ nexora-inno.iss         Inno kurulum/kaldırma sözleşmesi
│  ├─ smoke-inno.js           Inno sessiz kurulum testi (test:inno)
│  ├─ prepare-feed.js         dist → feed kopyalama (feed:prepare)
│  ├─ publish-feed.js         feed → HTTP PUT yükleme (feed:publish)
│  ├─ smoke-install.js        Sessiz kurulum testi (dist:smoke)
│  ├─ smoke-cdp.js            CDP regresyon paketi (dist:smoke:cdp)
│  ├─ check-parity.js         IPC/preload kanal paritesi (test:parity)
│  ├─ test-chrome-api.js      chrome.* API köprüsü denetimi (test:chrome-api)
│  ├─ test-security.js        Kritik güvenlik denetimi (test:security)
│  ├─ test-safe-browsing.js   Güvenli gezinme/HTTPS önceliği denetimi (test:safe-browsing)
│  ├─ test-default-browser.js Varsayılan tarayıcı kaydı denetimi (test:default-browser)
│  ├─ test-drm.js             DRM/EME algılama ve sistem tarayıcısı denetimi (test:drm)
│  ├─ update-safe-browsing-list.js Yerleşik tehdit listesi üretimi (update:safe-browsing-list)
│  ├─ test-process-isolation.js Süreç izolasyonu ve çökme kurtarma denetimi (test:isolation)
│  ├─ test-session-import.js   Oturum içe aktarma denetimi (test:session)
│  ├─ test-setup.js            İlk kurulum/içe geçiş denetimi (test:setup)
│  ├─ test-network-zero.js     Gizlilik kanıtı (test:privacy)
│  ├─ test-extension-update.js  Eklenti bildirimi denetimi (test:extensions)
│  ├─ test-store-catalog.js    Yerleşik 20 eklenti katalogu denetimi (test:store-catalog)
│  ├─ test-pdf-viewer.js       PDF görüntüleyici/ek açıklama/form denetimi (test:pdf-viewer)
│  ├─ test-download-manager.js  Kuyruk/Range/SHA-256/Defender denetimi (test:downloads)
│  ├─ test-tcp.js             C++ TCP katmanı ve HTTP/TCP aktarımı (test:tcp)
│  ├─ test-ftp.js             Pasif/aktif FTP ve FTPS aktarımı (test:ftp)
│  ├─ ftp-fixture.js          Loopback FTP/FTPS test sunucusu
│  ├─ build-native.js         C++ TCP eklentisi derlemesi (build:native)
│  ├─ profile-performance.js  Performans/bellek profili (perf:profile)
│  ├─ uninstall-cleanup.nsh   HKCU+HKLM "Birlikte aç" temizliği
│  └─ update-server.js        Yerel akış sunucusu (feed:serve)
└─ src/
   ├─ main/                   Ana süreç
   │  ├─ index.js             Uygulama açılışı, nexora:// protokolü, oturumlar
   │  ├─ browser-window.js    Pencere + sekme yöneticisi, arama, menüler, düzen
   │  ├─ ipc.js               IPC uçları (chrome, iç sayfalar, indirmeler)
   │  ├─ shortcuts.js         Klavye kısayolları
   │  ├─ downloads.js         İndirme yöneticisi, kuyruk, tarama ve geçmiş
   │  ├─ download-utils.js    Range/SHA-256/Defender saf yardımcıları
   │  ├─ segmented-download.js HTTP Range parçalı indirme motoru
   │  ├─ ftp.js               FTP/FTPS istemcisi (pasif/aktif, TLS, RETR)
   │  ├─ ftp-download.js      FTP tek akış indirme motoru
   │  ├─ archives.js          ZIP/TAR/GZ/7z/RAR okuma ve çıkarma motoru
   │  ├─ adblock.js           Yerel reklam engelleyici (ağ + CSS)
   │  ├─ adblock-subscriptions.js  Filtre aboneliği doğrulama ve indirme
   │  ├─ reader.js            Okuyucu CSS'i ve yerel sesli okuma betikleri
   │  ├─ doh.js               DNS-over-HTTPS yapılandırması ve doğrulama
   │  ├─ https-first.js       Kalıcı HTTP istisnaları ve süre yönetimi
   │  ├─ memory-saver.js      Bellek tasarrufu modları ve planlaması
   │  ├─ pdf.js               PDF doğrulama, AcroForm/yan kayıt ve Range akışı
   │  ├─ safe-browsing.js     Tehdit listesi, HTTPS önceliği ve engel kararları
   │  ├─ ai.js                AI asistanı / utilityProcess yöneticisi
   │  ├─ extensions.js        CRX/mağaza eklentileri ve güncelleme
   │  ├─ extension-update.js  JSON/XML güncelleme bildirimi ayrıştırıcısı
   │  ├─ crx.js               CRX2/CRX3 ve güvenli ZIP okuma
   │  ├─ permissions.js       Eklenti izin onayı
   │  ├─ passwords.js         safeStorage parola kasası
   │  ├─ password-tools.js    Parola üretimi, güç ve sızıntı denetimi
   │  ├─ importer.js          Chrome/Edge geçmiş ve oturum içe aktarma
    │  ├─ import-skipped.js    Atlanan öğelerin neden/örnek raporu
   │  ├─ sqlite-lite.js       Salt-okunur SQLite okuyucu
   │  ├─ profiles.js          Profil yönetimi
   │  ├─ sessions.js          Oturum kaydetme/açma
   │  ├─ translate.js         Yerel sözlük + isteğe bağlı çeviri
   │  ├─ page-translate.js    Tam sayfa çeviri betikleri ve toplu çeviri
   │  ├─ bookmarks.js         Yer imi klasör ağacı yardımcıları
   │  ├─ i18n.js              Türkçe arayüz sözlüğü
   │  ├─ sync.js              Klasör ve WebDAV senkronizasyonu
   │  ├─ pwa.js               Manifest okuma ve appMode penceresi
   │  ├─ devtools.js          Konsol logları, GPU ve önbellek araçları
   │  ├─ processes.js         Süreç listesi ve güvenlik durumu
   │  ├─ file-assoc.js        Opt-in "Birlikte aç" kayıt durumu/uygulama
   │  ├─ telemetry.js         Kırmızılanmış günlük, çökme raporu ve kuyruk
   │  ├─ worker/              Yerel AI yardımcı süreci (asarUnpack)
   │  ├─ feed-url.js          Ortak feed adresi güvenlik kuralları
   │  ├─ updater.js           electron-updater sarmalayıcısı (feed doğrulaması)
   │  ├─ store.js             JSON tabanlı kalıcı depo
   │  └─ util.js              UA, URL, yürütülebilir dosya ve WebDAV yardımcıları
   ├─ preload/                Bağlam köprüleri (chrome, internal, suggest)
   ├─ renderer/               Tarayıcı arayüzü (sekme çubuğu, adres çubuğu, öneriler)
   └─ pages/                  nexora:// iç sayfaları
      ├─ newtab.*             Yeni sekme
      ├─ settings.*           Ayarlar
      ├─ history.*            Geçmiş
      ├─ bookmarks.*          Yer imleri
      ├─ downloads.*          İndirmeler
      ├─ archives.*           Arşiv görüntüleyici
      ├─ pdf.*                PDF görüntüleyici (ek açıklama/form)
      ├─ adblock.*            Reklam engelleyici
      ├─ processes.*          Çoklu işlem ve güvenlik
      ├─ ai.*                 AI Asistanı
      ├─ devtools.*           Geliştirici paneli
      ├─ sync.*               Bulut senkronizasyonu
      ├─ apps.*               PWA uygulamaları
      ├─ error.*              Hata sayfası
      ├─ about.*              Nexora hakkında
      └─ shared/              Ortak ikonlar, CSS ve yardımcılar
```

## Veri konumu

Ayarlar, yer imleri, geçmiş, oturum, indirme geçmişi ve son arşivler şurada tutulur:

```
%APPDATA%\Nexora\nexora.json
```

Dosyayı silmek tarayıcıyı ilk kurulum durumuna döndürür (varsayılan yer imleri
yeniden oluşturulur).

Reklam filtreleri, PWA kayıtları, AI ayarları ve senkronizasyon ayarları da bu
dosyadadır. `aiKey` ve `syncPass` yalnızca burada tutulur; seçilen yedek klasörüne
veya WebDAV sunucusuna yazılan `nexora-sync.json` içinde **bulunmaz**. Yerel filtre
listesi `src/adblock/filters.txt` dosyasındadır; uygulama harici liste indirmez.

## Paketleme

```powershell
npm run dist
```

`electron-builder` ile şunlar üretilir (`dist/` klasörü):

| Dosya | Açıklama |
| --- | --- |
| `Nexora Setup 1.3.0.exe` | NSIS kurulum dosyası (kullanıcı başına kurulum) |
| `Nexora 1.3.0.exe` | Taşınabilir sürüm |
| `latest.yml` | Otomatik güncelleme sürüm bildirimi |
| `Nexora Setup 1.3.0.exe.blockmap` | Artımlı güncelleme haritası |

Inno Setup çıktısı ayrı bir adımda üretilir (`npm run dist:inno`):

| Dosya | Açıklama |
| --- | --- |
| `NexoraSetup-1.3.0.exe` | Inno Setup kurulum dosyası (Türkçe sihirbaz, imzasız) |

Derlenmiş dosyaları yeniden üretmeden yalnızca klasör çıktısı almak için:

```powershell
npm run dist:dir   # dist\win-unpacked
```

### Sessiz kurulum

```powershell
.\dist\Nexora Setup 1.3.0.exe /S
.\dist\Nexora Setup 1.3.0.exe /S /D=C:\Nexora
```

`/S` arayüz göstermeden kurar; `/D` hedef klasörü belirler (son parametre olmalı).
Kurulum tek örnektir: aynı anda çalışan ikinci bir kurulum `/S` ile **çıkış kodu 0
verip hiçbir şey yapmaz**. Otomasyonda yalnızca çıkış koduna güvenmeyin, hedef
klasördeki `Nexora.exe` dosyasını da doğrulayın.

Bunu kontrol etmek için duman testi:

```powershell
npm run dist:smoke
```

Test, Setup dosyasını geçici bir klasöre `/S` ile kurar, sürümü doğrular,
sessiz kaldırıcıyı çalıştırır ve temizliği kontrol eder. Gerçek bir kurulum
varsa kaldırıcı kaydını ezmemek için çalışmayı reddeder.

### Inno Setup ile kurulum

Inno Setup 6/7 kuruluysa ikinci bir kurulum dosyası üretilebilir:

```powershell
npm run dist:inno        # gerekirse dist:dir + ISCC derlemesi
npm run test:inno        # sessiz kurulum/kaldırma duman testi
```

Çıktı: `dist\NexoraSetup-1.3.0.exe` (Türkçe sihirbaz, kullanıcı başına kurulum).
ISCC.exe özel bir dizindeyse `$env:INNO_SETUP_ISCC = "C:\...\ISCC.exe"`
değişkeniyle yol verilebilir.

Sessiz kurulum ve kaldırma:

```powershell
.\dist\NexoraSetup-1.3.0.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /DIR=C:\Nexora
& "C:\Nexora\unins000.exe" /VERYSILENT /SUPPRESSMSGBOXES /NORESTART
```

Kurulum varsayılan dosya ilişkilendirmelerini değiştirmez; kaldırma yalnızca
`OpenWithProgids` altındaki Nexora kayıtlarını temizler ve `%APPDATA%\Nexora`
içindeki kullanıcı verisine dokunmaz. NSIS artifact'leri ve
`electron-updater` feed'i değişmediği için otomatik güncelleme hattı aynen
çalışır; Inno Setup çıktısı bağımsız bir kurulum seçeneğidir. Inno çıktısı
`CSC_LINK` ile imzalanmaz; imzalı dağıtımda NSIS artifact'ini kullanın veya
`nexora-inno.iss` dosyasına kendi sertifikanızla bir `SignTool` yönergesi ekleyin.

### Kod imzalama

Sertifika yoksa `npm run dist` paketi **imzasız** üretilir (Windows SmartScreen
uyarısı gösterebilir). İmzalı dağıtımın giriş noktası `npm run dist:signed`'tır:

- `certs/dev-cert.json` (üretilmişse) veya `CSC_LINK` / `CSC_KEY_PASSWORD`
  ortam değişkenleriyle `electron-builder` her yürütülebilir dosyayı, kurulum
  paketini ve kaldırıcıyı otomatik olarak imzalar; zaman damgası eklenir
- Derleme ortak `scripts/build.js` üzerinden yürür; böylece imzalı ve imzasız
  çıktı arasında native TCP eklentisi, `app-update.yml` üretimi ve feed
  doğrulaması açısından fark kalmaz
- Derleme sonrası çıktı `scripts/verify-signature.js` ile doğrulanır: imza
  yoksa (`NotSigned`) veya bütünlük bozuksa (`HashMismatch`) süreç hata
  koduyla çıkar. `npm run sign:verify` ile elle denetlenebilir
- `node scripts/signed-build.js --no-sign` sertifika aramadan imzasız çıktı üretir

Üretim için ticari bir kod imzalama sertifikası alın ve ortam değişkenleriyle
derlemeye verin:

```powershell
$env:CSC_LINK = "C:\sertifika\nexora.pfx"      # veya base64 / URL
$env:CSC_KEY_PASSWORD = "pfx-parolası"
npm run dist:signed
```

Yerel akışı denemek için kendinden imzalı bir test sertifikası üretilebilir:

```powershell
npm run cert:dev        # certs\nexora-dev.pfx + certs\dev-cert.json
npm run dist:signed     # sertifikayı otomatik kullanır
```

`dist:signed`, `certs/dev-cert.json` yoksa `CSC_LINK` ortam değişkenine düşer.
İmza doğrulaması:

```powershell
npm run sign:verify
# veya: Get-AuthenticodeSignature "dist\Nexora Setup 1.3.0.exe" |
#         Format-List Status, SignerCertificate
```

Kendinden imzalı sertifikada imza teknik olarak geçerlidir ancak kök sertifika
güvenilir olmadığı için `Status` **`UnknownError`** görünür ve SmartScreen yine
uyarır. Ticari sertifikada `Status` **`Valid`** olur.

**Güncelleme imza kapısı:** `app-update.yml`'e yazılan `publisherName`,
`electron-updater`'ın indirilen güncellemenin imza zincirini kullanıcının
makinesinde `Valid` olmasını zorunlu kılar. Zincir henüz güvenilir değilken
(test sertifikası Root deposuna eklenmediyse) `dist:signed` bunu test
derlemesinden kaldırır ki güncellemeler haksız yere reddedilmesin; zincir
`Valid` olduğunda alan korunur ve üretim kapısı (zincir + yayıncı eşleşmesi)
aynen çalışır. Yayın akışında zincir ayrıca `verify-signature.js
--require-valid` ile zorunlu tutulur — güvensiz zincirli çıktı oradan geçemez.
Test sertifikasını Root'a ekleyip tam kapıyı yerelde sınamak isterseniz
(`certs/nexora-dev.cer` üretilmiş olur):

```powershell
certutil -user -addstore -f Root certs\nexora-dev.cer   # onay penceresi açılır
```

### Güncelleme sunucusu

`package.json` içindeki `https://updates.nexora.example/win` yalnızca yer
tutucudur. Gerçek bir HTTPS adresi derleme sırasında verilir:

```powershell
$env:NEXORA_UPDATE_URL = "https://guncelleme.sirket.com/win"
npm run dist            # veya dist:dir / dist:publish / dist:signed
```

`dist`, `dist:dir`, `dist:publish` ve `dist:signed` aynı doğrulamayı kullanır:
`https://` zorunludur; `example`/`ornek`, `*.example`/`*.ornek`,
`example.com`/`ornek.com` yer tutucuları ve URL içinde kullanıcı bilgisi
reddedilir. Değişken yoksa yer tutucu kullanılır ve uyarı gösterilir.

Çalışma zamanında `updater.js` hem `NEXORA_UPDATE_URL` değişkenini hem de
`app-update.yml` içindeki paketlenmiş adresi doğrular. Yer tutucuyla derlenmiş
bir kurulum arka planda güncelleme denetimi yapmaz, durum "güvensiz adres"
olarak bildirilir. Ağ isteği yalnızca geçerli bir feed ile yapılır.

> **Not:** `certs/` klasörü `.gitignore` içindedir; özel anahtar depoya girmez.
>
> **Not:** `winCodeSign` önbelleği ilk derlemede 7-Zip ile sembolik bağ
> oluşturmaya çalışır. Windows'ta "Gereken ayrıcalık istemci tarafından
> sağlanmıyor" hatası alırsanız Geliştirici Modu'nu açın veya arşivi
> `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\winCodeSign-2.6.0`
> klasörüne `darwin` klasörü hariç çıkarın.

## Otomatik güncelleme

Nexora, `electron-updater` ve **generic** sağlayıcı ile güncelleme denetler.
Akış:

1. Kurulu sürüm, geçerli bir güncelleme adresi varsa açılıştan 12 sn sonra sessizce denetler.
2. **⋮ → Güncellemeleri denetle** ile elle denetim yapılabilir.
3. Yeni sürüm varsa araç çubuğunun altında bildirim çıkar: **İndir** → ilerleme →
   **Yeniden başlat**.
4. "Yeniden başlat" `quitAndInstall` ile güncellemeyi uygular; uygulama kapanırken
   indirilmiş güncelleme sessizce kurulur.

![Otomatik güncelleme](docs/auto-update.png)

Geliştirme modunda (`npm start`) güncelleme denenmez; "Geliştirme modu" mesajı
gösterilir.

### Yerel güncelleme testi

Depo içindeki iki betik, gerçek bir sunucu olmadan uçtan uca test sağlar:

```powershell
npm run feed:prepare     # dist\ → feed\ (latest.yml + Setup + blockmap)
npm run feed:serve       # http://127.0.0.1:8787
```

Ardından eski sürümü akışa yönlendirin:

```powershell
$env:NEXORA_UPDATE_URL = "http://127.0.0.1:8787"
.\dist\win-unpacked\Nexora.exe
```

`NEXORA_UPDATE_URL` çalışma zamanında okunur ve `app-update.yml` içindeki adresi
geçersiz kılar. Yeni sürüm yayınlandığında bildirim çıkar; **İndir** ile paket
indirilir, **Yeniden başlat** ile kurulur.

Tüm hattı tek komutla doğrulamak için:

```powershell
npm run test:update             # mevcut dist/ çıktısı
npm run test:update:build       # önce npm run dist, sonra uçtan uca koşu
npm run test:update -- --no-download   # yalnızca denetim ve bildirim
```

Betik yerel bir PUT sunucusu açar, placeholder adresin yüklemediğini kanıtlar,
`latest.yml`/kurulum/blockmap dosyalarını yayınlar ve paketli uygulamada
`none` → `available` → `downloaded` durumlarını CDP ile okur. Kurulum dosyası
çalıştırılmaz; rapor `artifacts/update/update-pipeline.json` altındadır.

### Güncelleme sunucusu

`package.json` içindeki adres bir **yer tutucudur**; gerçek sunucunuzla değiştirin:

```json
"publish": [
  { "provider": "generic", "url": "https://guncelleme.sirket.com/nexora/win" }
]
```

Sunucuda şu dosyalar bulunmalıdır:

```
latest.yml
Nexora Setup <sürüm>.exe
Nexora Setup <sürüm>.exe.blockmap
```

### Yayınlama (generic + yükleme)

`electron-builder`'ın generic sağlayıcısı kendi başına dosya yüklemez; Nexora bu
boşluğu `scripts/publish-feed.js` ile kapatır. Betik, `feed/` içeriğini hedef
adrese **HTTP PUT** ile gönderir (WebDAV, nginx `dav`, kendi alıcınız) ve ardından
`latest.yml` ile kurulum dosyasını geri indirip doğrular.

```powershell
$env:NEXORA_PUBLISH_URL   = "https://guncelleme.sirket.com/nexora/win"
$env:NEXORA_PUBLISH_TOKEN = "yayın-anahtarı"     # isteğe bağlı
npm run dist:publish
```

`dist:publish` üç adımı sırayla çalıştırır:

1. `electron-builder --publish never` ile derler,
2. `feed:prepare` ile `dist/` → `feed/` paketler,
3. `publish-feed` ile yükleyip doğrular.

Yalnızca yüklemek için: `npm run feed:publish`. Adresi tek seferlik vermek için:

```powershell
npm run feed:publish -- --url=https://... --token=...
```

İmzalı yayın için `CSC_LINK` / `CSC_KEY_PASSWORD` değişkenlerini ayarlayın
(`npm run dist:publish` bunları otomatik kullanır); alternatif olarak önce
`npm run dist:signed`, sonra `npm run feed:publish` çalıştırın.

Yetkilendirme `Authorization: Bearer <token>` başlığıyla yapılır. Yükleme
sırasında gövde akış olarak gönderilir; 3 kez yeniden denenir; sunucudaki
`latest.yml` ve `.exe` SHA-256 ile karşılaştırılır. Yer tutucu adres
(`*.example`) verilirse betik yükleme yapmadan durur.

#### Sunucu tarafı seçenekleri

- **WebDAV / nginx dav:** hedef dizin yazılabilir olmalı; örnek nginx:
  ```nginx
  location /nexora/win/ {
    root /srv/updates;
    dav_methods PUT;
    client_max_body_size 512m;
    add_header Cache-Control "no-store";
  }
  ```
- **Kendi alıcınız:** `scripts/update-server.js` yükleme modunu da destekler:

  ```powershell
  npm run feed:serve -- --port=8787 --upload --token=yayın-anahtarı
  npm run feed:publish -- --url=http://127.0.0.1:8787 --token=yayın-anahtarı
  ```

  `PUT /<dosya>` isteklerini `feed/` klasörüne yazar, `GET` ile aynı klasörü
  yayınlar. Yetki anahtarı verilmezse yükleme açık kalır (yalnızca yerel test).

> CDN kullanıyorsanız `latest.yml` önbelleğe alınmamalı (`Cache-Control: no-store`)
> ve yeni sürüm yüklendikten sonra önbellek temizlenmelidir.

`NEXORA_UPDATE_URL` çalışma zamanında okunur; derleme sırasında sunucu adresini
geçici olarak değiştirmek için de kullanılabilir (`dist`, `dist:dir`,
`dist:publish`, `dist:signed`):

```powershell
$env:NEXORA_UPDATE_URL = "https://guncelleme.sirket.com/nexora/win"
npm run dist
```

> İmzasız güncellemeler teknik olarak kurulabilir, ancak SmartScreen uyarısı ve
> kurumsal politikalar nedeniyle üretimde kod imzalama önerilir.

### Yayın akışı (release.yml)

Üretim sürümü `.github/workflows/release.yml` akışıyla çıkar; koda hiçbir
yerde sertifika veya feed adresi gömülmez — yalnızca repository secret'ları
tanımlanır (gerçek sertifika/ adres geldiğinde yapılacak tek şey budur):

| Secret | Zorunlu | İçerik |
| --- | --- | --- |
| `CSC_LINK` | evet | gerçek kod imzalama sertifikası (base64 `.pfx` içeriği) |
| `CSC_KEY_PASSWORD` | evet | sertifika parolası |
| `NEXORA_UPDATE_URL` | evet | gerçek HTTPS feed adresi (ör. `https://sunucu/win`) |
| `NEXORA_PUBLISH_TOKEN` | hayır | feed PUT yetkilendirme anahtarı |

Akış:

1. `check-release.js` — secret'lar dolu, feed gerçek HTTPS, `vX.Y.Z` etiketi package.json sürümüyle eşleşiyor
2. `dist:signed` — imzalı derleme (native TCP eklentisi, `app-update.yml` ve feed doğrulaması dahil)
3. `verify-signature.js --require-valid` — imza zinciri `Valid` olmak zorunda; güvensiz zincirli çıktı yayına gidemez
4. Statik denetimler (parite, güvenlik, güvenli gezinme)
5. `test:update` — feed → paketli uygulamada sürüm bildirimi, indirme ve placeholder reddi
6. Feed yayını — `NEXORA_PUBLISH_TOKEN` tanımlıysa otomatik (`feed:prepare` + `feed:publish`); tanımlı değilse iş özetine elle komut yazılır
7. `dist/*.exe`, `latest.yml`, `.blockmap` ve güncelleme raporu artifact olarak yüklenir

Sürüm çıkarmak için `package.json` sürümünü güncelleyip `vX.Y.Z` etiketini
itirin (ör. `v1.4.0`); etiket sürümle eşleşmezse akış başında durur. Aynı hat
yerelde `npm run dist:signed` → `npm run sign:verify` → `npm run test:update`
ile koşulur.

## Bilinen sınırlar

Bunlar yarım kalmış özellikler değil, bilinçli tasarım sınırlarıdır:

- **AI Asistanı:** Varsayılan **Yerel** mod heuristik özetleme/başlık çıkarma
  yapar; büyük dil modeli kalitesi beklenmez. Uzak servis yalnızca kullanıcı
  anahtarıyla isteğe bağlıdır.
- **Çeviri:** Varsayılan davranış yerel sözlüktür. Kullanıcı geçerli bir HTTPS
  çeviri uç noktası vermedikçe ağ isteği yapılmaz; sözlük günlük ifadelerle
  sınırlıdır. Tam sayfa çeviri aynı kurala uyar; uzak uç nokta yapılandırılmadıkça
  sayfa metni cihazdan çıkmaz. Uzak servis kullanıldığında sayfa metni toplu
  çeviri isteğiyle gönderilir; teknik/uzun sayfalarda yerel sözlük kapsamı düşüktür.
- **Eklentiler:** CRX2/CRX3 yükleme, izin onayı ve `session.loadExtension`
  desteklenir; Chromium eklenti API'lerinin tamamı (gelişmiş `chrome.*` izinleri,
  MV3 service worker yaşam döngüsü vb.) birebir karşılanmaz. Güncelleme
  bildirimleri JSON ve `gupdate` XML biçimlerinde okunur; bildirimdeki CRX
  adresine ikinci istekle inilir. Ayrıntılı destek sınırı: [`docs/eklenti-kapsami.md`](docs/eklenti-kapsami.md).
- **Oturum içe aktarma:** SNSS komut akışı best-effort okunur; Chrome/Edge
  sürümüne göre değişen ikili alanlar nedeniyle pencere sınırları ve grup
  detayları her zaman birebir geri kurulmaz. Komut akışı çözülemezse URL
  taraması yedek olarak kullanılır. JSON/HTML/metin dışa aktarımlarında
  pencere, sekme sırası, grup ve sabitli bilgisi korunur; sınırlar 10 pencere
  ve 200 sekmedir. Geri kurulamayan her öğe `nexora://import` sayfasındaki **Ne geri kurulamadı?** raporunda nedeniyle birlikte listelenir.
- **Güncelleme:** Depodaki feed bir yer tutucudur. Gerçek HTTPS sunucusu ve
  ticari kod imzalama sertifikası dağıtım tarafında sağlanmalıdır. Yer tutucu
  saptanırsa arka planda güncelleme denetimi yapılmaz.
- **İmza:** Inno Setup çıktısı imzasız üretilir; imzalı dağıtım için NSIS
  artifact'i kullanılır.
- **Bağımlılık denetimi:** Electron 45 ve electron-builder 26'ya yükseltme
  sonrası `npm audit` **0 açık** veriyor. `minimatch` için tek bir hedefli
  override korunuyor; CI `npm run test:audit` ile critical açıkları denetliyor.

## Teknik notlar

- Sayfa içi arama, Electron'un `webContents.findInPage` olayları bu uygulamada
  güvenilir çalışmadığı için enjekte edilen JavaScript ve **CSS Custom Highlight
  API** (`::highlight(nexora-find)`) ile uygulanır. Türkçe büyük/küçük harf
  katlaması (`toLocaleLowerCase('tr')`) desteklenir; eşleşme sayısı 2000 ile
  sınırlıdır.
- İç sayfalar katı CSP (`script-src 'self'`) ile çalışır; tüm etkileşimler
  preload köprüsü üzerinden yapılır.
- Gizli pencereler `nexora-incognito-<zaman>` bölümünü kullanır; bu bölüm
  pencereler kapanınca atılır ve indirme kayıtları kalıcı geçmişe yazılmaz.

## Geliştirici notları (IPC/API)

### `api.http`
- İç sayfalar (`nexora://`) için güvenli HTTP/HTTPS istemcisi:
  ```js
  const res = await api.http.request({ url, method, headers, body })
  ```
- Yalnızca `http:`/`https:`; kullanıcı bilgisi yasak; 15 sn zaman aşımı; 1 MB yanıt sınırı.
- Özel/yerel ağ adresleri varsayılan olarak engellenir (`allowLocalNetworkRequests` ayarı ile istisna).

### `api.nativeMessaging`
- Ayarlar → Native messaging bölümünden etkinleştirilir (varsayılan kapalı).
- Host manifest JSON seçimi, doğrulama ve HKCU kayıt defteri kaydı yapılır.
- Host çalıştırılabilir dosyası imza doğrulamasından geçer; geçici/indirilenler/kullanıcı verisi
  klasörlerinden host çalıştırılamaz.
- Eklentiler `chrome.runtime.connectNative` / `sendNativeMessage` ile bu hostlara erişir.
