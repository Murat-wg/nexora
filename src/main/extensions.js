'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { app, dialog, net, session, shell } = require('electron')

const { extractCRX, extractZipFile, isCRX } = require('./crx')
const { parseUpdateManifest, safeUpdateURL } = require('./extension-update')

const STORE_SOURCE = 'nexora-store'
const STORE_ROOT = path.join(__dirname, '..', 'store')
const CATALOG_FILE = path.join(STORE_ROOT, 'catalog.json')
const RESERVED_META_KEYS = new Set([
  'id', 'name', 'version', 'path', 'added', 'enabled', 'error',
  'source', 'storeId', 'grantedPermissions', 'updateUrl'
])

/** Basit semver benzeri karşılaştırma: uzaktaki sürüm yerelkinden yeni mi? */
function isNewerVersion(remote, current) {
  const parts = (value) => String(value || '').split('.').map((part) => {
    const number = parseInt(part, 10)
    return Number.isFinite(number) ? number : 0
  })
  const a = parts(remote)
  const b = parts(current)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const left = a[i] || 0
    const right = b[i] || 0
    if (left > right) return true
    if (left < right) return false
  }
  return false
}

function safeCatalogURL(raw) {
  let url
  try {
    url = new URL(String(raw == null ? '' : raw).trim())
  } catch {
    return null
  }
  if (url.username || url.password) return null
  if (url.protocol === 'https:') return url.href
  if (url.protocol === 'http:') {
    const host = url.hostname.toLowerCase()
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return url.href
  }
  return null
}

function storeExtensionsRoot() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'store', 'extensions')
  }
  return path.join(STORE_ROOT, 'extensions')
}

/**
 * Sıkıştırılmamış (unpacked) eklentileri yönetir. Eklentiler yalnızca kalıcı
 * oturumda yüklenir; gizli pencerelerde eklenti çalışmaz.
 */
class ExtensionManager {
  constructor(store, opts = {}) {
    this.store = store
    this.extensionsRoot = opts.extensionsRoot || path.join(app.getPath('userData'), 'Extensions')
    fs.mkdirSync(this.extensionsRoot, { recursive: true })
    this.session = session.fromPartition(opts.sessionPartition || 'persist:nexora')
    this.errorById = new Map()
    this.disabled = new Set(Array.isArray(store.get('disabledExtensions')) ? store.get('disabledExtensions') : [])
    /* Electron 33'te getLoadedExtensions yok; durumu olaylarla izliyoruz. */
    this.loadedById = new Map()
    this.session.on('extension-loaded', (_event, ext) => this.loadedById.set(ext.id, ext))
    this.session.on('extension-unloaded', (_event, ext) => this.loadedById.delete(ext.id))
  }

  persistDisabled() {
    this.store.set('disabledExtensions', [...this.disabled])
  }

  stored() {
    const list = this.store.get('extensions', [])
    return Array.isArray(list) ? list : []
  }

  persist(list) {
    this.store.set('extensions', list)
  }

