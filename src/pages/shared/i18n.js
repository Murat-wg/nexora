/* Nexora internal pages: lightweight Turkish/English strings.
 * Classic browser script (no modules, no fetch). The same dictionary is also
 * exported via CommonJS so src/main/i18n.js can use it from the main process.
 */
;(function () {
  'use strict'

  /* Inlined copy of strings.json so file:// renderer documents work without XHR. */
  const dictionary = {
    tr: {
      newtab: 'Yeni sekme',
      settings: 'Ayarlar',
      history: 'Geçmiş',
      bookmarks: 'Yer imleri',
      downloads: 'İndirmeler',
      extensions: 'Eklentiler',
      store: 'Eklenti mağazası',
      archives: 'Arşivler',
      adblock: 'Reklam engelleyici',
      ai: 'AI Asistanı',
      sync: 'Bulut senkronizasyonu',
      apps: 'PWA uygulamaları',
      devtools: 'Geliştirici araçları',
      processes: 'Çoklu işlem ve güvenlik',
      about: 'Nexora hakkında',
      error: 'Sayfa yüklenemedi',
      file: 'Dosya',
      profiles: 'Profiller',
      import: 'İçe aktar',
      passwords: 'Şifreler',
      permissions: 'İzinler',
      sessions: 'Oturumlar',
      translate: 'Çevir',
      shortcuts: 'Kısayollar',
      save: 'Kaydet',
      cancel: 'İptal',
      add: 'Ekle',
      remove: 'Kaldır',
      open: 'Aç',
      close: 'Kapat',
      enable: 'Etkinleştir',
      disable: 'Devre dışı bırak',
      refresh: 'Yenile',
      search: 'Ara',
      clear: 'Temizle',
      export: 'Dışa aktar',
      install: 'Yükle',
      update: 'Güncelle',
      reveal: 'Klasörde göster',
      copy: 'Kopyala',
      yes: 'Evet',
      no: 'Hayır',
      enabled: 'Etkin',
      disabled: 'Devre dışı',
      loading: 'Yükleniyor…',
      empty: 'Boş',
      completed: 'Tamamlandı',
      failed: 'Başarısız',
      theme: 'Tema',
      searchEngine: 'Arama motoru',
      startup: 'Açılış sayfası',
      suggestions: 'Arama önerileri',
      security: 'Güvenlik',
      privacy: 'Gizlilik',
      language: 'Dil',
      webSecurity: 'Web güvenliği',
      adBlock: 'Reklam engelleyici',
      webgpu: 'WebGPU',
      siteIsolation: 'Site izolasyonu',
      hardwareAcceleration: 'Donanım hızlandırma',
      passwordManager: 'Şifre yöneticisi',
      pwaSuggestions: 'PWA önerileri',
      newTab: 'Yeni sekme',
      newWindow: 'Yeni pencere',
      incognito: 'Gizli pencere',
      print: 'Yazdır',
      printPreview: 'Yazdırma önizlemesi',
      readerMode: 'Okuyucu modu',
      workspaces: 'Çalışma alanları',
      quit: 'Çıkış',
      'profiles.title': 'Profiller',
      'profiles.desc': 'Farklı profillerle ayrı gezme geçmişini, yer imlerini ve ayarlarını yönet.',
      baslangic: 'Hoş geldiniz',
      'setup.title': 'Tek adımda geçiş',
      'setup.desc': "Oturumunu, yer imlerini ve site tercihlerini tek onayla Nexora'ya taşı.",
      'import.title': 'İçe aktarma',
      'import.desc': 'Tarayıcı verilerini bir dosyadan veya başka bir tarayıcıdan içe aktar.',
      'passwords.title': 'Şifreler',
      'passwords.desc': 'Kayıtlı şifrelerini görüntüle, düzenle ve güvenle yönet.',
      'permissions.title': 'İzinler',
      'permissions.desc': 'Sitelerin kamera, mikrofon, bildirim ve diğer kaynaklara erişimini yönet.',
      'sessions.title': 'Oturumlar',
      'sessions.desc': 'Kaydedilmiş oturumlarına göz at ve kaldığın yerden devam et.',
      'translate.title': 'Çeviri',
      'translate.desc': 'Sayfaları çevir ve çeviri tercihlerini yönet.',
      'shortcuts.title': 'Kısayollar',
      'shortcuts.desc': 'Klavye kısayollarını görüntüle ve özelleştir.'
    },
    en: {
      newtab: 'New tab',
      settings: 'Settings',
      history: 'History',
      bookmarks: 'Bookmarks',
      downloads: 'Downloads',
      extensions: 'Extensions',
      store: 'Extension store',
      archives: 'Archives',
      adblock: 'Ad blocker',
      ai: 'AI Assistant',
      sync: 'Cloud sync',
      apps: 'PWA apps',
      devtools: 'Developer tools',
      processes: 'Processes and security',
      about: 'About Nexora',
      error: 'Page could not be loaded',
      file: 'File',
      profiles: 'Profiles',
      import: 'Import',
      passwords: 'Passwords',
      permissions: 'Permissions',
      sessions: 'Sessions',
      translate: 'Translate',
      shortcuts: 'Shortcuts',
      save: 'Save',
      cancel: 'Cancel',
      add: 'Add',
      remove: 'Remove',
      open: 'Open',
      close: 'Close',
      enable: 'Enable',
      disable: 'Disable',
      refresh: 'Refresh',
      search: 'Search',
      clear: 'Clear',
      export: 'Export',
      install: 'Install',
      update: 'Update',
      reveal: 'Show in folder',
      copy: 'Copy',
      yes: 'Yes',
      no: 'No',
      enabled: 'Enabled',
      disabled: 'Disabled',
      loading: 'Loading…',
      empty: 'Empty',
      completed: 'Completed',
      failed: 'Failed',
      theme: 'Theme',
      searchEngine: 'Search engine',
      startup: 'Startup page',
      suggestions: 'Search suggestions',
      security: 'Security',
      privacy: 'Privacy',
      language: 'Language',
      webSecurity: 'Web security',
      adBlock: 'Ad blocker',
      webgpu: 'WebGPU',
      siteIsolation: 'Site isolation',
      hardwareAcceleration: 'Hardware acceleration',
      passwordManager: 'Password manager',
      pwaSuggestions: 'PWA suggestions',
      newTab: 'New tab',
      newWindow: 'New window',
      incognito: 'Incognito window',
      print: 'Print',
      printPreview: 'Print preview',
      readerMode: 'Reader mode',
      workspaces: 'Workspaces',
      quit: 'Quit',
      'profiles.title': 'Profiles',
      'profiles.desc': 'Manage separate browsing history, bookmarks, and settings with different profiles.',
      baslangic: 'Welcome',
      'setup.title': 'One-step migration',
      'setup.desc': 'Bring your session, bookmarks, and site preferences to Nexora with one confirmation.',
      'import.title': 'Import',
      'import.desc': 'Import browser data from a file or another browser.',
      'passwords.title': 'Passwords',
      'passwords.desc': 'View, edit, and securely manage your saved passwords.',
      'permissions.title': 'Permissions',
      'permissions.desc': 'Manage which sites can access your camera, microphone, notifications, and other resources.',
      'sessions.title': 'Sessions',
      'sessions.desc': 'Browse your saved sessions and pick up where you left off.',
      'translate.title': 'Translation',
      'translate.desc': 'Translate pages and manage your translation preferences.',
      'shortcuts.title': 'Shortcuts',
      'shortcuts.desc': 'View and customize keyboard shortcuts.'
    }
  }

  const ATTRS = ['title', 'placeholder', 'aria-label', 'alt']
  const SKIP_TAGS = /^(SCRIPT|STYLE|CODE|PRE)$/
  const reverseCache = Object.create(null)
  let currentLanguage = 'tr'

  function normalize(lang) {
    const value = String(lang == null ? currentLanguage : lang).toLowerCase()
    return value === 'en' || value.indexOf('en-') === 0 ? 'en' : 'tr'
  }

  function setLanguage(lang) {
    currentLanguage = normalize(lang)
    return currentLanguage
  }

  function language() {
    return currentLanguage
  }

  function t(key, fallback) {
    const active = dictionary[currentLanguage] || dictionary.tr
    return active[key] || dictionary.tr[key] || fallback || key
  }

  function addMapping(map, from, to) {
    if (!map.has(from)) map.set(from, to)
  }

  /* Turkish source text -> English text, used by apply(). Also covers the
   * "Kaydet…" style variants commonly used for busy button labels. */
  function reverseMap(lang) {
    if (reverseCache[lang]) return reverseCache[lang]
    const map = new Map()
    const target = dictionary[lang] || dictionary.tr
    Object.keys(dictionary.tr).forEach((key) => {
      const from = dictionary.tr[key]
      const to = target[key] || from
      if (!from || from === to) return
      addMapping(map, from, to)
      if (!/[…]$/.test(from)) addMapping(map, from + '…', to + '…')
    })
    reverseCache[lang] = map
    return map
  }

  const WRAPPED = /^(\s*)([\s\S]*?)(\s*)$/

  function translatedValue(raw, map) {
    const match = WRAPPED.exec(raw == null ? '' : String(raw))
    if (!match || !match[2]) return null
    const replacement = map.get(match[2])
    if (replacement === undefined) return null
    return match[1] + replacement + match[3]
  }

  function isSkippedElement(el) {
    return !!(
      el &&
      el.nodeType === 1 &&
      (SKIP_TAGS.test(String(el.tagName).toUpperCase()) ||
        (typeof el.hasAttribute === 'function' && el.hasAttribute('data-no-i18n')))
    )
  }

  function hasSkippedAncestor(node) {
    let parent = node && node.parentNode
    while (parent) {
      if (isSkippedElement(parent)) return true
      parent = parent.parentNode
    }
    return false
  }

  /* Walk text nodes and the translatable attributes of elements. Whole
   * subtrees under script/style/code/pre or data-no-i18n are left untouched. */
  function apply(root, lang) {
    if (root == null) {
      if (typeof document === 'undefined') return
      root = document
    }
    if (lang !== undefined) setLanguage(lang)
    const active = normalize(lang === undefined ? currentLanguage : lang)
    if (active === 'tr') return
    if (!root || (!root.firstChild && typeof root.getAttribute !== 'function')) return

    const map = reverseMap(active)

    function visit(node) {
      if (!node) return
      if (node.nodeType === 3) {
        if (!hasSkippedAncestor(node)) {
          const next = translatedValue(node.nodeValue, map)
          if (next !== null) node.nodeValue = next
        }
        return
      }
      if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return
      if (node.nodeType === 1) {
        if (isSkippedElement(node)) return
        for (let i = 0; i < ATTRS.length; i++) {
          const attr = ATTRS[i]
          if (!node.hasAttribute(attr)) continue
          const next = translatedValue(node.getAttribute(attr), map)
          if (next !== null) node.setAttribute(attr, next)
        }
      }
      for (let child = node.firstChild; child; child = child.nextSibling) visit(child)
    }

    visit(root)
  }

  const api = { setLanguage, language, t, apply, dictionary }

  if (typeof window !== 'undefined') window.NexoraI18n = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
