'use strict'

const i18n = window.NexoraI18n || {
  t: (_key, fallback) => fallback || '',
  apply: () => {}
}

function tr(key, fallback) {
  return i18n.t(key, fallback)
}

function applyI18n() {
  if (i18n.apply) i18n.apply(document)
}

function setHeadings() {
  const title = tr('settings', 'Ayarlar')
  if ($('#top h1')) $('#top h1').textContent = title
  if ($('.page-head h2')) $('.page-head h2').textContent = title
}

$('#top').innerHTML = topbar(tr('settings', 'Ayarlar'))
setHeadings()

const ENGINES = [
  ['google', 'Google'],
  ['bing', 'Bing'],
  ['duckduckgo', 'DuckDuckGo'],
  ['yandex', 'Yandex'],
  ['brave', 'Brave Search'],
  ['ecosia', 'Ecosia']
]

let settings = {}
let info = null
let fileAssocStatus = null
let defaultBrowserState = null
let drmState = null
let telemetryStatus = null
let safeBrowsingStatus = null
let tcpStatus = null

function tcpStatusLabel() {
  if (!settings.downloadTcpEngine) return 'Kapalı — düz HTTP indirmeleri Chromium üzerinden yapılır'
  if (!tcpStatus) return 'Durum alınamadı'
  const backend = tcpStatus.native ? 'C++ Winsock' : 'JS yedeği (Node net)'
  return `${backend} hazır · yalnızca http://`
}

function settingRow(label, desc, control) {
  return `<div class="setting">
    <div class="setting-main">
      <div class="label">${esc(label)}</div>
      ${desc ? `<div class="desc">${esc(desc)}</div>` : ''}
    </div>
    <div class="setting-control">${control}</div>
  </div>`
}

function switchControl(key) {
  return `<button class="switch ${settings[key] ? 'on' : ''}" data-toggle="${key}" aria-label="${esc(key)}"></button>`
}

function segmentedControl(key, options) {
  const current = String(settings[key] ?? '')
  return `<div class="segmented">${options
    .map(([value, label]) => `<button data-seg="${key}" data-value="${esc(value)}" class="${current === String(value) ? 'on' : ''}">${esc(label)}</button>`)
    .join('')}</div>`
}

function selectControl(key, options) {
  const current = String(settings[key] ?? '')
  return `<select class="select" data-select="${key}">${options
    .map(([value, label]) => `<option value="${esc(value)}" ${current === String(value) ? 'selected' : ''}>${esc(label)}</option>`)
    .join('')}</select>`
}

function card(title, desc, content) {
  return `<div class="card">
    <div class="card-head"><div><h3>${esc(title)}</h3>${desc ? `<p>${esc(desc)}</p>` : ''}</div></div>
    ${content}
  </div>`
}

function linkRow(label, desc, href) {
  return `<div class="setting">
    <div class="setting-main">
      <div class="label">${esc(label)}</div>
      <div class="desc">${esc(desc)}</div>
    </div>
    <div class="setting-control"><button class="btn" type="button" data-open="${esc(href)}">Aç</button></div>
  </div>`
}

let translationTimer = null

function showTranslationStatus(message, kind = '') {
  const notice = $('#translationNotice')
  if (!notice) return
  notice.textContent = message
  notice.className = kind ? `notice ${kind}` : 'notice'
  notice.hidden = !message
  clearTimeout(translationTimer)
  if (message) translationTimer = setTimeout(() => { notice.hidden = true }, 6000)
}

let telemetryTimer = null

function showTelemetryStatus(message, kind = '') {
  const notice = $('#telemetryNotice')
  if (!notice) return
  notice.textContent = message
  notice.className = kind ? `notice ${kind}` : 'notice'
  notice.hidden = !message
  clearTimeout(telemetryTimer)
  if (message) telemetryTimer = setTimeout(() => { notice.hidden = true }, 6000)
}

function fileAssocText() {
  const s = fileAssocStatus
  if (!s) return 'Kayıt durumu okunamadı.'
  if (!s.supported) return 'Bu platformda Windows kayıt defteri kullanılmıyor.'
  const base = s.enabled
    ? `${s.extensions.length} uzantı Birlikte aç listesinde.`
    : s.registered
      ? `Kayıt kısmi: ${s.missing.length} uzantı eksik.`
      : 'Nexora Birlikte aç listesinde değil.'
  return base + (s.exeDefaultSafe ? ' .exe varsayılan uygulaması değişmedi.' : ' UYARI: .exe varsayılanı Nexora oldu.')
}

function defaultBrowserText() {
  const s = defaultBrowserState
  if (!s) return 'Kayıt durumu okunamadı.'
  if (!s.supported) return 'Bu platformda Windows kayıt defteri kullanılmıyor.'
  if (s.isDefault) return 'Nexora, http ve https için varsayılan tarayıcı.'
  if (s.registered && s.progIdRegistered) {
    return `Kayıtlar tamam; Windows varsayılanı siz seçmediniz (su an: ${s.httpChosen || 'bilinmiyor'}).`
  }
  return 'Nexora, Windows varsayılan tarayıcı listesinde değil.'
}

function drmStatusText() {
  if (!drmState) return 'DRM durumu okunamadı.'
  const wv = drmState.widevine
  if (wv && wv.available) return `Widevine CDM bulundu: ${wv.path}`
  return 'Widevine CDM yok — DRM gerektiren içerikler (Netflix, Spotify vb.) Nexora’da oynatılamaz; sayfada sistem tarayıcısında açma önerisi gösterilir.'
}

async function renderNativeMessagingHosts(hosts) {
  const el = $('#nmHosts')
  if (!el) return
  let list = hosts
  if (!list) {
    try { list = await api.nativeMessaging.list() } catch { list = [] }
  }
  if (!list || !list.length) {
    el.innerHTML = '<div class="desc">Kayıtlı native messaging host yok.</div>'
    return
  }
  el.innerHTML = list.map((host) => `<div class="setting"><div class="setting-main"><div class="label">${esc(host.name)}</div><div class="desc">${esc(host.description || host.path || '')}</div></div><div class="setting-control"><button class="btn" data-nm-remove="${esc(host.name)}">Kaldır</button></div></div>`).join('')
  el.querySelectorAll('[data-nm-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api.nativeMessaging.remove(btn.dataset.nmRemove)
      await renderNativeMessagingHosts()
    })
  })
}

function telemetryText() {
  const s = telemetryStatus
  if (!s || !s.enabled) return 'Kapalı: ağa veri gönderilmez; yerel günlükler sadece cihazda tutulur.'
  return s.endpointValid
    ? 'Açık: onaylı uç noktaya yalnızca kırmızılanmış tanılama verisi gönderilir.'
    : 'Açık: geçerli HTTPS uç noktası yok; raporlar yerel kuyrukta bekler.'
}

