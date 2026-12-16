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

/* Sertifika, `Cert:` PowerShell sürücüsüne ve sertifika deposuna ihtiyaç
   duymadan .NET API'siyle üretilir. Böylece Windows Server imajlarında
   "Cannot find drive 'Cert'" hatası oluşmaz ve kullanıcı deposu kirlenmez. */
const script = `
$ErrorActionPreference = 'Stop'
$rsa = [System.Security.Cryptography.RSA]::Create(2048)
try {
  $req = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
    '${subject}',
    $rsa,
    [System.Security.Cryptography.HashAlgorithmName]::SHA256,
    [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $req.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $false))
  $req.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new([System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature, $false))
  $eku = [System.Security.Cryptography.OidCollection]::new()
  [void]$eku.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.3'))
  $req.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($eku, $false))
  $cert = $req.CreateSelfSigned([System.DateTimeOffset]::Now.AddDays(-1), [System.DateTimeOffset]::Now.AddYears(2))
  $pfx = $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, '${password}')
  [System.IO.File]::WriteAllBytes('${pfxPath.replace(/'/g, "''")}', $pfx)
  $cer = $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert)
  [System.IO.File]::WriteAllBytes('${cerPath.replace(/'/g, "''")}', $cer)
  "$($cert.Thumbprint)|$($cert.Subject)|$($cert.NotAfter.ToString('s'))"
} finally {
  $rsa.Dispose()
}
`

/* PowerShell 7 altından çağrıldığında 5.1, PS7 `PSModulePath` değerini miras
   alıp kendi modüllerini yükleyemez. Windows PowerShell modül dizini başa
   alınır; aksi halde `Cert:` sürücüsü ve imza cmdlet'leri bulunamaz. */
const systemRoot = process.env.SystemRoot || 'C:\\Windows'
const ownModules = path.join(systemRoot, 'system32', 'WindowsPowerShell', 'v1.0', 'Modules')
const inherited = process.env.PSModulePath ? process.env.PSModulePath.split(';') : []
const modulePath = [
  ownModules,
  ...inherited.filter((dir) => dir && path.resolve(dir) !== path.resolve(ownModules))
].join(';')

const run = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
  encoding: 'utf8',
  env: { ...process.env, PSModulePath: modulePath }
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
