'use strict'
const assert = require('node:assert/strict')
const { isPrivateHost } = require('../src/main/http-safety')

const cases = [
  ['localhost', true],
  ['127.0.0.1', true],
  ['10.0.0.1', true],
  ['192.168.1.5', true],
  ['172.16.0.1', true],
  ['169.254.1.1', true],
  ['8.8.8.8', false],
  ['example.com', false],
  ['api.openai.com', false]
]

let count = 0
for (const [host, expected] of cases) {
  assert.equal(isPrivateHost(host), expected, host)
  count += 1
}
console.log(`HTTP güvenlik testi: ${count} kontrol geçti`)