function safeBrowsingText() {
  const s = safeBrowsingStatus
  if (!s) return 'Durum okunamadı.'
  const parts = [`${Number(s.domains) || 0} alan adı`]
  if (Number(s.remote) > 0) parts.push(`${Number(s.remote)} uzak liste`)
  if (s.updatedAt) {
    try {
      parts.push('son güncelleme ' + new Date(s.updatedAt).toLocaleString('tr-TR'))
    } catch {
      /* yoksay */
    }
  }
  if (s.error) parts.push('hata: ' + s.error)
  return (s.enabled ? 'Açık' : 'Kapalı') + ' · ' + parts.join(' · ')
}

let safeBrowsingTimer = null

function showSafeBrowsingStatus(message, kind = '') {
  const notice = $('#safeBrowsingNotice')
  if (!notice) return
  notice.textContent = message
  notice.className = kind ? `notice ${kind}` : 'notice'
  notice.hidden = !message
  clearTimeout(safeBrowsingTimer)
  if (message) safeBrowsingTimer = setTimeout(() => { notice.hidden = true }, 8000)
}

async function renderHttpsExceptions(list) {
  const el = $('#httpsExceptionsList')
  if (!el) return
  let entries = list
  if (!entries) {
    try {
      const result = await api.httpsFirst.list()
      entries = result && Array.isArray(result.exceptions) ? result.exceptions : result
    } catch {
      entries = []
    }
  }
  entries = Array.isArray(entries) ? entries : []
  if (!entries.length) {
    el.innerHTML = '<div class="desc">Etkin HTTP istisnası yok.</div>'
    return
  }
  el.innerHTML = entries.map((entry) => {
    let expiry = 'kalıcı'
    if (!entry.permanent && entry.expiresAt) {
      try {
        expiry = 'bitiş: ' + new Date(entry.expiresAt).toLocaleString('tr-TR')
      } catch {
        expiry = 'bitiş: ' + entry.expiresAt
      }
    }
    return `<div class="setting" style="padding-left:0;padding-right:0"><div class="setting-main"><div class="label">${esc(entry.host)}</div><div class="desc">${esc(expiry)}</div></div><div class="setting-control"><button class="btn" type="button" data-https-exc-remove="${esc(entry.host)}">Kaldır</button></div></div>`
  }).join('')
}

let memorySaverState = null

function memorySaverText(s) {
  if (!s) return 'Durum okunamadı.'
  const parts = [
    `Mod: ${s.label || s.mode}${s.enabled ? '' : ' (uyku kapalı)'}`,
    `Süre: ${s.minutes} dk`,
    `Uyuyan sekme: ${s.sleeping}/${s.tabs}`,
    `Tahmini serbest bellek: ${s.freedMb} MB`,
    `Toplam uyutulan: ${s.slept}`,
    `Geri yüklenen: ${s.woken}`
  ]
  if (s.system) parts.push(`Sistem belleği: %${s.system.usedPercent}${s.system.pressure ? ' (baskı)' : ''}`)
  return parts.join(' · ')
}

function renderMemorySaverExceptions(list) {
  const el = $('#memorySaverExceptionsList')
  if (!el) return
  const entries = Array.isArray(list) ? list : []
  if (!entries.length) {
    el.innerHTML = '<div class="desc">İstisna yok. Eklediğiniz siteler asla uyutulmaz.</div>'
    return
  }
  el.innerHTML = entries.map((host) =>
    `<div class="setting" style="padding-left:0;padding-right:0"><div class="setting-main"><div class="label">${esc(host)}</div><div class="desc">Bu site ve alt alan adları uyutulmaz</div></div><div class="setting-control"><button class="btn" type="button" data-memory-exc-remove="${esc(host)}">Kaldır</button></div></div>`
  ).join('')
}

async function renderMemorySaverStatus(next) {
  const el = $('#memorySaverStats')
  if (!el) return
  let state = next
  if (!state) {
    try {
      state = await api.memorySaver.status()
    } catch {
      state = null
    }
  }
  memorySaverState = state
  el.textContent = memorySaverText(state)
  renderMemorySaverExceptions(state && state.exceptions)
}

