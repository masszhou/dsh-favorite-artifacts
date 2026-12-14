import { backup, DatabaseSync } from 'node:sqlite'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { link, mkdtemp, open, rm } from 'node:fs/promises'
import { Fault, openLibrary } from './library.js'

function directoryPath(input) {
  if (typeof input !== 'string' || input.length > 4096 || /[\x00-\x1f]/.test(input) || !isAbsolute(input.trim())) {
    throw new Fault('absoluteDirectory')
  }
  return resolve(input.trim())
}

// Stage on the destination filesystem. Publishing with link() never replaces an existing file.
async function copyDatabase(filename, destination, signal) {
  const directory = dirname(destination)
  const temp = await mkdtemp(join(directory, '.favorite-artifacts-'))
  const staging = join(temp, 'snapshot.sqlite')
  try {
    const handle = await open(staging, 'wx', 0o600)
    await handle.close()
    const source = new DatabaseSync(filename, { readOnly: true })
    try {
      await backup(source, staging, { rate: 256 })
    } finally { source.close() }
    const check = new DatabaseSync(staging, { readOnly: true })
    try {
      if (check.prepare('PRAGMA quick_check').get().quick_check !== 'ok' || check.prepare('PRAGMA foreign_key_check').get()) {
        throw new Fault('copyFailed', 500)
      }
      check.prepare('SELECT id FROM favorites LEFT JOIN favorite_progress USING (id) LIMIT 1').get()
    } finally { check.close() }
    signal.throwIfAborted()
    await link(staging, destination)
  } finally {
    if (dirname(temp) === directory && basename(temp).startsWith('.favorite-artifacts-') && realpathSync(temp) === temp) {
      await rm(temp, { recursive: true })
    }
  }
}

export function storageService({ directory, defaultDirectory, filename, files, persist }) {
  const configured = directory != null && directory !== ''
  const folder = configured ? directoryPath(directory) : resolve(defaultDirectory)
  if (!configured) mkdirSync(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, filename)
  let library, moving = false, active = 0, closed = false
  function connect() {
    if (library || closed) return
    // A disconnected custom volume must not turn into a new empty library.
    if (configured && (!existsSync(path) || !lstatSync(path).isFile())) return
    library = openLibrary(path, files)
  }
  connect()
  function info() {
    return { path, directory: folder, available: !!library, editable: !!persist, moving }
  }
  async function relocate(args, signal) {
    if (!persist) throw new Fault('noEditor', 503)
    if (args.from !== path) throw new Fault('locationChanged', 409)
    if (active || moving) throw new Fault('storageBusy', 409)
    const requested = directoryPath(args.directory)
    if (requested === folder) return info()
    moving = true
    try {
      signal.throwIfAborted()
      mkdirSync(requested, { recursive: true, mode: 0o700 })
      const target = realpathSync(requested)
      if (target === realpathSync(folder)) return { ...info(), moving: false }
      const next = join(target, filename)
      if (['', '-shm', '-wal', '-journal'].some(s => existsSync(next + s))) throw new Fault('destinationExists', 409)
      await copyDatabase(path, next, signal)
      // A regular config edit reactivates this plugin with the new directory.
      // Never delete either copy if reconciliation is interrupted.
      try { await persist(target) } catch { throw new Fault('configFailed', 500) }
      return { path: next, directory: target }
    } catch (error) {
      if (error instanceof Fault) throw error
      throw new Fault(error.code === 'EEXIST' ? 'destinationExists' : 'copyFailed', 422)
    } finally { moving = false }
  }
  async function run(args, signal, session = null) {
    if (closed) throw new Fault('storageBusy', 409)
    connect()
    if (session === null && args?.action === 'location') return info()
    if (!library) throw new Fault('locationOffline', 503)
    if (session === null && args?.action === 'relocate') return relocate(args, signal)
    if (moving) throw new Fault('storageBusy', 409)
    active++
    try { return await library.run(args, signal, session) }
    finally { active-- }
  }
  return { run, close() { closed = true; library?.close() } }
}
