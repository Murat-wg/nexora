'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'native-messaging.js'), 'utf8')
const checks = [
  /class NativeMessagingManager/,
  /validate\(manifest, hostPath\)/,
  /isDangerousHostPath/,
  /isHostSigned/,
  /registerInRegistry/,
  /requireSignedNativeHosts/
]
for (const pattern of checks) {
  assert.match(source, pattern)
}
console.log('Native messaging sözleşme testi: geçti')