function render() {
  const folder = settings.downloadsDir || 'Varsayılan indirilenler klasörü'
  const version = info ? info.version : '—'

  $('#content').innerHTML = `
    <div class="section-title">Görünüm</div>
    ${card(
      'Tema',
      'Nexora arayüzünün renk şeması',
      settingRow('Renk modu', 'Sistem ayarını izle veya sabit bir tema seç', segmentedControl('theme', [
        ['system', 'Sistem'],
        ['light', 'Açık'],
        ['dark', 'Koyu']
      ])) +
        settingRow('Yer imi çubuğu', 'Sık kullanılan yer imlerini araç çubuğunun altında göster', switchControl('bookmarkBar')) +
        settingRow('Dikey sekmeler', 'Sekmeleri soldaki dikey şeritte göster; sürükleyerek sırala (Ctrl+Alt+Shift+V)', switchControl('verticalTabs')) +
        settingRow(tr('language', 'Dil'), 'Arayüz ve dahili sayfaların dili (12 dil; Arapça sağdan sola)', selectControl('language', [
          ['tr', 'Türkçe'],
          ['en', 'English'],
          ['de', 'Deutsch'],
          ['fr', 'Français'],
          ['es', 'Español'],
          ['it', 'Italiano'],
          ['pt', 'Português'],
          ['ru', 'Русский'],
          ['ar', 'العربية'],
          ['ja', '日本語'],
          ['zh', '中文'],
          ['ko', '한국어']
        ]))
    )}
    ${card(
      'Arama ve adres çubuğu',
      'Adres çubuğuna yazdıklarınız nasıl aranır?',
      settingRow('Arama motoru', 'Adres çubuğu ve yeni sekme aramaları için kullanılır', selectControl('searchEngine', ENGINES)) +
        settingRow('Arama önerileri', 'Yazarken arama motorundan öneriler al', switchControl('suggestions'))
    )}

    <div class="section-title">Başlangıç</div>
    ${card(
      'Nexora açıldığında',
      'Başlangıç davranışını seçin',
      settingRow('Açılış sayfası', 'Yeni sekme veya kaldığınız yerden devam edin', segmentedControl('startup', [
        ['newtab', 'Yeni sekme'],
        ['restore', 'Oturumu geri yükle']
      ])) +
        settingRow('Ana sayfa', 'Ana sayfa düğmesine basınca açılacak adres', `<input class="input" id="homepageInput" value="${esc(settings.homepage || 'nexora://newtab')}" style="width: 280px" />`)
    )}

    <div class="section-title">İndirmeler</div>
    ${card(
      'Kayıt konumu',
      'İndirilen dosyaların saklandığı klasör',
      settingRow('Kaydetmeden önce sor', 'Her indirmede dosyanın kaydedileceği yeri onayla', switchControl('askWhereToSave')) +
        `<div class="setting">
          <div class="setting-main">
            <div class="label" data-no-i18n style="overflow-wrap:anywhere">${esc(folder)}</div>
            <div class="desc">İndirilen dosyalar bu klasöre kaydedilir</div>
          </div>
          <div class="setting-control">
            <button class="btn" id="pickDownloadsBtn">Klasör seç</button>
            <button class="btn" id="openFolderBtn">${ICONS.folder} Klasörü aç</button>
          </div>
        </div>`
    )}
    ${card(
      'İndirme davranışı',
      'Kuyruk, hız sınırı ve indirme güvenliği',
      settingRow('Eşzamanlı indirme', 'Aynı anda etkin olacak indirme sayısı; diğerleri sırada bekler', selectControl('downloadConcurrency', [
        ['1', '1 dosya'],
        ['2', '2 dosya'],
        ['3', '3 dosya'],
        ['4', '4 dosya'],
        ['5', '5 dosya'],
        ['6', '6 dosya']
      ])) +
        settingRow('Hız sınırı', 'Tüm etkin indirmeler için yaklaşık üst sınır', selectControl('downloadSpeedLimit', [
          ['0', 'Sınırsız'],
          ['256', '256 KB/s'],
          ['512', '512 KB/s'],
          ['1024', '1 MB/s'],
          ['2048', '2 MB/s'],
          ['5120', '5 MB/s']
        ])) +
        settingRow('Parçalı indirme (deneysel)', 'Aralık destekleyen HTTP(S) sunucularında dosyayı paralel parçalara böler; kaydetmeden önce sor seçeneğiyle kullanılmaz', switchControl('segmentedDownloads')) +
        settingRow('C++ TCP aktarımı (deneysel)', 'Düz http:// indirmelerinde yerleşik C++ Winsock motorunu kullanır; HTTPS, proxy, çerez ve TLS Chromium üzerinde kalır', switchControl('downloadTcpEngine')) +
        settingRow('TCP motor durumu', 'Etkin arka uç ve derleme durumu', `<span class="desc" data-no-i18n style="max-width:320px;text-align:right">${esc(tcpStatusLabel())}</span>`) +
        settingRow('FTP indirmeleri', 'ftp://, ftps:// ve ftpes:// desteklenir. Pasif/aktif mod, SIZE/REST olmayan sunucularda tek akış ve örtük/açık FTPS otomatik seçilir', `<span class="desc" data-no-i18n style="max-width:320px;text-align:right">Desteklenir · FTP + FTPS</span>`) +
        settingRow('FTP TLS doğrulaması', 'FTPS sertifikasını sistem güven deposuna göre doğrular. Kapatmak bağlantıyı gizlice dinlemeye açık hale getirir', switchControl('ftpVerifyTls')) +
        settingRow('Yükleyici uyarısı', 'EXE/MSI indirmelerinde başlamadan önce güvenlik onayı iste', switchControl('warnInstallers')) +
        settingRow('Windows Defender taraması', 'Tamamlanan yürütülebilir ve arşiv dosyalarını yerel Defender ile tara', switchControl('scanDownloads')) +
        settingRow('Proxy', 'HTTP(S) proxy kuralları (ör. http=127.0.0.1:8080;https=127.0.0.1:8080;bypass=localhost)', `<input class="input" id="downloadProxyInput" value="${esc(settings.downloadProxy || '')}" style="width: 320px" />`) +
        settingRow('Otomatik yeniden deneme', 'Başarısız olan indirmeleri aralıklı olarak tekrar dene', switchControl('downloadAutoRetry')) +
        settingRow('Maksimum tekrar deneme', 'Otomatik yeniden deneme için en fazla deneme sayısı', selectControl('downloadMaxRetries', [
          ['0', 'Yok'],
          ['1', '1 deneme'],
          ['2', '2 deneme'],
          ['3', '3 deneme'],
          ['5', '5 deneme'],
          ['10', '10 deneme']
        ])) +
        settingRow('Tekrar deneme gecikmesi', 'İlk yeniden deneme arasındaki bekleme süresi (saniye)', selectControl('downloadRetryDelay', [
          ['1', '1 sn'],
          ['5', '5 sn'],
          ['10', '10 sn'],
          ['30', '30 sn'],
          ['60', '1 dk']
        ])) +
        settingRow('Hız grafiği', 'İndirme ayrıntılarında hız geçmişi grafiğini göster', switchControl('downloadSpeedGraph'))
    )}

    <div class="section-title">Güvenlik ve performans</div>
    ${card(
      'Reklam engelleyici',
      'Yerel filtre listesiyle reklam isteklerini ve sayfa öğelerini engeller',
      settingRow('Reklam engelleyici', 'Ağ isteklerini engeller ve reklam öğelerini gizler', switchControl('adBlock')) +
        `<div class="setting"><div class="setting-main"><div class="label">Filtreleri yönet</div><div class="desc">İzin listesi, özel kurallar ve istatistikler</div></div><div class="setting-control"><button class="btn" data-open="nexora://adblock">Reklam engelleyiciyi aç</button></div></div>`
    )}
    ${card(
      'Native messaging',
      'Eklentilerin yerel bir yardımcı uygulamayla (stdio) güvenli biçimde iletişim kurmasını sağlar',
      settingRow('Native messaging', 'Varsayılan olarak kapalıdır; host bildirimi kullanıcı tarafından seçilir', switchControl('nativeMessagingEnabled'))
    )}
    ${card(
      'Bellek tasarrufu (Memory Saver)',
      'Arka planda kalan sekmelerin renderer süreçlerini kapatıp belleği serbest bırakır; seçildiğinde sayfa yeniden yüklenir',
      settingRow('Sekme uykusu', 'Etkin olmayan arka plan sekmeleri süre sonunda uyur; seçildiğinde sayfa yeniden yüklenir. Sabitlenmiş, ses çalan, yüklenen ve dahili Nexora sayfaları uyumaz', switchControl('tabSleep')) +
        settingRow('Tasarruf modu', 'Dengeli: seçilen süre sonunda uyutur. Maksimum: süre en fazla 1 dakikadır ve bellek baskısında beklemeden uyutur', selectControl('memorySaverMode', [
          ['balanced', 'Dengeli (önerilen)'],
          ['maximum', 'Maksimum']
        ])) +
        settingRow('Bellek baskısı koruması', 'Sistem belleği %90’ın üzerine çıktığında uygun arka plan sekmelerini süre beklemeden uyutur', switchControl('memorySaverPressure')) +
        settingRow('Uyku süresi', 'Bir sekmenin etkin kalmaması gereken süre', selectControl('tabSleepMinutes', [
          ['1', '1 dakika'],
          ['2', '2 dakika'],
          ['5', '5 dakika'],
          ['10', '10 dakika'],
          ['15', '15 dakika'],
          ['30', '30 dakika']
        ])) +
        `<div class="setting" style="align-items:flex-start">
          <div class="setting-main">
            <div class="label" data-no-i18n>Bellek tasarrufu durumu</div>
            <div class="desc" id="memorySaverStats" data-no-i18n>Durum yükleniyor…</div>
          </div>
          <div class="setting-control">
            <button class="btn" id="sleepAllTabsBtn" type="button">Şimdi uyut</button>
            <button class="btn" id="wakeAllTabsBtn" type="button">Tümünü uyandır</button>
            <button class="btn" id="resetMemoryStatsBtn" type="button">İstatistikleri sıfırla</button>
          </div>
        </div>
        <div class="setting" style="align-items:flex-start">
          <div class="setting-main">
            <div class="label" data-no-i18n>Bu siteler asla uyumasın</div>
            <div class="desc">Listedeki siteler arka plandayken bile uyutulmaz (Chrome "her zaman etkin tut" benzeri). Alt alan adları da eşleşir.</div>
            <div id="memorySaverExceptionsList" style="margin-top:8px"></div>
          </div>
          <div class="setting-control" style="flex-direction:column;align-items:flex-end;gap:8px">
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <input class="input" id="memorySaverExcInput" type="text" placeholder="ornek.com" style="width:220px" />
              <button class="btn" id="memorySaverExcAdd" type="button">Ekle</button>
            </div>
            <button class="btn" id="memorySaverExcAddCurrent" type="button">Etkin siteyi ekle</button>
          </div>
        </div>
        <div class="setting">
          <div class="setting-main">
            <div class="label" data-no-i18n>Uyanma davranışı</div>
            <div class="desc">Uyuyan sekme; yer imi, geçmiş, indirme ve sekme durumu korunur. Kaydırma konumu, form alanları ve sayfa durumu yeniden yüklenir. Tahmini serbest bellek, uyuyan sekme başına 40 MB üzerinden hesaplanır.</div>
          </div>
          <div class="setting-control">
            <button class="btn" type="button" data-open="nexora://processes">Sekmeleri görüntüle</button>
          </div>
        </div>`
    )}
    ${card(
      'Güvenli gezinme',
      'Zararlı ve kimlik avı alan adlarını engeller; HTTP adreslerini önce HTTPS üzerinden açar',
      settingRow('Safe Browsing', 'Yerleşik listeyi ve isteğe bağlı HTTPS tehdit listesini kullanır', switchControl('safeBrowsing')) +
        settingRow('HTTPS önceliği', 'HTTP gezinmesini önce HTTPS ile dener; başarısız olursa bir kez HTTP’ye döner', switchControl('httpsUpgrade')) +
        settingRow('Sıkı HTTPS-First modu', 'HTTPS kurulamayan siteler otomatik HTTP’ye düşürülmez; uyarı sayfasından açıkça HTTP seçilir', switchControl('httpsUpgradeStrict')) +
        `<div class="setting" style="align-items:flex-start">
          <div class="setting-main">
            <div class="label">Kalıcı HTTP istisnaları</div>
            <div class="desc">Kullanıcının “HTTP ile devam et” dediği alan adları; süre dolunca otomatik kaldırılır.</div>
            <div id="httpsExceptionsList" data-no-i18n style="margin-top:8px;display:flex;flex-direction:column;gap:6px"></div>
          </div>
          <div class="setting-control">
            <button class="btn" id="clearHttpsExceptionsBtn" type="button">Tümünü temizle</button>
          </div>
        </div>` +
        `<div class="setting">
          <div class="setting-main">
            <div class="label">Tehdit listesi adresi</div>
            <div class="desc">İsteğe bağlıdır ve yalnızca https:// kabul edilir. Boş bırakılırsa yerleşik liste kullanılır.</div>
          </div>
          <div class="setting-control">
            <input class="input" id="safeBrowsingListInput" type="text" placeholder="https://ornek.com/nexora/tehdit-listesi.txt" value="${esc(settings.safeBrowsingListUrl || '')}" autocomplete="off" spellcheck="false" style="width:320px" data-no-i18n />
          </div>
        </div>
        <div class="setting">
          <div class="setting-main">
            <div class="label" id="safeBrowsingStatusText" data-no-i18n>${esc(safeBrowsingText())}</div>
            <div class="desc">Liste 5 MB ve 100.000 alan adıyla sınırlıdır; uzak liste varsayılan olarak günde bir yenilenir.</div>
          </div>
          <div class="setting-control">
            <button class="btn primary" id="refreshSafeBrowsingBtn" type="button">Kaydet ve güncelle</button>
            <button class="btn" data-open="nexora://processes" type="button">Durumu görüntüle</button>
          </div>
        </div>
        <div class="notice" id="safeBrowsingNotice" data-no-i18n hidden style="margin:14px 20px"></div>`
    )}
    ${card(
      'DNS-over-HTTPS (DoH)',
      'DNS sorgularını şifreli HTTPS üzerinden çözer; varsayılan olarak kapalıdır',
      settingRow('Sağlayıcı', 'Kapalıyken sistem DNS\'i kullanılır; güvenli modda yalnızca seçilen DoH sunucuları sorgulanır', selectControl('dohProvider', [
        ['off', 'Kapalı (sistem DNS)'],
        ['automatic', 'Otomatik (sistem sağlayıcısı)'],
        ['cloudflare', 'Cloudflare (güvenli)'],
        ['google', 'Google (güvenli)'],
        ['quad9', 'Quad9 (güvenli)'],
        ['custom', 'Özel sunucular (güvenli)']
      ])) +
        `<div class="setting">
          <div class="setting-main">
            <div class="label">Özel DoH sunucuları</div>
            <div class="desc">Virgül veya satırla ayırın; yalnızca https:// kabul edilir, en fazla 5 sunucu. Sağlayıcı "Özel" ise zorunludur.</div>
          </div>
          <div class="setting-control">
            <input class="input" id="dohServersInput" type="text" placeholder="https://dns.example/dns-query" value="${esc(settings.dohServers || '')}" autocomplete="off" spellcheck="false" style="width:320px" data-no-i18n />
          </div>
        </div>
        <div class="notice" id="dohNotice" data-no-i18n hidden style="margin:14px 20px"></div>`
    )}
    ${card(
      'Chromium ayarları',
      'Sandbox her zaman açıktır; bazı ayarlar yeniden başlatma gerektirir',
      settingRow('WebGPU', 'GPU üzerinden modern grafik API (yeniden başlatma gerektirir)', switchControl('webgpu')) +
        settingRow('Site izolasyonu', 'Siteleri ayrı renderer süreçlerinde çalıştırır (yeniden başlatma gerektirir)', switchControl('siteIsolation')) +
        settingRow('Donanım hızlandırma', 'GPU hızlandırmayı kullanır (yeniden başlatma gerektirir)', switchControl('hardwareAcceleration')) +
        settingRow('Web security', 'Yeni sekmelerde siteler arası kaynak kısıtlamaları (yeniden başlatma gerektirir)', switchControl('webSecurity')) +
        settingRow(tr('passwordManager', 'Şifre yöneticisi'), 'Kayıtlı şifreleri güvenli cihaz deposunda sakla', switchControl('passwordManager')) +
        `<div class="setting"><div class="setting-main"><div class="label">Süreçler ve güvenlik</div><div class="desc">Renderer süreçleri ve güvenlik durumu</div></div><div class="setting-control"><button class="btn" data-open="nexora://processes">Durumu görüntüle</button></div></div>`
    )}
    ${card(
      'Dosya ilişkilendirmeleri',
      'Kayıt yalnızca siz onay verdiğinizde yapılır; varsayılan uygulama asla değişmez',
      settingRow('Birlikte aç kayıtları', 'Arşivler, PDF, görseller ve ofis dosyaları Nexora ile açılabilir', switchControl('fileAssociations')) +
        `<div class="setting"><div class="setting-main"><div class="label" id="fileAssocStatus" data-no-i18n style="overflow-wrap:anywhere">${esc(fileAssocText())}</div><div class="desc">.exe dosyaları çalıştırılmaz; güvenli bilgi sayfasında gösterilir.</div></div><div class="setting-control"><button class="btn" id="refreshFileAssocBtn" type="button">Durumu yenile</button></div></div>`
    )}
    ${card(
      'Varsayılan tarayıcı',
      'Kayıt yalnızca siz onay verdiğinizde yazılır; Windows varsayılanını Ayarlar sayfasında siz seçersiniz',
      settingRow('Windows listesine ekle', 'Nexora http/https için listeye eklenir ve Ayarlar sayfası açılır', switchControl('defaultBrowser')) +
        `<div class="setting"><div class="setting-main"><div class="label" id="defaultBrowserStatus" data-no-i18n style="overflow-wrap:anywhere">${esc(defaultBrowserText())}</div><div class="desc">Windows 8+ varsayılanı yalnızca kullanıcı değiştirebilir; Nexora otomatik değiştirmez.</div></div><div class="setting-control"><button class="btn" id="refreshDefaultBrowserBtn" type="button">Durumu yenile</button><button class="btn" id="openDefaultBrowserBtn" type="button" style="margin-left:8px">Ayarları aç</button></div></div>`
    )}
    ${card(
      'DRM (Widevine)',
      'EME gerektiren içerikler (Netflix, Spotify, Prime Video vb.) Nexora’da oynatılamaz',
      `<div class="setting"><div class="setting-main"><div class="label" id="drmStatus" data-no-i18n style="overflow-wrap:anywhere">${esc(drmStatusText())}</div><div class="desc">CDM yalnızca lisanslı dağıtımlarda bulunur; Nexora bilgi çubuğuyla sayfayı sistem tarayıcısında açma seçeneği sunar.</div></div></div>`
    )}

    <div class="section-title">AI ve senkronizasyon</div>
    ${card(
      'AI Asistanı',
      'Yerel mod tamamen çevrimdışı çalışır; isterseniz OpenAI uyumlu bir servis kullanın',
      settingRow('AI Asistanı', 'Asistanı etkinleştirir', switchControl('aiEnabled')) +
        settingRow('Sağlayıcı', 'Yerel analiz veya OpenAI uyumlu uzak servis', segmentedControl('aiProvider', [
          ['local', 'Yerel'],
          ['openai', 'OpenAI']
        ])) +
        `<div class="setting"><div class="setting-main"><div class="label">Asistanı aç</div><div class="desc">Sohbet, sayfa özeti ve başlık çıkarma</div></div><div class="setting-control"><button class="btn" data-open="nexora://ai">AI Asistanı</button></div></div>`
    )}
    ${card(
      'Bulut senkronizasyonu',
      'Yerel klasör veya WebDAV ile yedekleme; parolalar cihazda kalır',
      settingRow('Senkronizasyon', 'Otomatik yedeklemeyi etkinleştirir', switchControl('syncEnabled')) +
        `<div class="setting"><div class="setting-main"><div class="label">Senkronizasyon ayarları</div><div class="desc">Klasör/WebDAV, otomatik aralık ve yedek aktarımı</div></div><div class="setting-control"><button class="btn" data-open="nexora://sync">Senkronizasyonu aç</button></div></div>`
    )}
    ${card(
      'PWA uygulamaları',
      'Web sitelerini uygulama olarak yükleme ve öneriler',
      settingRow(tr('pwaSuggestions', 'PWA önerileri'), 'Uygun siteler için uygulama önerisi göster', switchControl('pwaSuggestions')) +
        `<div class="setting"><div class="setting-main"><div class="label">Uygulamaları yönet</div><div class="desc">Yüklü PWA uygulamaları ve çevrimdışı önbellek</div></div><div class="setting-control"><button class="btn" data-open="nexora://apps">Uygulamaları aç</button></div></div>`
    )}
    ${card(
      'Çeviri servisi',
      'Yerel sözlük veya OpenAI uyumlu HTTPS uç noktası',
      `<div class="setting">
        <div class="setting-main"><div class="label">Uç nokta</div><div class="desc">Boş bırakılırsa yerel çeviri kullanılır; yalnızca https:// kabul edilir.</div></div>
        <div class="setting-control"><input class="input" id="translationEndpointInput" type="text" placeholder="https://ornek.com/v1/chat/completions" value="${esc(settings.translationEndpoint || '')}" autocomplete="off" spellcheck="false" style="width:300px" data-no-i18n /></div>
      </div>
      <div class="setting">
        <div class="setting-main"><div class="label">Model</div><div class="desc">Uzak servis için model adı</div></div>
        <div class="setting-control"><input class="input" id="translationModelInput" type="text" placeholder="gpt-4o-mini" value="${esc(settings.translationModel || '')}" autocomplete="off" style="width:220px" data-no-i18n /></div>
      </div>
      <div class="setting">
        <div class="setting-main"><div class="label">API anahtarı</div><div class="desc">Boş bırakılırsa anahtar kaldırılır; günlüğe yazılmaz.</div></div>
        <div class="setting-control"><input class="input" id="translationKeyInput" type="password" placeholder="API anahtarı" autocomplete="new-password" style="width:220px" data-no-i18n /></div>
      </div>
      <div class="setting">
        <div class="setting-main"><div class="label">Sayfa çeviri dili</div><div class="desc">“Sayfayı çevir” menüsü ve Ctrl+Alt+Shift+T için hedef dil</div></div>
        <div class="setting-control">${selectControl('pageTranslateTarget', [
          ['tr', 'Türkçe'],
          ['en', 'English'],
          ['de', 'Deutsch'],
          ['fr', 'Français']
        ])}</div>
      </div>
      <div class="setting">
        <div class="setting-main"><div class="label">Çeviri ayarları</div><div class="desc">Uç nokta, model ve anahtarı kaydet</div></div>
        <div class="setting-control"><button class="btn primary" id="saveTranslationBtn" type="button">Kaydet</button><button class="btn" data-open="nexora://translate" type="button">Çeviriyi aç</button></div>
      </div>
      <div class="notice" id="translationNotice" data-no-i18n hidden style="margin:14px 20px"></div>`
    )}

    <div class="section-title">Yönetim</div>
    ${card(
      'Tarayıcı verileri ve güvenlik',
      'Dahili yönetim sayfalarına kısayollar',
      linkRow('Profiller', 'Ayrı gezme profillerini yönet', 'nexora://profiles') +
        linkRow('İçe aktarma', 'Chrome ve Edge verilerini aktar', 'nexora://import') +
        linkRow('Şifreler', 'Kayıtlı şifreleri görüntüle ve yönet', 'nexora://passwords') +
        linkRow('İzinler', 'Site izinlerini düzenle', 'nexora://permissions') +
        linkRow('Oturumlar', 'Kayıtlı oturumları ve çalışma alanlarını yönet', 'nexora://sessions') +
        linkRow('Çeviri', 'Metin çevir ve çeviri ayarlarını düzenle', 'nexora://translate') +
        linkRow('Kısayollar', 'Klavye kısayollarını görüntüle', 'nexora://shortcuts')
    )}

    <div class="section-title">Gizlilik ve veriler</div>
    ${card(
      'Tanılama ve çökme raporları',
      'Varsayılan olarak kapalıdır. Yerel günlükler kırmızılanır; gizli anahtarlar ve parolalar kaydedilmez.',
      settingRow('İsteğe bağlı telemetri', 'Çökme raporlarını cihazda oluşturur ve onaylı uç noktaya gönderir', switchControl('telemetryEnabled')) +
        `<div class="setting"><div class="setting-main"><div class="label" id="telemetryStatusText" data-no-i18n>${esc(telemetryText())}</div><div class="desc">Uç nokta yalnızca https:// olabilir; boş bırakılırsa raporlar yerel kuyrukta bekler.</div></div><div class="setting-control"><button class="btn" data-open="nexora://diagnostics">Tanılamayı aç</button></div></div>
       <div class="setting">
         <div class="setting-main"><div class="label">Telemetri uç noktası</div><div class="desc">Boş bırakılırsa hiçbir ağ isteği yapılmaz.</div></div>
         <div class="setting-control"><input class="input" id="telemetryEndpointInput" type="text" placeholder="https://ornek.com/nexora/telemetry" value="${esc(settings.telemetryEndpoint || '')}" autocomplete="off" spellcheck="false" style="width:300px" data-no-i18n /></div>
       </div>
       <div class="setting"><div class="setting-main"><div class="label">Uç noktayı kaydet</div><div class="desc">Değişiklik bir sonraki gönderimde kullanılır.</div></div><div class="setting-control"><button class="btn primary" id="saveTelemetryBtn" type="button">Kaydet</button></div></div>
       <div class="notice" id="telemetryNotice" data-no-i18n hidden style="margin:14px 20px"></div>`
    )}
    ${card(
      'Tarama verileri',
      'Bu işlemler geri alınamaz',
      `<div class="setting">
        <div class="setting-main">
          <div class="label">Tarama geçmişi</div>
          <div class="desc">Ziyaret ettiğiniz sayfaların kaydını siler</div>
        </div>
        <div class="setting-control"><button class="btn danger" data-clear="history">Geçmişi temizle</button></div>
      </div>
      <div class="setting">
        <div class="setting-main">
          <div class="label">Çerezler ve site verileri</div>
          <div class="desc">Tüm sitelerden oturum bilgilerini ve yerel depolamayı siler</div>
        </div>
        <div class="setting-control"><button class="btn danger" data-clear="cookies">Çerezleri temizle</button></div>
      </div>
      <div class="setting">
        <div class="setting-main">
          <div class="label">Önbellek</div>
          <div class="desc">Önbelleğe alınmış dosyaları boşaltır</div>
        </div>
        <div class="setting-control"><button class="btn danger" data-clear="cache">Önbelleği temizle</button></div>
      </div>`
    )}

    <div class="section-title">Hakkında</div>
    ${card(
      'Nexora',
      `<span data-no-i18n>Sürüm ${version} • Chromium tabanlı</span>`,
      `<div class="card-body">
        <dl class="kv" data-no-i18n>
          <dt>Sürüm</dt><dd>${esc(version)}</dd>
          <dt>Electron</dt><dd>${esc(info ? info.electron : '—')}</dd>
          <dt>Chromium (Blink)</dt><dd>${esc(info ? info.chrome : '—')}</dd>
          <dt>Node.js</dt><dd>${esc(info ? info.node : '—')}</dd>
          <dt>Platform</dt><dd>${esc(info ? `${info.platform} / ${info.arch}` : '—')}</dd>
        </dl>
      </div>`
    )}
  `

  applyI18n()
  wire()
}

