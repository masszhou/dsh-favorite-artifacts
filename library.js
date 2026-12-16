import { DatabaseSync } from 'node:sqlite'
import { isUtf8 } from 'node:buffer'
import { randomUUID } from 'node:crypto'

const MAX_BYTES = 32 * 1024 * 1024
const INDEX_BYTES = 2 * 1024 * 1024
const PROGRESS_BYTES = 512 * 1024
const fields = `id, revision, COALESCE(sourcePath, path) AS path, sourcePath IS NOT NULL AS historical,
  workspace, name, ext, size, created, updated, title, textFile`
const records = 'favorites LEFT JOIN favorite_progress USING (id)'

export class Fault extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function check(value, limit = 4096) {
  if (typeof value !== 'string' || !value || value.length > limit || value.includes('\0')) throw new Fault('invalid')
  return value
}

const index = n => Number.isSafeInteger(n) && n >= 0
const string = value => typeof value === 'string'

function checkPairs(entries, validKey, validValue) {
  if (!Array.isArray(entries)) throw new Fault('invalid')
  const keys = new Set()
  for (const pair of entries) {
    if (!Array.isArray(pair) || pair.length !== 2 || !validKey(pair[0]) || keys.has(pair[0]) || !validValue(pair[1])) {
      throw new Fault('invalid')
    }
    keys.add(pair[0])
  }
}

function encodeProgress(state) {
  if (state === null) return null
  if (!state || typeof state !== 'object' || Object.keys(state).length !== 2) throw new Fault('invalid')
  checkPairs(state.fields, index, value => string(value) || typeof value === 'boolean' ||
    (Array.isArray(value) && value.every(index)))
  checkPairs(state.storage, string, string)
  if (!state.fields.length && !state.storage.length) return null
  const encoded = JSON.stringify(state)
  if (Buffer.byteLength(encoded) > PROGRESS_BYTES) throw new Fault('progressLimit', 413)
  return encoded
}

