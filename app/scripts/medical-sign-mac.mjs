// Firma local de Medical para macOS. Nunca genera ni sustituye una identidad.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import signing from './sign.cjs'
import { medicalUpdateFeed } from './medical-update-feed.mjs'

const product = 'Escriba Medical'
const identifier = 'com.fischmati.escriba'
// codesign utiliza SHA-1 para seleccionar el certificado y para los requisitos.
// Antes de firmar también verificamos el SHA-256 del certificado completo.
const leaf = 'bdfd548725920a64ace753a1d0e326961b8bff06'
const fingerprint = 'ac435a0350b0bd663a9ecf095fc21eedec8010a406f16e609f985dbafafb778c'
const certificate = `certificate leaf = H"${leaf}"`
const requirement = `identifier "${identifier}" and ${certificate}`
const build = fileURLToPath(new URL('../build/', import.meta.url))
const directory = join(homedir(), '.escriba-medical-signing')
const keychain = join(directory, 'medical.keychain-db')
const unlock = join(directory, 'unlock')
const security = '/usr/bin/security'
const codesign = '/usr/bin/codesign'

function checkPrivate(path, folder = false) {
  const stat = lstatSync(path)
  assert(folder ? stat.isDirectory() : stat.isFile() && stat.nlink === 1, 'Ruta de firma inválida')
  assert(stat.uid === process.getuid() && !(stat.mode & 0o077), 'La identidad debe ser privada del usuario')
}

function withIdentity(sign) {
  checkPrivate(directory, true)
  checkPrivate(keychain)
  checkPrivate(unlock)
  assert(!/["\\\r\n]/.test(keychain), 'Ruta del llavero inválida')
  // security -i recibe la contraseña por stdin. No se incluye en argv, el entorno ni los errores.
  const password = readFileSync(unlock)
  const input = Buffer.concat([Buffer.from('unlock-keychain -p '), password, Buffer.from(` "${keychain}"\n`)])
  try {
    assert(password.length === 64 && password.every(c => (c >= 48 && c <= 57) || (c >= 97 && c <= 102)), 'Credencial local inválida')
    const result = spawnSync(security, ['-i'], { input, stdio: ['pipe', 'ignore', 'ignore'] })
    assert.equal(result.status, 0, 'No se pudo abrir el llavero de Medical')
    const pem = execFileSync(security, ['find-certificate', '-a', '-p', keychain], { encoding: 'utf8' })
    assert.equal(pem.match(/BEGIN CERTIFICATE/g)?.length, 1, 'Se esperaba un único certificado')
    const cert = new X509Certificate(pem)
    assert.equal(cert.fingerprint256.replaceAll(':', '').toLowerCase(), fingerprint, 'Certificado de Medical incorrecto')
    assert(Date.parse(cert.validFrom) <= Date.now() && Date.now() <= Date.parse(cert.validTo), 'Certificado fuera de vigencia')
    const identities = execFileSync(security, ['find-identity', '-p', 'codesigning', keychain], { encoding: 'utf8' })
    assert(identities.toLowerCase().includes(leaf), 'Falta la clave de firma fijada de Medical')
    sign()
  } finally {
    input.fill(0)
    password.fill(0)
    execFileSync(security, ['lock-keychain', keychain])
  }
}

// No firmar recursos de datos (sus firmas en atributos extendidos se perderían en el ZIP).
function isMachO(path) {
  const fd = openSync(path, 'r')
  const header = Buffer.alloc(4)
  try { readSync(fd, header) } finally { closeSync(fd) }
  return ['cffaedfe', 'cefaedfe', 'cafebabe', 'cafebabf'].includes(header.toString('hex'))
}

// Revisar cada enlace antes de descender. Algunas versiones de Node siguen
// enlaces a carpetas al enumerar de forma recursiva, incluso si forman un ciclo.
function* entries(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    yield { path, entry }
    if (entry.isDirectory()) yield* entries(path)
  }
}

function targets(app) {
  const contents = join(app, 'Contents')
  assert(realpathSync(contents) === contents, 'La carpeta Contents debe pertenecer al paquete')
  const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(contents, 'Info.plist')]))
  assert(info.CFBundleIdentifier === identifier && info.CFBundleExecutable === product &&
    info.CFBundleName === product && basename(app) === product + '.app', 'Se esperaba Escriba Medical.app')
  const files = []
  for (const { path, entry } of entries(contents)) {
    if (entry.isSymbolicLink()) {
      assert(realpathSync(path).startsWith(contents + '/'), 'Enlace fuera del paquete')
    } else if (entry.isDirectory() && /\.(app|framework)$/.test(entry.name)) {
      files.push(path)
    } else if (entry.isFile() && isMachO(path)) {
      // codesign firma el ejecutable principal de cada bundle al firmar su carpeta.
      if (!/\.app\/Contents\/MacOS\/[^/]+$|\.framework\/Versions\/[^/]+\/[^/]+$/.test(path)) files.push(path)
    }
  }
  assert(files.includes(join(contents, 'Resources/bin/escriba-bridge.node')) &&
    files.includes(join(contents, 'Resources/bin/escriba-unlock')), 'Faltan los componentes de Medical')
  return [...files.sort((a, b) => b.split('/').length - a.split('/').length), app]
}

