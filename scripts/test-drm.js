'use strict'

/* DRM / EME algılama ve sistem tarayıcısı açma denetimi.
 *   npm run test:drm
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('node:assert/strict')

const root = path.join(__dirname, '..')
const drm = require(path.join(root, 'src', 'main', 'drm'))

let count = 0
async function check(name, fn) {
  await fn()
  count += 1
  console.log('  ok  ', name)
}

function source(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

function fakeWc() {
  const wc = {
    css: [],
    js: [],
    removed: [],
    isDestroyed: () => false,
    insertCSS: async (css) => {
      wc.css.push(css)
      return `key-${wc.css.length}`
    },
    removeInsertedCSS: async (key) => {
      wc.removed.push(key)
    },
    executeJavaScript: async (code) => {
      wc.js.push(code)
      return true
    }
  }
  return wc
}

async function main() {
  console.log('DRM / EME denetimi')

  /* --- yerel CDM taraması --- */

  await check('widevineStatus boş kökte CDM bulamıyor', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-drm-'))
    try {
      const status = drm.widevineStatus([empty], 'win32')
      assert.equal(status.available, false)
      assert.equal(status.path, null)
    } finally {
      fs.rmSync(empty, { recursive: true, force: true })
    }
  })

  await check('widevineStatus kök dizinde CDM dosyasını buluyor', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-drm-'))
    try {
      fs.writeFileSync(path.join(dir, 'widevinecdm.dll'), 'fake')
      const status = drm.widevineStatus([dir], 'win32')
      assert.equal(status.available, true)
      assert.ok(status.path.endsWith('widevinecdm.dll'))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  await check('widevineStatus bir alt dizinde CDM dosyasını buluyor', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-drm-'))
    try {
      const sub = path.join(dir, 'WidevineCdm')
      fs.mkdirSync(sub)
      fs.writeFileSync(path.join(sub, 'widevinecdm.dll'), 'fake')
      const status = drm.widevineStatus([dir], 'win32')
      assert.equal(status.available, true)
      assert.ok(status.path.includes('WidevineCdm'))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  await check('widevineStatus platform dosya adını doğru seçiyor', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-drm-'))
    try {
      fs.writeFileSync(path.join(dir, 'libwidevinecdm.so'), 'fake')
      assert.equal(drm.widevineStatus([dir], 'linux').available, true)
      /* Windows taraması aynı dosyayı aramaz. */
      assert.equal(drm.widevineStatus([dir], 'win32').available, false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  /* --- anahtar sistemi sınıflandırması --- */

  await check('bilinen DRM anahtar sistemleri tanınıyor', () => {
    assert.equal(drm.isDrmKeySystem('com.widevine.alpha'), true)
    assert.equal(drm.isDrmKeySystem('com.microsoft.playready'), true)
    assert.equal(drm.isDrmKeySystem('com.apple.fps.1_0'), true)
    assert.equal(drm.isDrmKeySystem('COM.WIDEVINE.ALPHA'), true)
    assert.equal(drm.isDrmKeySystem('org.w3.clearkey'), false)
    assert.equal(drm.isDrmKeySystem(''), false)
    assert.equal(drm.isDrmKeySystem(null), false)
  })

  /* --- sayfa betikleri --- */

  await check('EME probu isteği yakalıyor ve bildiriyor', () => {
    const probe = drm.buildEmeProbeScript()
    assert.match(probe, /requestMediaKeySystemAccess/)
    assert.match(probe, /nexora\.emeProbe/)
    assert.match(probe, /nexoraWeb/)
    assert.match(probe, /\.report\(/)
    /* Ağ çağrısı içermez: bildirim yalnızca preload köprüsüyle yapılır. */
    assert.doesNotMatch(probe, /fetch\(|XMLHttpRequest|new WebSocket/)
  })

  await check('bilgi çubuğu Türkçe metin ve eylemler içeriyor', () => {
    const notice = drm.buildEmeNoticeScript({ url: 'https://a.test/x', keySystem: 'com.widevine.alpha' })
    assert.match(notice, /DRM \(Widevine\) gerektiriyor/)
    assert.match(notice, /Sistem tarayıcısında aç/)
    assert.match(notice, /nexoraDrmDismissed/)
    assert.match(notice, /openExternal/)
    assert.match(notice, /data-key-system/)
    assert.match(notice, /"https:\/\/a\.test\/x"/)
    assert.doesNotMatch(notice, /fetch\(|XMLHttpRequest/)
    assert.match(drm.EME_NOTICE_CSS, /#nexora-drm-notice/)
  })

  /* --- bildirim akışı --- */

  await check('bildirim yalnızca bir kez ve yalnızca http(s) sayfada gösteriliyor', async () => {
    const wc = fakeWc()
    assert.equal(await drm.notify(wc, 'nexora://newtab', 'com.widevine.alpha'), false)
    assert.equal(wc.css.length, 0)
    assert.equal(await drm.notify(wc, 'https://a.test/', 'com.widevine.alpha'), true)
    assert.equal(wc.css.length, 1)
    assert.equal(wc.js.length, 1)
    /* Aynı adres için tekrar gösterilmiyor. */
    assert.equal(await drm.notify(wc, 'https://a.test/', 'com.widevine.alpha'), false)
    assert.equal(wc.css.length, 1)
    /* Yeni adres için tekrar izin veriliyor; eski CSS anahtarı kaldırılıyor. */
    assert.equal(await drm.notify(wc, 'https://b.test/', 'com.playready'), true)
    assert.equal(wc.css.length, 2)
    assert.deepEqual(wc.removed, ['key-1'])
  })

  await check('çökmüş webContents üzerinde bildirim denenmiyor', async () => {
    const wc = { isDestroyed: () => true }
    assert.equal(await drm.notify(wc, 'https://a.test/', 'com.widevine.alpha'), false)
  })

  await check('dışa açma bilgi çubuğu olmadan ve sınırsız sayıda yapılamıyor', async () => {
    const wc = fakeWc()
    const url = 'https://a.test/movie'
    assert.equal(drm.canOpen(wc, url), false)
    await drm.notify(wc, url, 'com.widevine.alpha')
    assert.equal(drm.canOpen(wc, url), true)
    for (let i = 0; i < 3; i++) drm.noteOpen(wc, url)
    assert.equal(drm.canOpen(wc, url), false, 'üç açımdan sonra sınır')
    /* Farklı adres sınırı etkilemiyor. */
    assert.equal(drm.canOpen(wc, 'https://b.test/'), false, 'bildirilmemiş adres')
  })

  /* --- sistem tarayıcısı --- */

  await check('yalnızca http(s) adresleri dış tarayıcıda açılıyor', async () => {
    const result = await drm.openInSystemBrowser('nexora://settings', {
      openExternal: async () => {
        throw new Error('çağrımamalı')
      }
    })
    assert.equal(result.ok, false)
  })

  await check('varsayılan Nexora değilken shell.openExternal kullanılıyor', async () => {
    const opened = []
    const result = await drm.openInSystemBrowser('https://a.test/', {
      isDefault: false,
      openExternal: async (url) => opened.push(url)
    })
    assert.equal(result.ok, true)
    assert.deepEqual(opened, ['https://a.test/'])
  })

  await check('Nexora varsayılanken bilinen tarayıcı kurulumu doğrudan çalıştırılıyor', async () => {
    const spawned = []
    const result = await drm.openInSystemBrowser('https://a.test/', {
      isDefault: true,
      platform: 'win32',
      env: {},
      candidates: ['C:\\Browsers\\msedge.exe'],
      existsSync: () => true,
      spawn: (exe, args) => {
        spawned.push({ exe, args })
        return { unref() {} }
      },
      openExternal: async () => {
        throw new Error('openExternal çağrılmamalı')
      }
    })
    assert.equal(result.ok, true)
    assert.equal(result.browser, 'msedge.exe')
    assert.deepEqual(spawned, [{ exe: 'C:\\Browsers\\msedge.exe', args: ['https://a.test/'] }])
  })

  await check('kurulum bulunamazsa shell.openExternal\'a düşülüyor', async () => {
    const opened = []
    const result = await drm.openInSystemBrowser('https://a.test/', {
      isDefault: true,
      platform: 'win32',
      env: {},
      candidates: ['C:\\Yok\\msedge.exe'],
      existsSync: () => false,
      openExternal: async (url) => opened.push(url)
    })
    assert.equal(result.ok, true)
    assert.deepEqual(opened, ['https://a.test/'])
  })

  await check('openExternal hatası kullanıcıya döndürülüyor', async () => {
    const result = await drm.openInSystemBrowser('https://a.test/', {
      isDefault: false,
      openExternal: async () => {
        throw new Error('açılamadı')
      }
    })
    assert.equal(result.ok, false)
    assert.match(result.reason, /açılamadı/)
  })

  await check('aday tarayıcı listesi Windows\'ta msedge/chrome/firefox içeriyor', () => {
    const env = {
      'ProgramFiles(x86)': 'C:\\PF86',
      ProgramFiles: 'C:\\PF',
      LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local'
    }
    const list = drm.systemBrowserCandidates(env, 'win32')
    assert.ok(list.some((p) => p.endsWith('msedge.exe')))
    assert.ok(list.some((p) => p.endsWith('chrome.exe')))
    assert.ok(list.some((p) => p.endsWith('firefox.exe')))
    assert.deepEqual(drm.systemBrowserCandidates(env, 'linux'), [])
  })

  /* --- kaynak sözleşmeleri --- */

  const ipcSrc = source('src/main/ipc.js')
  const preloadSrc = source('src/preload/internal.js')
  const windowSrc = source('src/main/browser-window.js')
  const settingsSrc = source('src/pages/settings.js')
  const drmSrc = source('src/main/drm.js')

  await check('IPC handler\'ları origin doğrulaması yapıyor', () => {
    assert.match(ipcSrc, /ipcMain\.handle\('web:drm:report'/)
    assert.match(ipcSrc, /ipcMain\.handle\('web:drm:open-external'/)
    assert.match(ipcSrc, /ipcMain\.handle\('internal:drm:status'/)
    assert.match(ipcSrc, /requireInternal\(event\)\r?\n\s*return \{ widevine: drm\.widevineStatus\(\)/)
    /* web:drm:* handler'ları requireInternal değil senderOrigin kullanır. */
    const reportIdx = ipcSrc.indexOf("ipcMain.handle('web:drm:report'")
    const openIdx = ipcSrc.indexOf("ipcMain.handle('web:drm:open-external'")
    const slice = ipcSrc.slice(reportIdx, ipcSrc.indexOf('/* -------------------------- geliştirici araçları', reportIdx))
    assert.ok(slice.includes('senderOrigin(event)'), 'report senderOrigin kullanmalı')
    const openSlice = ipcSrc.slice(openIdx, ipcSrc.indexOf('/* -------------------------- geliştirici araçları', openIdx))
    assert.ok(openSlice.includes('senderOrigin(event)'), 'open-external senderOrigin kullanmalı')
    assert.ok(openSlice.includes('drm.canOpen'), 'open-external çubuk durumunu kontrol etmeli')
    assert.ok(openSlice.includes('defaultBrowserStatus'), 'varsayılan Nexora ise aday tarayıcı denenmeli')
  })

  await check('preload her iki dünyada da drm köprüsü sunuyor', () => {
    assert.match(preloadSrc, /drm: \{\s*status: \(\) => invoke\('internal:drm:status'\)/)
    assert.match(preloadSrc, /drm: \{\s*report: \(keySystem\) => invoke\('web:drm:report'/)
    assert.match(preloadSrc, /openExternal: \(url\) => invoke\('web:drm:open-external'/)
  })

  await check('sekme olayları EME probunu kuruyor', () => {
    assert.match(windowSrc, /drm\.installProbe\(wc, url\)/)
    assert.match(windowSrc, /drm\.installProbe\(wc, tab\.url\)/)
  })

  await check('ayarlar DRM durumunu gösteriyor', () => {
    assert.match(settingsSrc, /drmStatusText/)
    assert.match(settingsSrc, /id="drmStatus"/)
    assert.match(settingsSrc, /Widevine CDM yok/)
  })

  await check('drm.js ağ çağrısı yapmıyor', () => {
    assert.doesNotMatch(drmSrc, /fetch\(|XMLHttpRequest|require\('node:http|require\('https|net\.request/)
    /* Electron yalnızca gecikmeli olarak (openExternal) kullanılır. */
    assert.doesNotMatch(drmSrc, /^const .*require\('electron'\)/m)
  })

  console.log(`\nSONUÇ: PASS — ${count} kontrol geçti`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