  manifestAt(dir) {
    const file = path.join(dir, 'manifest.json')
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!data.name || !data.version) throw new Error('manifest.json eksik alanlar içeriyor')
    if (data.manifest_version !== 2 && data.manifest_version !== 3) {
      throw new Error('Desteklenmeyen manifest sürümü')
    }
    return data
  }

  loaded() {
    return [...this.loadedById.values()]
  }

  /* chrome.runtime.getManifest / getURL / getTheme / getBackground eşdeğeri. */
  getManifest(id) {
    const key = String(id || '')
    const item = this.stored().find((row) => row.id === key || row.storeId === key)
    if (!item) return { ok: false, error: 'Eklenti bulunamadı' }
    try {
      const manifest = this.manifestAt(item.path)
      const loaded = this.loaded().find((ext) => ext.id === item.id)
      return {
        ok: true,
        id: item.id,
        name: manifest.name,
        version: manifest.version,
        manifest,
        enabled: !!(loaded && item.enabled !== false) && !this.disabled.has(item.id)
      }
    } catch (err) {
      return { ok: false, error: err.message || String(err) }
    }
  }

  getURL(id, relPath) {
    const key = String(id || '')
    const item = this.stored().find((row) => row.id === key || row.storeId === key)
    if (!item) return { ok: false, error: 'Eklenti bulunamadı' }
    const clean = String(relPath || '').replace(/^\/+/, '')
    const url = `chrome-extension://${item.id}/${clean ? clean.replace(/^\/+/, '') : ''}`
    return { ok: true, id: item.id, url, path: item.path }
  }

  getTheme(id) {
    const found = this.getManifest(id)
    if (!found.ok) return found
    const manifest = found.manifest || {}
    const theme = manifest.theme || {}
    const colors = theme.colors || {}
    const merged = {
      background_color: colors.background_color || null,
      theme_color: colors.theme_color || null,
      icon_url: colors.icon_url || null
    }
    const colorsOut = {}
    if (merged.background_color) colorsOut.backgroundColor = merged.background_color
    if (merged.theme_color) colorsOut.themeColor = merged.theme_color
    if (merged.icon_url) colorsOut.iconUrl = merged.icon_url
    const themeOut = { name: theme.name || null, colors: colorsOut }
    if (typeof theme.id === 'string' && theme.id) themeOut.id = theme.id
    if (typeof theme.author === 'string' && theme.author) themeOut.author = theme.author
    if (theme.fallback_url) themeOut.fallbackUrl = theme.fallback_url
    return {
      ok: true,
      id: found.id,
      name: found.name,
      version: found.version,
      theme: themeOut
    }
  }

  getBackground(id) {
    const found = this.getManifest(id)
    if (!found.ok) return found
    const manifest = found.manifest || {}
    const background = manifest.background || {}
    const scripts = Array.isArray(background.scripts) ? background.scripts : []
    const serviceWorker = background.service_worker || null
    const type = serviceWorker ? 'service-worker' : (scripts.length ? 'scripts' : null)
    const backgroundOut = { type, serviceWorker, scripts }
    if (typeof background.strict_min_version === 'string') backgroundOut.strictMinVersion = background.strict_min_version
    if (typeof background.type === 'string') backgroundOut.type = background.type
    if (typeof background.page !== 'string') backgroundOut.page = background.page || null
    return {
      ok: true,
      id: found.id,
      name: found.name,
      version: found.version,
      background: backgroundOut
    }
  }

  list() {
    const loaded = new Map(this.loaded().map((ext) => [ext.id, ext]))
    const rows = []
    for (const item of this.stored()) {
      const ext = loaded.get(item.id)
      let name = item.name
      let version = item.version
      let description = ''
      if (!name || !version) {
        try {
          const manifest = this.manifestAt(item.path)
          name = name || manifest.name
          version = version || manifest.version
          description = manifest.description || ''
        } catch {
          /* yol artık yok */
        }
      }
      rows.push({
        id: item.id,
        name: name || path.basename(item.path),
        version: version || '-',
        description: ext ? ext.manifest?.description || description : description,
        path: item.path,
        source: item.source || null,
        storeId: item.storeId || null,
        grantedPermissions: Array.isArray(item.grantedPermissions) ? item.grantedPermissions : [],
        updateUrl: item.updateUrl || null,
        enabled: !!ext,
        error: ext || this.disabled.has(item.id) ? null : this.errorById.get(item.id) || 'Eklenti yüklü değil'
      })
    }
    return rows
  }

  async load(dir, meta = {}) {
    const manifest = this.manifestAt(dir)
    const previous = this.stored().find((item) => item.path === dir)
    if (previous && this.loaded().some((ext) => ext.id === previous.id)) {
      throw new Error('Bu eklenti zaten yüklü')
    }
    const ext = await this.session.loadExtension(dir, { allowFileAccess: true })
    this.loadedById.set(ext.id, ext)
    const list = this.stored().filter((item) => item.path !== dir && item.id !== ext.id)
    /* Bilinmeyen meta alanlarını koru; kritik kayıt alanlarının üstüne yazma. */
    const extra = {}
    for (const item of [previous || {}, meta || {}]) {
      for (const [key, value] of Object.entries(item)) {
        if (RESERVED_META_KEYS.has(key) || value === undefined) continue
        extra[key] = value
      }
    }
    list.push({
      ...extra,
      id: ext.id,
      name: manifest.name,
      version: manifest.version,
      path: dir,
      added: previous ? previous.added : Date.now(),
      source: meta.source || (previous && previous.source) || null,
      storeId: meta.storeId || (previous && previous.storeId) || null,
      grantedPermissions: Array.isArray(meta.grantedPermissions)
        ? meta.grantedPermissions
        : (Array.isArray(previous && previous.grantedPermissions) ? previous.grantedPermissions : []),
      updateUrl: meta.updateUrl || (previous && previous.updateUrl) || null
    })
    this.persist(list)
    this.errorById.delete(ext.id)
    this.disabled.delete(ext.id)
    this.persistDisabled()
    return ext
  }

  /** Uzak HTTPS katalogdan veri çeker ve önbelleğe alır. */
  async refreshCatalog() {
    const url = safeCatalogURL((this.store.get('settings') || {}).extensionCatalogUrl)
    if (!url) return this.catalog()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const response = await net.fetch(url, { signal: controller.signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const text = await response.text()
      if (text.length > 5 * 1024 * 1024) throw new Error('Katalog çok büyük')
      const data = JSON.parse(text)
      if (!data || typeof data !== 'object' || !Array.isArray(data.items)) {
        throw new Error('Geçersiz katalog biçimi')
      }
      for (const item of data.items) {
        if (item && (item.url || item.updateUrl)) {
          const candidate = safeCatalogURL(item.url || item.updateUrl)
          if (!candidate) throw new Error('Katalogda güvensiz adres var')
        }
      }
      const catalog = this.decorateCatalog(data)
      this.store.set('extensionCatalogCache', { url, fetchedAt: Date.now(), catalog })
      return catalog
    } catch (err) {
      console.error('[nexora] uzak eklenti kataloğu okunamadı:', err.message || err)
      return this.catalog()
    } finally {
      clearTimeout(timer)
    }
  }

  decorateCatalog(data) {
    const installed = new Map(
      this.stored()
        .filter((item) => item.source === STORE_SOURCE && item.storeId)
        .map((item) => [item.storeId, item.id])
    )
    return {
      name: data.name || 'Nexora Eklenti Mağazası',
      version: data.version || '1.0.0',
      updated: data.updated || '',
      source: data.source || '',
      items: (data.items || []).map((item) => ({
        ...item,
        installed: installed.has(item.id),
        installedId: installed.get(item.id) || null
      }))
    }
  }

  catalog() {
    const url = safeCatalogURL((this.store.get('settings') || {}).extensionCatalogUrl)
    const cache = this.store.get('extensionCatalogCache')
    if (url && cache && cache.url === url && cache.catalog) {
      return this.decorateCatalog(cache.catalog)
    }
    let data
    try {
      data = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'))
    } catch (err) {
      console.error('[nexora] eklenti kataloğu okunamadı:', err.message)
      return { name: 'Nexora Eklenti Mağazası', version: '1.0.0', updated: '', source: '', items: [] }
    }
    return this.decorateCatalog(data)
  }

  async installStore(id) {
    const item = this.catalog().items.find((entry) => entry.id === id)
    if (!item) return { error: 'Eklenti mağazada bulunamadı', items: this.list(), catalog: this.catalog() }

    /* Uzak katalog öğesi: CRX/ZIP dosyasını güvenli biçimde indirip kur. */
    const remoteUrl = safeCatalogURL(item.url)
    if (remoteUrl) {
      let tempFile = null
      try {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 30000)
        let buffer
        try {
          const response = await net.fetch(remoteUrl, { signal: controller.signal })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          buffer = Buffer.from(await response.arrayBuffer())
        } finally {
          clearTimeout(timer)
        }
        const ext = path.extname(new URL(remoteUrl).pathname).toLowerCase()
        const suffix = ext === '.zip' ? '.zip' : '.crx'
        tempFile = path.join(this.extensionsRoot, `store-${Date.now().toString(36)}${suffix}`)
        fs.writeFileSync(tempFile, buffer)
        const result = await this.installFromFile(tempFile)
        if (!result.ok) return { error: result.error || 'Eklenti yüklenemedi', items: this.list(), catalog: this.catalog() }
        const installed = this.stored().find((row) => row.path && row.path.includes(path.basename(tempFile, suffix)))
        if (installed) {
          const list = this.stored().map((row) => row.id === installed.id ? { ...row, source: STORE_SOURCE, storeId: id, updateUrl: item.updateUrl || item.url || null } : row)
          this.persist(list)
        }
        return { ok: true, items: this.list(), catalog: this.catalog() }
      } catch (err) {
        return { error: err.message || String(err), items: this.list(), catalog: this.catalog() }
      } finally {
        if (tempFile) { try { fs.rmSync(tempFile, { force: true }) } catch { /* yoksay */ } }
      }
    }

    const dir = path.join(storeExtensionsRoot(), item.path || id)
    const existing = this.stored().find((row) => row.path === dir)
    if (existing) {
      if (this.disabled.has(existing.id)) await this.setEnabled(existing.id, true)
      return { ok: true, already: true, items: this.list(), catalog: this.catalog() }
    }
    try {
      await this.load(dir, { source: STORE_SOURCE, storeId: id, updateUrl: item.updateUrl || null })
      return { ok: true, items: this.list(), catalog: this.catalog() }
    } catch (err) {
      return { error: err.message || String(err), items: this.list(), catalog: this.catalog() }
    }
  }

  async removeStore(id) {
    const item = this.catalog().items.find((entry) => entry.id === id)
    const installedId = item && item.installedId
    if (installedId) await this.remove(installedId)
    return { ok: true, items: this.list(), catalog: this.catalog() }
  }

  /** .crx/.zip dosyasını güvenli biçimde ayıklar, izin sorar ve yükler. */
  async installFromFile(filePath) {
    let dir = null
    try {
      const source = path.resolve(String(filePath || ''))
      const lower = source.toLowerCase()
      const crx = lower.endsWith('.crx') || (!lower.endsWith('.zip') && isCRX(source))
      if (!lower.endsWith('.crx') && !lower.endsWith('.zip') && !crx) {
        return { ok: false, error: 'Yalnızca .crx veya .zip eklenti dosyaları desteklenir' }
      }
      const base = path.basename(source, path.extname(source))
      const safeId = base.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'extension'
      let stamp = Date.now()
      let target = path.join(this.extensionsRoot, `${safeId}-${stamp.toString(36)}`)
      while (fs.existsSync(target)) {
        stamp += 1
        target = path.join(this.extensionsRoot, `${safeId}-${stamp.toString(36)}`)
      }
      dir = target
      if (crx) await extractCRX(source, dir)
      else await extractZipFile(source, dir)
      const manifest = this.manifestAt(dir)

      const permissions = Array.isArray(manifest.permissions)
        ? manifest.permissions.filter((item) => typeof item === 'string') : []
      const hosts = Array.isArray(manifest.host_permissions)
        ? manifest.host_permissions.filter((item) => typeof item === 'string') : []
      const details = []
      if (permissions.length) details.push(`İzinler:\n${permissions.map((item) => `- ${item}`).join('\n')}`)
      if (hosts.length) details.push(`Site erişimi:\n${hosts.map((item) => `- ${item}`).join('\n')}`)
      if (!details.length) details.push('Özel izin yok')
      const { response } = await dialog.showMessageBox({
        type: 'question',
        title: 'Eklenti izinleri',
        message: `${manifest.name} şu izinleri istiyor:\n${details.join('\n\n')}`,
        buttons: ['Yükle', 'Vazgeç'],
        defaultId: 1,
        cancelId: 1
      })
      if (response !== 0) {
        fs.rmSync(dir, { recursive: true, force: true })
        dir = null
        return { ok: false, cancelled: true }
      }

      /* Aynı eklentinin eski kaydı varsa önce kaldır. */
      for (const item of this.stored()) {
        if (item.name === manifest.name && item.version === manifest.version) await this.remove(item.id)
      }
      const ext = await this.load(dir, {
        source: 'crx',
        grantedPermissions: [...permissions, ...hosts],
        updateUrl: manifest.update_url || null,
        version: manifest.version
      })
      return { ok: true, id: ext.id, name: manifest.name, version: manifest.version, error: null }
    } catch (err) {
      if (dir) {
        try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* yoksay */ }
      }
      return { ok: false, error: err.message || String(err) }
    }
  }

  /** HTTPS güncelleme adreslerini ve mağaza kataloğunu kontrol eder. */
  async checkUpdates() {
    const results = []
    const seen = new Set()
    let catalogItems = []
    try {
      try {
        catalogItems = this.catalog().items
      } catch (err) {
        console.error('[nexora] eklenti güncelleme: katalog okunamadı', err.message || String(err))
      }
      for (const item of this.stored()) {
        const manifestUrl = safeUpdateURL(item.updateUrl)
        if (manifestUrl) {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 10000)
          try {
            const response = await net.fetch(manifestUrl, { signal: controller.signal })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const manifest = parseUpdateManifest(await response.text())
            if (!manifest) throw new Error('Geçersiz eklenti güncelleme bildirimi')
            const available = manifest.version
            if (isNewerVersion(available, item.version) && !seen.has(item.id)) {
              seen.add(item.id)
              results.push({
                id: item.id,
                name: item.name,
                current: item.version,
                available,
                updateUrl: manifest.url,
                manifestUrl,
                storeId: null
              })
            }
          } catch (err) {
            console.error('[nexora] eklenti güncelleme:', item.id, err.message || String(err))
          } finally {
            clearTimeout(timer)
          }
        }
        if (item.source === STORE_SOURCE && item.storeId && !seen.has(item.id)) {
          const catalogItem = catalogItems.find((entry) => entry.id === item.storeId)
          if (catalogItem && catalogItem.version && isNewerVersion(catalogItem.version, item.version)) {
            seen.add(item.id)
            results.push({
              id: item.id,
              name: item.name,
              current: item.version,
              available: catalogItem.version,
              updateUrl: item.updateUrl || null,
              storeId: item.storeId
            })
          }
        }
      }
    } catch (err) {
      console.error('[nexora] eklenti güncelleme:', err.message || String(err))
    }
    return results
  }

  /** Sessiz ve güvenli eklenti güncellemesi: HTTPS güncellemeleri denetler,
     izin değişmeyenleri otomatik kurar; izin değişenleri onay için bekletir. */
  async autoUpdateExtensions() {
    const settings = this.store.get('settings') || {}
    if (settings.extensionAutoUpdate === false) {
      return { checked: 0, updated: 0, pending: [] }
    }
    const updates = await this.checkUpdates()
    const pending = []
    let updated = 0
    for (const update of updates) {
      try {
        const result = update.storeId
          ? await this.installStore(update.storeId)
          : await this.installUpdate(update.id)
        if (result && result.ok) {
          updated += 1
        } else {
          pending.push({
            ...update,
            error: result && result.error ? result.error : 'Güncelleme yüklenemedi',
            permissionsChanged: !!(result && result.permissionsChanged)
          })
        }
      } catch (err) {
        pending.push({ ...update, error: err.message || String(err) })
      }
    }
    try { this.store.set('pendingExtensionUpdates', pending) } catch { /* yoksay */ }
    return { checked: updates.length, updated, pending }
  }

  /** Güncelleme bildirimindeki CRX adresinden yeni sürümü kurar. */
  async installUpdate(id) {
    let temp = null
    try {
      const item = this.stored().find((row) => row.id === id)
      if (!item) return { ok: false, error: 'Eklenti bulunamadı' }
      if (item.source === STORE_SOURCE && item.storeId) {
        await this.remove(id)
        const result = await this.installStore(item.storeId)
        if (result.error) return { ok: false, error: result.error }
        return { ok: true, error: null }
      }
      const manifestUrl = safeUpdateURL(item.updateUrl)
      if (!manifestUrl) {
        return { ok: false, error: 'Güncelleme adresi güvensiz veya bulunamadı' }
      }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 15000)
      try {
        const response = await net.fetch(manifestUrl, { signal: controller.signal })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const raw = Buffer.from(await response.arrayBuffer())
        const manifest = parseUpdateManifest(raw.toString('utf8'))
        let buffer
        if (manifest) {
          /* Bildirim yalnızca sürüm ve CRX adresi taşır; ikinci istek gerekir. */
          const crxResponse = await net.fetch(manifest.url, { signal: controller.signal })
          if (!crxResponse.ok) throw new Error(`CRX HTTP ${crxResponse.status}`)
          buffer = Buffer.from(await crxResponse.arrayBuffer())
        } else if (raw.length > 4 && raw.toString('ascii', 0, 4) === 'Cr24') {
          /* Eski kayıtlar update_url'i doğrudan CRX olarak saklamış olabilir. */
          buffer = raw
        } else {
          throw new Error('Geçersiz eklenti güncelleme bildirimi')
        }
        temp = path.join(this.extensionsRoot, `update-${Date.now().toString(36)}.crx`)
        fs.writeFileSync(temp, buffer)
        /* Sessiz güncelleme güvenliği: yeni sürüm ek izin istiyorsa otomatik
           yüklenmez; kullanıcı onayı gerekir. */
        const inspectDir = path.join(this.extensionsRoot, `inspect-${Date.now().toString(36)}`)
        fs.mkdirSync(inspectDir, { recursive: true })
        try {
          if (crx) await extractCRX(temp, inspectDir)
          else await extractZipFile(temp, inspectDir)
          const newManifest = this.manifestAt(inspectDir)
          const requested = [
            ...(Array.isArray(newManifest.permissions) ? newManifest.permissions : []),
            ...(Array.isArray(newManifest.host_permissions) ? newManifest.host_permissions : [])
          ].filter((value) => typeof value === 'string').sort()
          const current = Array.isArray(item.grantedPermissions) ? [...item.grantedPermissions].sort() : []
          if (current.length && JSON.stringify(requested) !== JSON.stringify(current)) {
            return {
              ok: false,
              error: 'Yeni izinler onay gerektiriyor',
              permissionsChanged: true,
              requested
            }
          }
        } finally {
          try { fs.rmSync(inspectDir, { recursive: true, force: true }) } catch { /* yoksay */ }
        }
        const installed = await this.installFromFile(temp)
        if (!installed.ok) return { ok: false, error: installed.error || 'Güncelleme yüklenemedi' }
        await this.remove(id)
        return { ok: true, error: null }
      } finally {
        clearTimeout(timer)
        if (temp) {
          try { fs.rmSync(temp, { force: true }) } catch { /* yoksay */ }
        }
      }
    } catch (err) {
      return { ok: false, error: err.message || String(err) }
    }
  }

  async add(owner) {
    const { canceled, filePaths } = await dialog.showOpenDialog(owner || null, {
      title: 'Eklenti klasörünü seç',
      properties: ['openDirectory']
    })
    if (canceled || !filePaths.length) return { canceled: true, items: this.list() }
    const dir = path.resolve(filePaths[0])
    try {
      await this.load(dir)
      return { ok: true, items: this.list() }
    } catch (err) {
      return { error: err.message || String(err), items: this.list() }
    }
  }

  async remove(id) {
    try {
      await this.session.removeExtension(id)
    } catch {
      /* zaten kaldırılmış olabilir */
    }
    this.loadedById.delete(id)
    this.persist(this.stored().filter((row) => row.id !== id))
    this.errorById.delete(id)
    this.disabled.delete(id)
    this.persistDisabled()
    return this.list()
  }

  async disable(id) {
    try {
      await this.session.removeExtension(id)
    } catch {
      /* zaten kaldırılmış olabilir */
    }
    this.loadedById.delete(id)
    this.disabled.add(id)
    this.errorById.delete(id)
    this.persistDisabled()
    return this.list()
  }

  async reload(id) {
    const item = this.stored().find((row) => row.id === id)
    if (!item) return this.list()
    const keepDisabled = this.disabled.has(id)
    try {
      await this.session.removeExtension(id)
    } catch {
      /* yoksay */
    }
    try {
      await this.load(item.path)
      if (keepDisabled) await this.disable(id)
    } catch (err) {
      this.errorById.set(id, err.message || String(err))
    }
    return this.list()
  }

  async setEnabled(id, enabled) {
    if (enabled) {
      const item = this.stored().find((row) => row.id === id)
      if (!item) return this.list()
      try {
        await this.load(item.path)
      } catch (err) {
        this.errorById.set(id, err.message || String(err))
      }
    } else {
      await this.disable(id)
    }
    return this.list()
  }

  reveal(id) {
    const item = this.stored().find((row) => row.id === id)
    if (!item) return false
    shell.showItemInFolder(path.join(item.path, 'manifest.json'))
    return true
  }

  async restore() {
    for (const item of this.stored()) {
      if (this.disabled.has(item.id)) continue
      if (this.loaded().some((ext) => ext.id === item.id)) continue
      try {
        await this.load(item.path)
      } catch (err) {
        this.errorById.set(item.id, err.message || String(err))
        console.error('[nexora] eklenti yüklenemedi:', item.path, err.message)
      }
    }
  }
}

module.exports = { ExtensionManager }
