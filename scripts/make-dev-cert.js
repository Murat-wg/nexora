'use strict'

/* Yerel geliştirme için kendinden imzalı kod imzalama sertifikası üretir.
   Gerçek dağıtımda bu dosya kullanılmaz; ticari bir sertifika alınıp
   CSC_LINK / CSC_KEY_PASSWORD ile derlemeye verilir. */

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawnSync } = require('child_process')

const root = path.join(__dirname, '..')
const outDir = path.join(root, 'certs')
const metaPath = path.join(outDir, 'dev-cert.json')
const pfxPath = path.join(outDir, 'nexora-dev.pfx')
const cerPath = path.join(outDir, 'nexora-dev.cer')

fs.mkdirSync(outDir, { recursive: true })

const password = crypto.randomBytes(12).toString('base64url')
const subject = 'CN=Nexora Dev, O=Nexora, C=TR'

const script = `
$ErrorActionPreference = 'Stop'
$cert = New-SelfSignedCertificate \
  -Type CodeSigningCert \
  -Subject '${subject}' \
  -CertStoreLocation 'Cert:\\CurrentUser\\My' \
  -KeyExportPolicy Exportable \
  -KeyUsage DigitalSignature \
  -NotAfter (Get-Date).AddYears(2)
$pwd = ConvertTo-SecureString -String '${password}' -AsPlainText -Force
Export-PfxCertificate -Cert $cert -FilePath '${pfxPath.replace(/'/g, "''")}' -Password $pwd | Out-Null
Export-Certificate -Cert $cert -FilePath '${cerPath.replace(/'/g, "''")}' | Out-Null
"$($cert.Thumbprint)|$($cert.Subject)|$($cert.NotAfter.ToString('s'))"
`

const run = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
  encoding: 'utf8'
})

if (run.status !== 0) {
  console.error(run.stderr || run.stdout)
  process.exit(run.status || 1)
}

const [thumbprint, certSubject, notAfter] = String(run.stdout).trim().split('|')

const meta = {
  pfx: path.relative(root, pfxPath),
  password,
  thumbprint,
  subject: certSubject,
  notAfter,
  createdAt: new Date().toISOString(),
  note: 'Yalnızca yerel test içindir. Üretimde ticari kod imzalama sertifikası kullanın.'
}

fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8')

console.log('Sertifika oluşturuldu:')
console.log('  PFX      :', pfxPath)
console.log('  CER      :', cerPath, '(Root deposuna eklemek için)')
console.log('  Konu     :', certSubject)
console.log('  Bitiş    :', notAfter)
console.log('  Meta     :', metaPath)
