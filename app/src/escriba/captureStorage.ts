import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { AudioExt } from '../main/audio'
import { joinParts, prepareAppend, rejoinInterrupted, startCapture, type CaptureOpts } from '../main/capture'
import { CLEAN_MIC } from '../main/asr/cleanMic'
import { isId } from '../main/ipcArgs'
import { loadEscribaBridge, type EscribaNativeBridge } from './bridge'

type AudioBridge = Pick<EscribaNativeBridge, 'encryptAudioFile' | 'decryptAudioToFile'>
type StorageOptions = {
  meetingsDir: string
  encrypted: boolean
  format: AudioExt
  bridge?: AudioBridge
  start?: typeof startCapture
  join?: typeof joinParts
  prepare?: typeof prepareAppend
}

const input = /^(me|them)(?:\.(\d+))?\.(m4a|ogg|wav)$/
const timing = /^part\.\d+\.json$/
const piece = /^(me|them)\.\d+\.(m4a|ogg|wav)(\.enc)?$/
const output = /^(me|them)\.(m4a|ogg|wav)\.enc$/
const scratch = /^(?:me|them)(?:\.joined\.(m4a|ogg|wav)|\.(m4a|ogg|wav)\.(?:joined|tmp|part))$/
const writing = '.escriba-joining'
const ready = '.escriba-joined'
const appending = '.escriba-appending'
const retained = '.escriba-originals'

function directory(dir: string): boolean {
  const stat = lstatSync(dir, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isDirectory()) throw new Error('Carpeta de grabación inválida.')
  return true
}

const names = (dir: string) => directory(dir) ? readdirSync(dir) : []

function regular(file: string) {
  const stat = lstatSync(file)
  if (!stat.isFile()) throw new Error('Archivo de grabación inválido.')
  return stat
}

function privateDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory()) throw new Error('Carpeta de grabación inválida.')
  return dir
}

function archive(dir: string, name: string) {
  return join(privateDir(join(dir, 'original')), randomUUID() + '-' + name)
}

export const joinPrefix = (root: string) => 'escriba-join-' + createHash('sha256').update(resolve(root)).digest('hex').slice(0, 24) + '-'

/** Hasta la 0.2.18, la copia para leer una grabación guardada no decía de qué perfil era. */
const oldReadingPrefix = 'escriba-audio-stream-'

/** Run as the single app instance, before asking to unlock. No key is needed to discard copies. */
export function discardAbandonedJoins(root: string) {
  const prefixes = [joinPrefix(root), oldReadingPrefix]
  try {
    for (const entry of readdirSync(tmpdir(), { withFileTypes: true })) {
      if (!entry.isDirectory() || !prefixes.some(prefix => entry.name.startsWith(prefix) && /^[a-z0-9]{6}$/i.test(entry.name.slice(prefix.length)))) continue
      try { rmSync(join(tmpdir(), entry.name), { recursive: true, force: true }) }
      catch (e) { console.error('Could not clear temporary join', e) }
    }
  } catch (e) { console.error('Could not access temporary joins', e) }
}

/** The helper needs ordinary paths. Only live writers use the private spool, never the backup tree.
 * Every join works on disposable copies. Its inputs remain encrypted until BOTH outputs are ready. */