function describe(path, data) {
  const name = path.split(/[\\/]/).at(-1)
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
  // Large HTML previews use the original bytes. Only decode the header for metadata.
  const html = /^html?$/.test(ext)
  const indexable = data.length <= INDEX_BYTES
  if ((!indexable && !html) || data.includes(0) || !isUtf8(data)) {
    return { name, ext, title: '', textFile: false, text: null }
  }
  const text = indexable ? new TextDecoder().decode(data) : null
  const start = text?.slice(0, 16384) ?? new TextDecoder().decode(data.subarray(0, 16384))
  const title = (html ? start.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]
    : /^(md|mdown|markdown)$/.test(ext) ? start.match(/^#\s+(.+)$/m)?.[1] : '')?.trim().slice(0, 160) || ''
  return { name, ext, title, textFile: true, text }
}

// Older versions marked every file above the index limit as binary. Read one
// blob at a time and leave the source, revision, timestamps and progress alone.
function restoreHtmlPreviews(db) {
  const candidates = db.prepare(`SELECT id, revision FROM favorites
    WHERE textFile=0 AND ext IN ('htm','html') AND size>? AND size<=?`).all(INDEX_BYTES, MAX_BYTES)
  const read = db.prepare('SELECT name, data FROM favorites WHERE id=? AND revision=?')
  const repair = db.prepare(`UPDATE favorites SET textFile=1, title=CASE WHEN title='' THEN ? ELSE title END
    WHERE id=? AND revision=? AND textFile=0`)
  for (const { id, revision } of candidates) {
    const row = read.get(id, revision)
    if (!row) continue
    const { textFile, title } = describe(row.name, row.data)
    if (textFile) repair.run(title, id, revision)
  }
}

export function openLibrary(filename, files) {
  const db = new DatabaseSync(filename)
  db.exec(`PRAGMA busy_timeout = 3000;
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS favorites (
      id TEXT PRIMARY KEY, revision TEXT NOT NULL, session TEXT NOT NULL,
      path TEXT UNIQUE NOT NULL, workspace TEXT NOT NULL, name TEXT NOT NULL,
      ext TEXT NOT NULL, title TEXT NOT NULL, size INTEGER NOT NULL,
      created INTEGER NOT NULL, updated INTEGER NOT NULL, textFile INTEGER NOT NULL,
      body TEXT, data BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS favorite_progress (
      id TEXT PRIMARY KEY REFERENCES favorites(id) ON DELETE CASCADE,
      version INTEGER NOT NULL, state TEXT, sourcePath TEXT
    )`)
  restoreHtmlPreviews(db)
  const lookup = db.prepare(`SELECT ${fields}, session FROM ${records} WHERE id = ? AND (? IS NULL OR session = ?)`)
  const byPath = db.prepare(`SELECT id, revision FROM ${records} WHERE path = ? AND sourcePath IS NULL`)
  const insert = db.prepare(`INSERT INTO favorites(id,revision,session,path,workspace,name,ext,title,size,created,updated,textFile,body,data)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(path) DO NOTHING`)
  const replace = db.prepare(`UPDATE favorites SET revision=?,session=?,workspace=?,name=?,ext=?,title=?,size=?,updated=?,textFile=?,body=?,data=?
    WHERE id=? AND revision=?`)

  const getProgress = db.prepare(`SELECT COALESCE(version,0) AS version, state FROM ${records} WHERE id=? AND revision=?`)
  const saveProgress = db.prepare(`INSERT INTO favorite_progress(id,version,state)
    SELECT id, ?, ? FROM ${records} WHERE id=? AND revision=? AND COALESCE(version,0)=?
    ON CONFLICT(id) DO UPDATE SET version=excluded.version, state=excluded.state`)

  function progress(args) {
    const { id, revision, version, state } = args
    if (args.action === 'progress') {
      const saved = getProgress.get(id, revision)
      if (!saved) throw new Fault('changed', 409)
      return { version: saved.version, state: saved.state === null ? null : JSON.parse(saved.state) }
    }
    if (!index(version) || !index(version + 1)) throw new Fault('invalid')
    const saved = saveProgress.run(version + 1, encodeProgress(state), id, revision, version)
    if (!saved.changes) throw new Fault('changed', 409)
    return { version: version + 1 }
  }

  // Keep the original unique path for the live star. History uses a private key
  // in the v0.1 table and exposes the original path through the progress row.
  function archive(previous, now) {
    const id = randomUUID()
    const stamp = new Date(now).toISOString().replaceAll(':', '-').replace('T', ' ')
    const base = previous.name.slice(0, -previous.ext.length - 1)
    const name = `${base} - ${stamp}.${previous.ext}`
    const title = `${previous.title || base} - ${stamp}`
    db.prepare(`INSERT INTO favorites(id,revision,session,path,workspace,name,ext,title,size,created,updated,textFile,body,data)
      SELECT ?,?,session,?,workspace,?,ext,?,size,?,?,textFile,body,data FROM favorites WHERE id=?`)
      .run(id, randomUUID(), `history:${id}`, name, title, now, now, previous.id)
    db.prepare('UPDATE favorite_progress SET id=?, sourcePath=? WHERE id=?').run(id, previous.path, previous.id)
  }

  function search(query = '', session = null) {
    if (typeof query !== 'string' || query.length > 256) throw new Fault('invalid')
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
    const rows = db.prepare(`SELECT ${fields}${terms.length ? ', body' : ''} FROM ${records}
      WHERE (? IS NULL OR session = ?) ORDER BY created DESC, favorites.rowid DESC`).iterate(session, session)
    const items = []
    for (const row of rows) {
      if (terms.length) {
        const body = row.body || ''
        delete row.body
        const meta = `${row.title}\n${row.name}\n${row.path}\n${row.workspace}`.toLowerCase()
        const lower = body.toLowerCase()
        if (!terms.every(term => meta.includes(term) || lower.includes(term))) continue
        const pos = lower.indexOf(terms[0])
        if (pos >= 0) row.snippet = body.slice(Math.max(0, pos - 30), pos + 76).replace(/\s+/g, ' ')
      }
      items.push(row)
      if (session && items.length === 30) break
    }
    return items
  }

  async function snapshot(session, path, previous, signal) {
    let scope, file
    try {
      scope = await files.scopeOf(check(session, 256), signal)
      if (!scope) throw new Fault('unavailable', 404)
      file = await files.readBytes(scope, check(path), {}, signal)
    } catch (error) {
      if (error instanceof Fault) throw error
      throw new Fault(String(error?.code).includes('too-large') ? 'tooLarge' : 'unavailable', 422)
    }
    signal.throwIfAborted()
    const { absolutePath, data, bytes, eof } = file
    if (!eof || data.length > MAX_BYTES) throw new Fault('tooLarge', 413)
    if ((bytes != null && bytes !== data.length) || (previous && absolutePath !== previous.path)) throw new Fault('changed', 409)
    const { name, ext, title, textFile, text } = describe(absolutePath, data)
    const now = Date.now()
    const id = previous?.id || randomUUID()
    const revision = randomUUID()
    const attrs = [scope.workspaceRoot, name, ext, title, data.length]
    const payload = [now, Number(textFile), text, data]
    if (!previous) {
      const result = insert.run(id, revision, session, absolutePath, ...attrs, now, ...payload)
      if (!result.changes) throw new Fault('changed', 409)
      return { id, revision }
    }

    // Recheck the revision and the latest progress after file I/O, under one write lock.
    db.exec('BEGIN IMMEDIATE')
    try {
      const old = db.prepare(`SELECT data = ? AS unchanged, state IS NOT NULL AS filled
        FROM ${records} WHERE id=? AND revision=? AND sourcePath IS NULL`).get(data, id, previous.revision)
      if (!old) throw new Fault('changed', 409)
      if (old.unchanged) {
        db.exec('COMMIT')
        return { id, revision: previous.revision, unchanged: true }
      }
      if (old.filled) archive(previous, now)
      else db.prepare('DELETE FROM favorite_progress WHERE id=?').run(id)
      const result = replace.run(revision, session, ...attrs, ...payload, id, previous.revision)
      if (!result.changes) throw new Fault('changed', 409)
      db.exec('COMMIT')
      return old.filled ? { id, revision, archived: true } : { id, revision }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  // Owner requests can browse the entire profile; a tool can only act in its own session.
  async function run(args, signal, session = null) {
    if (!args || typeof args !== 'object') throw new Fault('invalid')
    const { action, path, query } = args
    if (action === 'search') return search(query, session)
    if (!session && action === 'status') return byPath.get(check(path)) || null
    if (action === 'save') return snapshot(session ?? args.sessionId, path, null, signal)
    const id = check(args.id, 64)
    const current = lookup.get(id, session, session)
    if (!current || current.revision !== args.revision) throw new Fault('changed', 409)
    if (!session && action === 'origin') {
      // Resolve only the saved coordinates, including sourcePath for a historical copy.
      // A conversation can outlive its file. Neither operation needs to read its bytes.
      if (typeof args.file !== 'boolean') throw new Fault('invalid')
      const scope = await files.scopeOf(current.session, signal).catch(() => undefined)
      signal.throwIfAborted()
      if (!scope) throw new Fault('sessionUnavailable', 404)
      if (args.file) {
        const info = await files.stat(scope, current.path, signal).catch(() => undefined)
        signal.throwIfAborted()
        if (info?.absolutePath !== current.path) throw new Fault('fileUnavailable', 404)
      }
      if (lookup.get(id, null, null)?.revision !== current.revision) throw new Fault('changed', 409)
      return { sessionId: current.session, path: current.path }
    }
    if (action === 'progress' || action === 'autosave') {
      if (session !== null || !current.textFile || !/^html?$/.test(current.ext)) throw new Fault('invalid')
      return progress(args)
    }
    if (action === 'update') {
      if (current.historical) throw new Fault('invalid')
      return snapshot(current.session, current.path, current, signal)
    }
    if (action === 'remove') {
      const result = db.prepare('DELETE FROM favorites WHERE id=? AND revision=?').run(id, current.revision)
      if (!result.changes) throw new Fault('changed', 409)
      return { removed: id }
    }
    if (!session && action === 'download') {
      const result = db.prepare('SELECT data FROM favorites WHERE id=? AND revision=?').get(id, current.revision)
      if (!result) throw new Fault('changed', 409)
      return result.data
    }
    throw new Fault('invalid')
  }
  return { run, close: () => db.close() }
}