// Sin Team ID, dyld rechaza las bibliotecas de Electron y de su actualizador.
// La excepción solo va en copias temporales de estos permisos para la firma local.
function localEntitlements(app, file, temp) {
  let source
  if (file === app) source = 'entitlements.mac.plist'
  else if (file.endsWith('.app') && basename(file).startsWith(product + ' Helper')) source = 'entitlements.mac.inherit.plist'
  else if (/\/Squirrel\.framework\/Versions\/[^/]+\/Resources\/ShipIt$/.test(file)) source = 'entitlements.none.plist'
  else return signing.helperEntitlements(file, build)
  const output = join(temp, source)
  execFileSync('/usr/bin/plutil', ['-insert', 'com\\.apple\\.security\\.cs\\.disable-library-validation',
    '-bool', 'true', '-o', output, join(build, source)])
  return output
}

function signPackage(app, files, temp) {
  const plan = files.map(file => {
    const args = ['--force', '--sign', leaf, '--keychain', keychain, '--timestamp=none', '--options', 'runtime']
    const entitlements = localEntitlements(app, file, temp)
    if (entitlements) args.push('--entitlements', entitlements)
    if (file === app) args.push('-r=designated => ' + requirement)
    return [...args, file]
  })
  withIdentity(() => {
    medicalUpdateFeed(app, { create: true })
    // El sistema puede leer el ícono con otro usuario (Spotlight, Ajustes): el paquete no queda solo para quien lo compiló.
    execFileSync('/bin/chmod', ['-R', 'a+rX', app])
    for (const args of plan) execFileSync(codesign, args, { stdio: 'pipe' })
  })
}

function verify(app, files) {
  for (const file of files) {
    const args = ['--verify', '--strict', '--all-architectures']
    if (file === app) args.push('--deep')
    execFileSync(codesign, [...args, '-R=' + (file === app ? requirement : certificate), file])
  }
  // Una firma válida sin esta excepción local puede pasar --strict y fallar al cargar Electron.
  const display = spawnSync(codesign, ['-dvv', '-r-', app], { encoding: 'utf8' })
  const dr = (display.stdout + display.stderr).split('\n').find(line => line.startsWith('designated => '))
  assert(display.status === 0 && dr === 'designated => ' + requirement, 'Requisito designado inesperado: ' + dr)
  assert(display.stderr.includes('(runtime)'), 'Falta hardened runtime')
  const xml = execFileSync(codesign, ['-d', '--entitlements', '-', '--xml', app], { stdio: 'pipe' })
  const rights = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: xml }))
  assert(rights['com.apple.security.cs.disable-library-validation'] === true, 'Falta la excepción local de Electron')
  console.log(`Firma de Medical verificada en ${files.length} componentes.\n${dr}`)
}

try {
  const [command, path, ...rest] = process.argv.slice(2)
  assert(process.platform === 'darwin' && ['sign', 'verify'].includes(command) && path && !rest.length,
    'Uso en macOS: node app/scripts/medical-sign-mac.mjs sign|verify "ruta/Escriba Medical.app"')
  const app = realpathSync(resolve(path))
  const files = targets(app)
  if (command === 'sign') {
    const temp = mkdtempSync(join(tmpdir(), 'medical-sign-'))
    try { signPackage(app, files, temp) } finally { rmSync(temp, { recursive: true, force: true }) }
  }
  verify(app, files)
} catch (error) {
  console.error('Firma de Medical interrumpida.', error.message)
  process.exitCode = 1
}
