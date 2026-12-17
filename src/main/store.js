'use strict'

const fs = require('node:fs')
const path = require('node:path')

/**
 * Basit, senkron-yazımlı JSON deposu.
 * Ayarlar, yer imleri, geçmiş ve oturum verisi burada tutulur.
 */
class Store {
  constructor(file, defaults = {}) {
    this.file = file
    this.data = JSON.parse(JSON.stringify(defaults))
    this._timer = null
    this.load()
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        /* `settings` derin birleştirilir: yeni sürümde eklenen varsayılan
           ayarlar, eski profillerde eksik kaldığında da devreye girer. */
        if (parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)) {
          const defaults = this.data.settings && typeof this.data.settings === 'object' ? this.data.settings : {}
          parsed.settings = { ...defaults, ...parsed.settings }
        }
        this.data = { ...this.data, ...parsed }
      }
    } catch {
      /* ilk çalıştırma */
    }
  }

  get(key, fallback) {
    return this.data[key] === undefined ? fallback : this.data[key]
  }

  set(key, value) {
    this.data[key] = value
    this.save()
  }

  save() {
    if (this._timer) clearTimeout(this._timer)
    this._timer = setTimeout(() => this.flush(), 350)
  }

  flush() {
    if (this._timer) {
      clearTimeout(this._timer)
      this._timer = null
    }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8')
    } catch (err) {
      console.error('[nexora] store yazılamadı:', err.message)
    }
  }
}

const DEFAULT_SETTINGS = {
  searchEngine: 'google',
  homepage: 'nexora://newtab',
  newTabUrl: 'nexora://newtab',
  theme: 'system', // system | light | dark
  language: 'tr', // tr | en
  bookmarkBar: true,
  verticalTabs: false,
  startup: 'newtab', // newtab | restore
  suggestions: true,
  downloadsDir: '',
  askWhereToSave: false,
  downloadConcurrency: 3,
  downloadSegments: 4,
  downloadSpeedLimit: 0, // KB/s, 0 = sınırsız
  segmentedDownloads: false,
  downloadTcpEngine: false, // düz http:// indirmelerinde C++ TCP motoru; HTTPS Chromium'da kalır
  ftpVerifyTls: true, // FTPS sertifika doğrulaması; kapatılırsa yalnızca bilinçli kullanım için
  scanDownloads: true,
  warnInstallers: true,
  restoreSession: true,
  /* Bellek tasarrufu: belirli süre arka planda kalan sekmelerin görünümü
     ayrılır; etkinleşince anında geri yüklenir (durum korunur). */
  tabSleep: true,
  tabSleepMinutes: 5,
  memorySaverMode: 'balanced', // balanced | maximum (tabSleep kapalıysa etkisiz)
  memorySaverPressure: true, // sistem belleği daraldığında beklemeden uyut
  backgroundBlur: true,
  sendDoNotTrack: true,
  adBlock: true,
  safeBrowsing: true,
  httpsUpgrade: true,
  /* Sıkı HTTPS-First: HTTPS başarısız olunca otomatik HTTP'ye düşmek yerine
     uyarı sayfası gösterilir; kullanıcı açıkça HTTP'yi seçer. */
  httpsUpgradeStrict: false,
  /* DNS-over-HTTPS varsayılan kapalı; yalnızca kullanıcı sağlayıcı seçince
     Chromium'un güvenli DNS çözücüsü yapılandırılır. */
  dohProvider: 'off', // off | automatic | cloudflare | google | quad9 | custom
  dohServers: '',
  safeBrowsingListUrl: '',
  extensionAutoUpdate: true,
  extensionCatalogUrl: '',
  nativeMessagingEnabled: false,
  httpApiEnabled: true,
  allowLocalNetworkRequests: false,
  requireSignedNativeHosts: true,
  aiEnabled: true,
  aiProvider: 'local',
  aiEndpoint: 'https://api.openai.com/v1/chat/completions',
  aiModel: 'gpt-4o-mini',
  aiKey: '',
  syncEnabled: false,
  syncProvider: 'folder',
  syncFolder: '',
  syncUrl: '',
  syncUser: '',
  syncPass: '',
  syncAuto: false,
  syncInterval: 15,
  passwordManager: true,
  pwaSuggestions: true,
  translationEndpoint: '',
  translationModel: 'gpt-4o-mini',
  translationKey: '',
  /* Tam sayfa çeviride kullanılacak hedef dil (menü/klavyeden tetiklenir). */
  pageTranslateTarget: 'tr',
  webgpu: true,
  siteIsolation: true,
  hardwareAcceleration: true,
  webSecurity: true,
  /* Dosya ilişkilendirmeleri ve tanılama varsayılan olarak kapalıdır. */
  fileAssociations: false,
  defaultBrowser: false,
  telemetryEnabled: false,
  telemetryEndpoint: '',

  /* İndirme yöneticisi ek ayarları. */
  downloadProxy: '', // PAC veya proxy listesi (ör. http=127.0.0.1:8080;https=127.0.0.1:8080)
  downloadAutoRetry: true,
  downloadMaxRetries: 3,
  downloadRetryDelay: 10, // saniye
  downloadSpeedGraph: true,
  downloadCategoryImages: 'image',
  downloadCategoryVideos: 'video',
  downloadCategoryAudios: 'audio',
  downloadCategoryArchives: 'archive',
  downloadCategoryDocuments: 'document',
  downloadCategoryExecutables: 'executable',
  downloadCategoryOther: 'other'
}

/* Profil ayarları dışında tutulan, cihaza özel ilk kurulum durumu.
   Senkron paketindeki KEYS listesine girmediği için başka cihaza taşınmaz. */
const DEFAULT_STATE = { setupCompleted: false }

module.exports = { Store, DEFAULT_SETTINGS, DEFAULT_STATE }