export function createCaptureStorage(o: StorageOptions) {
  const root = o.meetingsDir
  const spool = join(dirname(root), '.escriba-capture')
  const live = (dir: string) => join(spool, basename(dir))
  const helper = o.join ?? joinParts
  const prepare = o.prepare ?? prepareAppend
  const bridge = () => o.bridge ?? loadEscribaBridge()
  const failed = new Set<string>()
  const unsealed = new Set<string>()
  const prefix = joinPrefix(root)

  function writerDir(dir: string) {
    if (!o.encrypted) return dir
    privateDir(spool)
    return privateDir(live(dir))
  }

  function start(dir: string, opts?: CaptureOpts) {
    const folder = writerDir(dir)
    if (o.encrypted) {
      const part = opts?.part ?? 0
      if (names(folder).some(file => {
        const match = input.exec(file)
        return (match && Number(match[2] ?? 0) === part) || file === `part.${part}.json`
      })) throw new Error('Ya existe el tramo de grabación.')
      // Survives a kill between publishing the full recording and closing the partial clean mic.
      if (part && names(dir).some(file => output.test(file)) && !existsSync(join(folder, appending))) {
        writeFileSync(join(folder, appending), '', { flag: 'wx', mode: 0o600 })
      }
    }
    return (o.start ?? startCapture)(folder, opts)
  }

  async function sealFile(plain: string, enc: string, ext: string) {
    const size = regular(plain).size
    const written = await bridge().encryptAudioFile(plain, enc, ext)
    if (written !== size || regular(plain).size !== size || !regular(enc).size) throw new Error('La pista cambió durante el cifrado.')
    rmSync(plain)
  }

  async function sealOriginal(dir: string, file: string, ext: string) {
    const name = basename(file) + '.enc'
    // A blocked original/ is itself one cause of an interrupted native join. It must not
    // prevent encryption of the temporary files left behind by an earlier app version.
    let target: string
    try { target = archive(dir, name) } catch {
      target = join(privateDir(join(dir, retained)), randomUUID() + '-' + name)
    }
    await sealFile(file, target, ext)
  }

  // Older versions joined in place. Seal the hard links as well as the main name.
  async function protectLeftovers(dir: string) {
    const originals = join(dir, 'original')
    if (lstatSync(originals, { throwIfNoEntry: false })?.isDirectory()) {
      for (const file of names(originals)) {
        const ext = /\.(m4a|ogg|wav)$/i.exec(file)?.[1]
        if (ext) await sealOriginal(dir, join(originals, file), ext)
      }
    }
    for (const file of names(dir)) {
      const match = scratch.exec(file)
      if (match) {
        // An interrupted writer may have left the only copy of a track. Keep it, but never play or export it.
        await sealOriginal(dir, join(dir, file), match[1] ?? match[2])
      }
      if (!/^\.resume-[a-z0-9]{6}$/i.test(file)) continue
      const staging = join(dir, file)
      for (const track of names(staging)) {
        const match = input.exec(track)
        if (!match) continue
        if (existsSync(join(dir, track + '.enc'))) rmSync(join(staging, track))
        else await sealOriginal(dir, join(staging, track), match[3])
      }
      if (!names(staging).length) rmdirSync(staging)
    }
    const pending = join(dir, retained)
    if (existsSync(pending)) {
      for (const name of names(pending)) renameSync(join(pending, name), archive(dir, name))
      rmdirSync(pending)
    }
  }

  // A process can exit between any two renames. A ready directory means encryption succeeded for
  // all affected tracks. Resume that commit before ever passing the files to the native join again.
  function publish(dir: string) {
    const staged = join(dir, ready)
    if (!existsSync(staged)) return
    const retain = (name: string) => renameSync(join(dir, name), archive(dir, name))
    for (const name of names(staged)) {
      if (!output.test(name)) throw new Error('Resultado de unión inválido.')
      regular(join(staged, name))
      if (existsSync(join(dir, name))) retain(name)
      if (name.startsWith('me.')) rmSync(join(dir, CLEAN_MIC + '.enc'), { force: true })
      renameSync(join(staged, name), join(dir, name))
    }
    const files = names(dir)
    for (const name of files) if (piece.test(name) && name.endsWith('.enc')) retain(name)
    for (const name of files) if (timing.test(name)) rmSync(join(dir, name))
    rmdirSync(staged)
  }

  async function sealInputs(dir: string) {
    privateDir(dir)
    directory(spool)
    let failure: unknown
    for (const source of [dir, live(dir)]) {
      for (const file of names(source)) {
        try {
          if (source !== dir && timing.test(file)) {
            regular(join(source, file))
            if (existsSync(join(dir, file))) throw new Error('Ya existe el tramo de grabación.')
            renameSync(join(source, file), join(dir, file))
          }
          const match = input.exec(file)
          if (!match) continue
          const enc = join(dir, file + '.enc')
          // A crash after encryption but before unlinking can leave both names. Keep the
          // authenticated input in place and preserve the extra bytes as an encrypted original.
          if (existsSync(enc)) await sealOriginal(dir, join(source, file), match[3])
          else await sealFile(join(source, file), enc, match[3])
        } catch (e) {
          // Still secure the other tracks. Never join a subset of the inputs.
          failure ??= e
        }
      }
    }
    if (failure) throw failure
  }

  async function withInputs<T>(dir: string, run: (temp: string, files: string[]) => Promise<T>) {
    const temp = mkdtempSync(join(tmpdir(), prefix))
    try {
      const files: string[] = []
      for (const name of names(dir)) {
        const file = join(dir, name)
        if (timing.test(name)) {
          regular(file)
          copyFileSync(file, join(temp, name))
          continue
        }
        if (!name.endsWith('.enc')) continue
        const plain = basename(name, '.enc')
        const match = input.exec(plain)
        if (!match) continue
        if (match[3] !== o.format) throw new Error('No se puede continuar esta pista con el capturador disponible.')
        regular(file)
        const dest = join(temp, plain)
        const meta = await bridge().decryptAudioToFile(file, dest)
        if (meta.ext !== o.format || meta.plainSize !== regular(dest).size) throw new Error('Pista de audio incompleta.')
        // A recorder killed before its first save (every 5 s) leaves no index: nothing can open that file, and the
        // helper would refuse all the others with it. Set it apart, still encrypted.
        if (!meta.plainSize || (o.format === 'm4a' && !(await readFile(dest)).includes('moov'))) {
          rmSync(dest)
          renameSync(file, archive(dir, name))
          continue
        }
        files.push(plain)
      }
      return await run(temp, files)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }

  async function joinRecording(dir: string) {
    if (!o.encrypted) return helper(dir)
    // Work reports an ended recording even if join throws. Keep the failure visible to deletion and rereads.
    failed.add(dir)
    await sealInputs(dir)
    if (existsSync(join(dir, ready))) throw new Error('Hay una unión pendiente de recuperar.')
    const stage = join(dir, writing)
    await withInputs(dir, async (temp, files) => {
      // None if the new part ended before any sound: publishing then only clears its start time.
      const tracks = new Set(files.filter(file => piece.test(file)).map(file => file.split('.')[0]))
      if (tracks.size) await helper(temp)
      if (names(temp).some(name => piece.test(name))) throw new Error('Quedaron tramos sin unir.')
      mkdirSync(stage, { mode: 0o700 })
      try {
        for (const track of tracks) {
          const file = track + '.' + o.format
          if (!regular(join(temp, file)).size) throw new Error('La unión produjo una pista vacía.')
          await sealFile(join(temp, file), join(stage, file + '.enc'), o.format)
        }
        renameSync(stage, join(dir, ready))
      } finally {
        rmSync(stage, { recursive: true, force: true })
      }
    })
    publish(dir)
    failed.delete(dir)
  }

  function assertComplete(dir: string) {
    if (!o.encrypted) return
    if (failed.has(dir) || names(live(dir)).length ||
        names(dir).some(file => timing.test(file) || piece.test(file) || input.test(file) || file === CLEAN_MIC || file === ready || file === writing || file === retained)) {
      throw new Error('Hay una grabación pendiente de recuperar.')
    }
  }

  async function close(dir: string, micFinished?: Promise<void>) {
    if (!o.encrypted) return
    unsealed.add(dir)
    let failure: unknown
    try { await sealInputs(dir) } catch (e) { failure = e }
    // Live ASR closes its optional echo-free mic after the recorder. An appended fragment
    // is not a complete playback copy, even if the previous recording lasted under a second.
    await micFinished?.catch(() => undefined)
    directory(spool)
    for (const source of [dir, live(dir)]) {
      if (!directory(source)) continue
      const clean = join(source, CLEAN_MIC)
      rmSync(clean + '.part', { force: true })
      if (!existsSync(clean)) continue
      if (existsSync(join(live(dir), appending)) || names(dir).some(name => piece.test(name))) rmSync(clean)
      else {
        try { await sealFile(clean, join(dir, CLEAN_MIC + '.enc'), 'wav') }
        catch (error) {
          // Only this derived echo-free copy can be regenerated. Never
          // delete a recorder input if its encryption fails.
          rmSync(clean, { force: true })
          failure ??= error
        }
      }
    }
    if (directory(live(dir))) {
      rmSync(join(live(dir), appending), { force: true })
      if (!names(live(dir)).length) rmdirSync(live(dir))
    }
    if (failure) throw failure
    unsealed.delete(dir)
  }

  /** Before locking or quitting, encrypt what could not be encrypted at Stop, for example with a full disk.
   * If it fails again, the original stays until the next launch.
   * Quitting and locking can overlap. They share one retry: two would write the same temporary file. */
  let retrying: Promise<void> | undefined
  const retryClose = () => retrying ??= (async () => {
    for (const dir of [...unsealed]) {
      try { if (directory(dir)) await close(dir) }
      catch (e) { console.error('audio-encrypt retry failed', basename(dir), e) }
    }
  })().finally(() => { retrying = undefined })

  // Only an explicit retry or a new launch may finish an interrupted publication.
  // The stop hook runs even after a failed join and must not enable automatic deletion.
  async function recoverFiles(dir: string) {
    privateDir(dir)
    rmSync(join(dir, writing), { recursive: true, force: true })
    try { await close(dir) } finally { await protectLeftovers(dir) }
    publish(dir)
    failed.delete(dir)
  }

  async function append(dir: string) {
    if (!o.encrypted) return prepare(dir)
    await recoverFiles(dir)
    if (names(dir).some(name => timing.test(name) || piece.test(name))) await joinRecording(dir)
    assertComplete(dir)
    return withInputs(dir, temp => prepare(temp))
  }

  async function recover(canJoin: (id: string) => boolean, busy: (id: string) => boolean) {
    if (o.encrypted) {
      const folders = (parent: string) => !directory(parent) ? [] : readdirSync(parent, { withFileTypes: true })
        .filter(entry => entry.isDirectory()).map(entry => entry.name)
      for (const id of new Set([...folders(root), ...folders(spool)])) {
        if (!isId(id) || busy(id)) continue
        const dir = join(root, id)
        try {
          await recoverFiles(dir)
        } catch (e) {
          failed.add(dir)
          console.error('Could not secure interrupted recording', id, e)
        }
      }
    }
    await rejoinInterrupted(root, async dir => {
      const id = basename(dir)
      if (isId(id) && !busy(id) && canJoin(id) && !failed.has(dir)) await joinRecording(dir)
    })
  }

  return { start, writerDir, join: joinRecording, close, retryClose, prepareAppend: append, assertComplete, recover }
}
