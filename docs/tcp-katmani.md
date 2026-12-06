# C++ TCP/IP katmanı

Nexora, indirme yöneticisinin düz HTTP aktarımlarında kullanabileceği gerçek bir
Winsock TCP katmanı içerir. Katman şu parçalardan oluşur:

| Katman | Dosya | Görev |
| --- | --- | --- |
| C++ eklenti | `native/tcp/tcp_addon.cc` | Winsock soketleri, bağlantı iş parçacıkları, thread-safe olay köprüsü |
| JS köprüsü | `src/main/tcp.js` | `connect`, `createServer`, olaylar, `net` yedeği, durum bilgisi |
| HTTP istemcisi | `src/main/tcp-http.js` | HTTP/1.1 istek satırı, başlık/gövde ayrıştırma, chunked, yönlendirme |
| FTP istemcisi | `src/main/ftp.js` | USER/PASS, pasif/aktif mod, FTPS, SIZE/REST, RETR |
| FTP akış motoru | `src/main/ftp-download.js` | Aralık/boyut yokken tek akış indirmesi, SHA-256, hız/duraklatma |

## Mimari

```
renderer (nexora://)
      │  yok — TCP API renderer'a açılmaz
      ▼
ana süreç (src/main)
  ├─ downloads.js ──► tcp-http.js ──► tcp.js ──► nexora_tcp.node (C++ / Winsock)
  │        │                           └──────► node:net (yedek)
  │        └────────► ftp.js ─────────► tcp.js (düz FTP)
  │                     └────────────► node:net / node:tls (FTPS)
  │        └────────► ftp-download.js (tek akış)
  └─ IPC: internal:downloads:tcp-status
```

C++ eklenti **Node-API (N-API 8)** kullanır. N-API ABI'si kararlı olduğu için
modül Node.js başlıklarıyla derlenir ve Electron içinde yeniden derleme
gerektirmez.

## JavaScript API'si (yalnızca ana süreç)

```js
const tcp = require('./src/main/tcp')

const server = tcp.createServer()
server.on('connection', (socket) => {
  socket.on('data', (chunk) => socket.send(Buffer.concat([Buffer.from('echo:'), chunk])))
  socket.on('close', () => {})
})
const address = await server.listen(0, '127.0.0.1')

const client = tcp.connect(address.address, address.port, { timeout: 5000 })
client.on('connect', () => client.send('merhaba'))
client.on('data', (chunk) => console.log(chunk.toString()))
client.on('error', (error) => console.error(error.message))
```

### `tcp.connect(host, port, { timeout })`

`TcpConnection` döndürür. Olaylar: `connect`, `data` (Buffer), `close`, `error`.
Yöntemler: `send(data)`, `close()`, `pause()`, `resume()`, `setNoDelay(bool)`,
`address()`. `pause()` gerçek soket okumasını durdurur (backpressure).

### `tcp.createServer()`

`TcpServer` döndürür. `listen(port, host)` bir Promise ile gerçek adresi
döndürür (port `0` seçilirse işletim sistemi atar). Olay: `connection`.
Yöntemler: `close()`, `address()`.

### `tcp.status()`

```js
{ backend: 'cpp' | 'js', native: true|false, fallback: false|true, nativeError, module }
```

C++ eklentisi derlenmemişse `src/main/tcp.js` aynı sözleşmeyi Node.js `net`
modülüyle sağlar. `NEXORA_TCP_BACKEND=js` ortam değişkeni native arka ucu
zorla devre dışı bırakır (testlerde kullanılır).

## İndirme yöneticisi entegrasyonu

- Ayar: **Ayarlar → İndirmeler → C++ TCP aktarımı (deneysel)** (`downloadTcpEngine`, varsayılan `false`).
- Yalnızca `http://` adresleri ve yalnızca parçalı (HTTP Range) indirme yolu kullanılır.
- HTTPS, proxy, çerez, oturum ve TLS Chromium ağ katmanında kalır.
- Sunucu aralık desteklemiyorsa veya TCP sondalaması başarısız olursa indirme
  otomatik olarak Chromium akışına döner.
- Ayrıntı diyaloğunda **Aktarım** satırı `TCP (düz HTTP)` veya
  `Chromium ağ katmanı` gösterir.
- Ayarlar sayfasındaki **TCP motor durumu** satırı etkin arka ucu gösterir.

### FTP ve FTPS

