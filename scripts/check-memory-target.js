'use strict'

/* Sekme başına renderer belleği hedefini tekrarlı ölçümle doğrular.
   compare-browsers.js'i yalnızca Nexora için, doküman yazmadan çalıştırır;
   sonucu artifacts/performance/memory-target.json ve (varsa) GitHub step
   summary olarak kaydeder.

   Kullanım:
     node scripts/check-memory-target.js
     NEXORA_COMPARE_WORKLOAD_RUNS=7 node scripts/check-memory-target.js
*/

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const artifact = path.join(root, 'artifacts', 'performance', 'memory-target.json')

function appendSummary(status, stability) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return
  try {
    const lines = [
      '### Bellek hedefi doğrulaması',
      '',
      `- Durum: **${status}**`,
      `- Karar ölçütü: ≤ ${stability ? stability.targetMiB : '?'} MiB/sekme özel bayt (commit) · tolerans ±${stability ? stability.toleranceMiB : '?'} MiB`,
      stability ? `- Özel bayt: **${stability.medianMiB} MiB** medyan · aralık ${stability.minMiB}–${stability.maxMiB} MiB · yayılım ${stability.spreadMiB} MiB` : null,
      stability ? `- Tekrarlar: ${stability.runsWithinTarget}/${stability.runs} hedef altında · ${stability.runsWithinTolerance}/${stability.runs} tolerans bandında` : null,
      stability && stability.workingSet ? `- Çalışma kümesi artışı (bilgi): ${stability.workingSet.medianMiB} MiB medyan · aralık ${stability.workingSet.minMiB}–${stability.workingSet.maxMiB} MiB` : null,
      stability ? `- Karar: **${stability.verdict}**` : '- Karar: **ölçüm yapılamadı**',
      '',
      'Ham veri: `artifacts/performance/memory-target.json`',
      '',
      ''
    ]
    fs.appendFileSync(summaryPath, lines.filter((line) => line !== null).join('\n'))
  } catch { /* summary yazılamazsa doğrulama sonucunu etkilemez */ }
}

function fail(message, stability) {
  console.error(`::error::${message}`)
  appendSummary('FAIL', stability)
  process.exit(1)
}

const env = {
  ...process.env,
  NEXORA_COMPARE_BROWSERS: 'nexora',
  NEXORA_COMPARE_STARTUP_RUNS: process.env.NEXORA_COMPARE_STARTUP_RUNS || '1',
  NEXORA_COMPARE_WORKLOAD_RUNS: process.env.NEXORA_COMPARE_WORKLOAD_RUNS || '5',
  NEXORA_COMPARE_NO_DOCS: '1'
}

const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'compare-browsers.js')], {
  cwd: root,
  env,
  encoding: 'utf8',
  stdio: 'inherit'
})
if (result.error) fail(`Bellek ölçümü başlatılamadı: ${result.error.message}`, null)
if (result.status !== 0) fail(`Bellek ölçümü çıkış kodu ${result.status}`, null)

let report
try {
  report = JSON.parse(fs.readFileSync(artifact, 'utf8'))
} catch (error) {
  fail(`Bellek raporu okunamadı: ${error.message}`, null)
}
const stability = report && report.stability
if (!stability) fail('Bellek raporunda kararlılık verisi yok', null)

console.log(`Bellek hedefi (özel bayt): ${stability.verdict} — medyan ${stability.medianMiB} MiB, aralık ${stability.minMiB}–${stability.maxMiB} MiB (${stability.runs} tekrar)`)
if (stability.workingSet) {
  const ws = stability.workingSet
  console.log(`Çalışma kümesi artışı (bilgi): medyan ${ws.medianMiB} MiB, aralık ${ws.minMiB}–${ws.maxMiB} MiB`)
}
if (stability.verdict !== 'hedef kararlı') {
  fail(`Bellek hedefi kararlı değil: özel bayt medyanı ${stability.medianMiB} MiB, en kötü ${stability.maxMiB} MiB`, stability)
}
appendSummary('PASS', stability)
console.log('PASS — sekme başına renderer özel baytı hedefi kararlı')
