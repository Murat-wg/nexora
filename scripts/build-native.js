'use strict'

/*
 * C++ TCP eklentisini derler: native/tcp/build/Release/nexora_tcp.node
 *
 * N-API kullanıldığı için Node.js başlıklarıyla derlenen modül Electron'da
 * yeniden derleme gerektirmeden çalışır. Derleme başarısız olursa (ör. CI'da
 * Visual Studio yoksa) uygulama JavaScript `net` yedeğiyle çalışmaya devam
 * eder; `--strict` verilirse hata koda yansıtılır.
 */

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const project = path.join(root, 'native', 'tcp')
const binary = path.join(project, 'build', 'Release', 'nexora_tcp.node')
const strict = process.argv.includes('--strict')

function fail(message) {
  if (strict) {
    console.error(`[tcp] ${message}`)
    process.exit(1)
  }
  console.warn(`[tcp] ${message}`)
  console.warn('[tcp] C++ eklentisi atlandı; JavaScript net yedeği kullanılacak.')
  process.exit(0)
}

if (process.platform !== 'win32') {
  fail('C++ TCP katmanı yalnızca Windows (Winsock) hedefinde derlenir.')
}

if (process.env.NEXORA_SKIP_NATIVE === '1') {
  console.log('[tcp] NEXORA_SKIP_NATIVE=1; native derleme atlandı.')
  process.exit(0)
}

if (!fs.existsSync(path.join(project, 'binding.gyp'))) {
  fail('native/tcp/binding.gyp bulunamadı.')
}

function resolveNodeGyp() {
  try {
    return require.resolve('node-gyp/bin/node-gyp.js')
  } catch {
    /* devDependency yoksa npm'in paketlediği node-gyp'e düş */
  }
  const bundled = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'node_modules', 'node-gyp', 'bin', 'node-gyp.js')
  if (fs.existsSync(bundled)) return bundled
  return null
}

const gyp = resolveNodeGyp()
if (!gyp) fail('node-gyp bulunamadı. `npm install` çalıştırın.')

console.log('[tcp] C++ TCP eklentisi derleniyor…')
const result = spawnSync(process.execPath, [gyp, 'rebuild', '--arch=x64'], {
  cwd: project,
  stdio: 'inherit',
  env: process.env
})

if (result.status !== 0) {
  fail('node-gyp derlemesi başarısız oldu.')
}

if (!fs.existsSync(binary)) {
  fail('Derleme tamamlandı ancak nexora_tcp.node bulunamadı.')
}

console.log(`[tcp] hazır: ${path.relative(root, binary)}`)