FTP, Chromium'da desteklenmediği için `ftp://`, `ftps://` ve `ftpes://`
gezinmeleri yakalanır ve doğrudan indirme yöneticisine devredilir. Düz FTP,
`downloadTcpEngine` ayarından bağımsız olarak bu katmanın soketleri üzerinden
çalışır; FTPS'te TLS, Node.js TLS yığınıyla sağlanır.

- **Pasif/aktif mod**: önce EPSV, sonra PASV denenir; ikisi de yoksa EPRT/PORT
  ile aktif moda geçilir.
- **Aralık desteği**: `SIZE` ve `REST` varsa HTTP Range gibi parçalı indirme
  yapılır. Yoksa dosya tek `RETR` akışıyla geçici dosyaya yazılır, SHA-256
  hesaplanır ve hedefe taşınır.
- **TLS doğrulaması**: `ftpVerifyTls` (varsayılan açık) sistem güven deposunu
  kullanır. Kapatmak bağlantıyı gizlice dinlemeye açık hale getirir.
- **Bounce koruması**: veri bağlantısı her zaman kontrol bağlantısının
  sunucusuna açılır; PASV yanıtındaki IP yok sayılır.

TCP motoru Chromium'un güvenlik ağını (proxy, çerez, HSTS, güvenli gezinme)
atladığı için varsayılan olarak kapalıdır. Yalnızca güvenilen düz HTTP
kaynaklarında açılması önerilir.

## Protokol desteği

| Protokol | Durum |
| --- | --- |
| HTTP/1.1 | Desteklenir (Content-Length, chunked, 3xx yönlendirme) |
| HTTP Range | Desteklenir (`206 Partial Content`, `Content-Range`) |
| HTTPS / TLS | Desteklenmez; Chromium kullanılır |
| HTTP/2, HTTP/3, QUIC | Bu katmanda yok; Chromium yönetir |
| Proxy / PAC | Desteklenmez; Chromium yönetir |
| Kimlik doğrulama / çerez | Desteklenmez; Chromium yönetir |
| FTP (`ftp://`) | Desteklenir: pasif (EPSV→PASV) ve aktif (EPRT/PORT), `SIZE`/`REST` yokluğunda tek akış |
| FTPS (`ftpes://`, `ftps://`) | Desteklenir: açık `AUTH TLS` ve örtük TLS (varsayılan port 990) |
| Torrent | Desteklenmez |

## Derleme

```powershell
npm run build:native          # node-gyp rebuild (x64)
npm run build:native -- --strict  # hata varsa sıfırdan farklı çıkış kodu
```

Gereksinimler: Windows, Visual Studio C++ Build Tools ve Python 3.
`dist` ve `dist:dir` komutları önce `build:native` çalıştırır. Derleme
başarısız olursa paketleme durmaz; uygulama JS yedeğiyle çalışır.
`NEXORA_SKIP_NATIVE=1` derlemeyi atlar.

Çıktı: `native/tcp/build/Release/nexora_tcp.node`. electron-builder bu dosyayı
`app.asar.unpacked` içine alır (`asarUnpack`).

## Test

```powershell
npm run test:tcp
npm run test:ftp
```

Testler loopback üzerinde gerçek TCP yankısı, HTTP Range, chunked gövde,
yönlendirme, `probeRange` ve dört parçalı `SegmentedDownload` akışını sınar.
Ayrıca aynı paket `NEXORA_TCP_BACKEND=js` ile alt süreçte yeniden koşulur;
iki arka uç da doğrulanır. `test:ftp` ise loopback FTP/FTPS sunucusuna karşı
pasif/aktif mod, `SIZE`/`REST` yokluğunda akış indirmesi, açık/örtük TLS ve
aktif TLS veri kanalı, kimlik doğrulama ve iptal yollarını sınar. Harici ağ
gerekmez.

## Sınırlamalar

- **Windows'a özgü**: C++ tarafı Winsock kullanır; diğer platformlarda JS yedeği devreye girer.
- **HTTP TLS yok**: şifreli HTTP indirmeler her zaman Chromium üzerinden yapılır.
- **FTP TLS**: FTPS, Node.js TLS yığınıyla bu katmanın dışında sonlandırılır; düz FTP C++ soketlerini kullanır.
- **HTTP/2 yok**: düz TCP motoru HTTP/1.1 konuşur.
- **Tek soket / parça**: her Range isteği ayrı bir TCP bağlantısı açar.
- **Yeniden deneme**: bağlantı koparsa mevcut parça dosyası korunur ve motor kaldığı yerden devam eder.