async function save(key, value) {
  settings = await api.settings.set(key, value)
}

function wire() {
  $('#content').addEventListener('click', async (event) => {
    const toggle = event.target.closest('[data-toggle]')
    if (toggle) {
      const key = toggle.dataset.toggle
      const value = !settings[key]
      await save(key, value)
      toggle.classList.toggle('on', value)
      if (key === 'tabSleep' || key === 'memorySaverPressure') {
        await renderMemorySaverStatus()
      }
      if (key === 'fileAssociations') {
        const result = await api.fileAssoc.set(value)
        fileAssocStatus = result && result.status ? result.status : await api.fileAssoc.status()
        const label = $('#fileAssocStatus')
        if (label) label.textContent = fileAssocText()
      }
      if (key === 'defaultBrowser') {
        const result = await api.defaultBrowser.set(value)
        defaultBrowserState = (result && result.status) || await api.defaultBrowser.status()
        const label = $('#defaultBrowserStatus')
        if (label) label.textContent = defaultBrowserText()
      }
      if (key === 'telemetryEnabled') {
        telemetryStatus = await api.telemetry.status()
        const label = $('#telemetryStatusText')
        if (label) label.textContent = telemetryText()
      }
      if (key === 'safeBrowsing' || key === 'httpsUpgrade') {
        safeBrowsingStatus = await api.safeBrowsing.status().catch(() => null)
        const label = $('#safeBrowsingStatusText')
        if (label) label.textContent = safeBrowsingText()
      }
      if (key === 'nativeMessagingEnabled') {
        try { await api.nativeMessaging.setEnabled(value) } catch { /* yoksay */ }
        await renderNativeMessagingHosts()
      }
      return
    }

    const seg = event.target.closest('[data-seg]')
    if (seg) {
      const key = seg.dataset.seg
      await save(key, seg.dataset.value)
      seg.parentElement.querySelectorAll('[data-seg]').forEach((b) => b.classList.toggle('on', b === seg))
      return
    }

    const clear = event.target.closest('[data-clear]')
    if (clear) {
      const kind = clear.dataset.clear
      if (clear.dataset.armed !== '1') {
        clear.dataset.armed = '1'
        clear.dataset.label = clear.textContent
        clear.textContent = 'Emin misiniz?'
        setTimeout(() => {
          if (clear.dataset.armed === '1') {
            clear.dataset.armed = '0'
            clear.textContent = clear.dataset.label
          }
        }, 4000)
        return
      }
      clear.dataset.armed = '0'
      clear.textContent = 'Temizleniyor…'
      await api.clearData({ [kind]: true })
      clear.textContent = 'Temizlendi'
      setTimeout(() => (clear.textContent = clear.dataset.label || 'Temizle'), 1800)
      return
    }

    if (event.target.closest('#pickDownloadsBtn')) {
      const picked = await api.pickFolder()
      if (picked) {
        settings = await api.settings.set('downloadsDir', picked)
        render()
      }
      return
    }

    if (event.target.closest('#sleepAllTabsBtn')) {
      const state = api.memorySaver ? await api.memorySaver.sleepAll() : null
      await renderMemorySaverStatus(state)
      return
    }
    if (event.target.closest('#wakeAllTabsBtn')) {
      const state = api.memorySaver ? await api.memorySaver.wakeAll() : null
      await renderMemorySaverStatus(state)
      return
    }
    if (event.target.closest('#resetMemoryStatsBtn')) {
      const state = api.memorySaver ? await api.memorySaver.resetStats() : null
      await renderMemorySaverStatus(state)
      return
    }

    if (event.target.closest('#memorySaverExcAdd')) {
      const input = $('#memorySaverExcInput')
      const value = input ? String(input.value || '').trim() : ''
      if (value) {
        const result = api.memorySaver ? await api.memorySaver.addException(value) : null
        if (result && result.ok === false) alert(result.reason || 'Geçersiz alan adı')
        if (input) input.value = ''
        await renderMemorySaverStatus(api.memorySaver ? await api.memorySaver.status() : null)
      }
      return
    }
    if (event.target.closest('#memorySaverExcAddCurrent')) {
      if (memorySaverState && memorySaverState.activeHost && api.memorySaver) {
        const result = await api.memorySaver.addException(memorySaverState.activeHost)
        if (result && result.ok === false) alert(result.reason || 'Geçersiz alan adı')
        await renderMemorySaverStatus(await api.memorySaver.status())
      }
      return
    }
    const removeMemoryExc = event.target.closest('[data-memory-exc-remove]')
    if (removeMemoryExc) {
      const host = removeMemoryExc.dataset.memoryExcRemove
      if (host && api.memorySaver) {
        await api.memorySaver.removeException(host)
        await renderMemorySaverStatus(await api.memorySaver.status())
      }
      return
    }

    const removeHttps = event.target.closest('[data-https-exc-remove]')
    if (removeHttps) {
      if (api.httpsFirst && api.httpsFirst.remove) {
        const next = await api.httpsFirst.remove(removeHttps.dataset.httpsExcRemove)
        await renderHttpsExceptions(next)
      }
      return
    }

    if (event.target.closest('#clearHttpsExceptionsBtn')) {
      if (api.httpsFirst && api.httpsFirst.clear) {
        const next = await api.httpsFirst.clear()
        await renderHttpsExceptions(Array.isArray(next) ? next : [])
      }
      return
    }

    if (event.target.closest('#nmRegisterBtn')) {
      try {
        const result = await api.nativeMessaging.register()
        await renderNativeMessagingHosts(result && result.hosts ? result.hosts : await api.nativeMessaging.list())
      } catch (err) { showStatus('Native messaging kaydı başarısız: ' + err.message, 'fail') }
      return
    }
    if (event.target.closest('#nmFolderBtn')) {
      await api.nativeMessaging.openFolder()
      return
    }
    if (event.target.closest('#openFolderBtn')) {
      await api.shell('open-folder')
    }

    if (event.target.closest('#saveTranslationBtn')) {
      const endpoint = $('#translationEndpointInput').value.trim()
      if (endpoint && !/^https:\/\//i.test(endpoint)) {
        showTranslationStatus('Uç nokta yalnızca https:// ile başlayabilir veya boş bırakılabilir.', 'fail')
        return
      }
      const model = $('#translationModelInput').value.trim()
      /* API anahtarı yalnızca ayar olarak kaydedilir; konsola yazılmaz. */
      const key = $('#translationKeyInput').value.trim()
      try {
        await save('translationEndpoint', endpoint)
        await save('translationModel', model)
        await save('translationKey', key)
        $('#translationKeyInput').value = ''
        showTranslationStatus('Çeviri ayarları kaydedildi' + (endpoint ? '' : ' · yerel çeviri kullanılacak'), 'done')
      } catch (err) {
        showTranslationStatus('Ayarlar kaydedilemedi: ' + err.message, 'fail')
      }
      return
    }

    if (event.target.closest('#refreshFileAssocBtn')) {
      fileAssocStatus = await api.fileAssoc.status()
      const label = $('#fileAssocStatus')
      if (label) label.textContent = fileAssocText()
      return
    }

    if (event.target.closest('#refreshDefaultBrowserBtn')) {
      defaultBrowserState = await api.defaultBrowser.status()
      const label = $('#defaultBrowserStatus')
      if (label) label.textContent = defaultBrowserText()
      return
    }

    if (event.target.closest('#openDefaultBrowserBtn')) {
      await api.defaultBrowser.openSettings()
      return
    }

    if (event.target.closest('#refreshSafeBrowsingBtn')) {
      const input = $('#safeBrowsingListInput')
      const endpoint = input ? input.value.trim() : ''
      if (endpoint) {
        let parsed = null
        try { parsed = new URL(endpoint) } catch { /* geçersiz */ }
        if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) {
          showSafeBrowsingStatus('Liste adresi geçerli bir https:// adresi olmalı; kullanıcı bilgisi içeremez.', 'fail')
          return
        }
      }
      const button = event.target.closest('#refreshSafeBrowsingBtn')
      button.disabled = true
      try {
        await save('safeBrowsingListUrl', endpoint)
        const result = await api.safeBrowsing.refresh()
        safeBrowsingStatus = result && result.status ? result.status : await api.safeBrowsing.status()
        const label = $('#safeBrowsingStatusText')
        if (label) label.textContent = safeBrowsingText()
        if (result && result.ok) {
          showSafeBrowsingStatus(
            endpoint
              ? `Tehdit listesi güncellendi: ${Number(result.domains) || 0} alan adı.`
              : 'Uzak liste kaldırıldı; yerleşik liste kullanılıyor.',
            'done'
          )
        } else {
          showSafeBrowsingStatus('Liste güncellenemedi: ' + ((result && result.error) || 'bilinmeyen hata'), 'fail')
        }
      } catch (err) {
        showSafeBrowsingStatus('Liste güncellenemedi: ' + err.message, 'fail')
      } finally {
        button.disabled = false
      }
      return
    }

    if (event.target.closest('#saveTelemetryBtn')) {
      const endpoint = $('#telemetryEndpointInput').value.trim()
      if (endpoint) {
        let parsed = null
        try { parsed = new URL(endpoint) } catch { /* geçersiz */ }
        const host = parsed ? parsed.hostname.toLowerCase() : ''
        const placeholder = host === 'example.com' || host === 'www.example.com' || host.endsWith('.example')
        if (!parsed || parsed.protocol !== 'https:' || placeholder || parsed.username || parsed.password) {
          showTelemetryStatus('Uç nokta geçerli bir https:// adresi olmalı; example.com/.example ve kullanıcı bilgisi içeren adresler reddedilir.', 'fail')
          return
        }
      }
      try {
        await save('telemetryEndpoint', endpoint)
        telemetryStatus = await api.telemetry.status()
        const label = $('#telemetryStatusText')
        if (label) label.textContent = telemetryText()
        showTelemetryStatus(endpoint ? 'Telemetri uç noktası kaydedildi.' : 'Uç nokta kaldırıldı; ağ isteği yapılmaz.', 'done')
      } catch (err) {
        showTelemetryStatus('Kaydedilemedi: ' + err.message, 'fail')
      }
      return
    }

    const open = event.target.closest('[data-open]')
    if (open) await api.open(open.dataset.open)
  })

  $('#content').addEventListener('change', async (event) => {
    const select = event.target.closest('[data-select]')
    if (!select) return
    await save(select.dataset.select, select.value)
    if (select.dataset.select === 'memorySaverMode' || select.dataset.select === 'tabSleepMinutes') {
      await renderMemorySaverStatus()
    }
    if (select.dataset.select === 'language') {
      if (i18n.apply) i18n.apply(document, select.value)
      if (i18n.applyDirection) i18n.applyDirection(select.value)
      setHeadings()
    }
    if (select.dataset.select === 'dohProvider') {
      const notice = $('#dohNotice')
      if (notice) {
        const customMissing = select.value === 'custom' && !(($('#dohServersInput') || {}).value || '').trim()
        notice.hidden = !customMissing
        notice.textContent = customMissing ? 'Özel sağlayıcı için en az bir https:// DoH adresi girin; aksi halde DoH kapalı kalır.' : ''
      }
    }
  })

  $('#content').addEventListener('keydown', async (event) => {
    if (event.target.id === 'homepageInput' && event.key === 'Enter') {
      const value = event.target.value.trim() || 'nexora://newtab'
      await save('homepage', value)
      event.target.blur()
      event.target.dataset.saved = '1'
    }
  })

  $('#content').addEventListener('blur', async (event) => {
    if (event.target.id === 'homepageInput') {
      const value = event.target.value.trim() || 'nexora://newtab'
      if (value !== settings.homepage) await save('homepage', value)
    }
    if (event.target.id === 'downloadProxyInput') {
      const value = event.target.value.trim()
      if (value !== settings.downloadProxy) await save('downloadProxy', value)
    }
    if (event.target.id === 'dohServersInput') {
      const value = event.target.value.trim()
      if (value !== settings.dohServers) {
        await save('dohServers', value)
        const notice = $('#dohNotice')
        if (notice) {
          notice.hidden = false
          const valid = !value || /^https:\/\/\S+$/i.test(value.split(/[\s,;]+/).filter(Boolean)[0] || '')
          notice.className = valid ? 'notice done' : 'notice fail'
          notice.textContent = valid
            ? 'DoH sunucuları kaydedildi; değişiklik yeni DNS sorgularında geçerli.'
            : 'DoH adresleri https:// ile başlamalıdır.'
        }
      }
    }
  }, true)
}

