'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'downloads.js'), 'utf8')
const checks = [
  /session\.on\('will-download'/,
  /function uniquePath/,
  /retry\(id\) \{/,
  /isExecutableFile/,
  /setSavePath/
]
for (const pattern of checks) {
  assert.match(source, pattern)
}
console.log('İndirme yöneticisi sözleşme testi: geçti')
