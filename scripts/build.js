'use strict'

/* electron-builder sarmalayıcısı: NEXORA_UPDATE_URL tanımlıysa gerçek HTTPS
   feed'ini geçici yapılandırmaya yazar. İmzalama electron-builder'a bırakılır
   (CSC_LINK / CSC_KEY_PASSWORD veya Windows sertifika deposu).

   Kullanım:
     node scripts/build.js --win --publish never
     node scripts/build.js --win --dir
*/

const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { applyFeedOverride, cleanup } = require('./feed-config')

const root = path.join(__dirname, '..')
const bin = path.join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
)
const args = process.argv.slice(2)
const env = { ...process.env }

const feedConfig = applyFeedOverride({ root, args, env })

/* C++ TCP eklentisi paketlemeden önce derlenir. Derleme başarısız olursa
   build-native.js sıfır koduyla çıkar ve uygulama JS `net` yedeğiyle paketlenir. */
const nativeBuild = spawnSync(process.execPath, [path.join(__dirname, 'build-native.js')], {
  cwd: root,
  env,
  stdio: 'inherit'
})
if (nativeBuild.status !== 0) {
  console.warn('[tcp] native derleme başarısız; JavaScript yedeğiyle devam ediliyor.')
}

if (!fs.existsSync(bin)) {
  console.error('electron-builder bulunamadı. Önce `npm install` çalıştırın.')
  cleanup(feedConfig)
  process.exit(1)
}

let status = 1
try {
  const run = spawnSync(bin, args, { cwd: root, env, stdio: 'inherit', shell: true })
  status = run.status === null ? 1 : run.status
} catch (err) {
  console.error('electron-builder başlatılamadı:', err.message)
} finally {
  cleanup(feedConfig)
}

process.exit(status)