async function init() {
  try {
    settings = await api.settings.get()
    info = await api.appInfo()
  } catch {
    settings = {}
  }
  settings = settings || {}
  settings.language = settings.language || 'tr'
  if (api.fileAssoc && api.fileAssoc.status) {
    fileAssocStatus = await api.fileAssoc.status().catch(() => null)
  }
  if (api.defaultBrowser && api.defaultBrowser.status) {
    defaultBrowserState = await api.defaultBrowser.status().catch(() => null)
  }
  if (api.drm && api.drm.status) {
    drmState = await api.drm.status().catch(() => null)
    const label = $('#drmStatus')
    if (label) label.textContent = drmStatusText()
  }
  if (api.telemetry && api.telemetry.status) {
    telemetryStatus = await api.telemetry.status().catch(() => null)
  }
  if (api.safeBrowsing && api.safeBrowsing.status) {
    safeBrowsingStatus = await api.safeBrowsing.status().catch(() => null)
  }
  if (api.downloads && api.downloads.tcpStatus) {
    tcpStatus = await api.downloads.tcpStatus().catch(() => null)
  }
  if (api.onSafeBrowsing) {
    api.onSafeBrowsing((status) => {
      safeBrowsingStatus = status
      const label = $('#safeBrowsingStatusText')
      if (label) label.textContent = safeBrowsingText()
    })
  }
  if (i18n.apply) i18n.apply(document, settings.language)
  setHeadings()
  render()
  renderHttpsExceptions().catch(() => {})
  renderMemorySaverStatus().catch(() => {})
  renderNativeMessagingHosts().catch(() => {})
}

init()
