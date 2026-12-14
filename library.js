import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

const MAX_BYTES = 32 * 1024 * 1024
const INDEX_BYTES = 2 * 1024 * 1024
const fields = 'id, revision, path, workspace, name, ext, size, created, updated, title, textFile'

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

function describe(path, data) {
  const name = path.split(/[\\/]/).at(-1)
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
  let text = null
  if (data.length <= INDEX_BYTES && !data.includes(0)) {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { /* Binary snapshot. */ }
  }
  const start = text?.slice(0, 16384) || ''
  const title = (/^html?$/.test(ext) ? start.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1]
    : /^(md|mdown|markdown)$/.test(ext) ? start.match(/^#\s+(.+)$/m)?.[1] : '')?.trim().slice(0, 160) || ''
  return { name, ext, title, text }
}

export function openLibrary(filename, files) {
  const db = new DatabaseSync(filename)
  db.exec(`PRAGMA busy_timeout = 3000;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS favorites (
      id TEXT PRIMARY KEY, revision TEXT NOT NULL, session TEXT NOT NULL,
      path TEXT UNIQUE NOT NULL, workspace TEXT NOT NULL, name TEXT NOT NULL,
      ext TEXT NOT NULL, title TEXT NOT NULL, size INTEGER NOT NULL,
      created INTEGER NOT NULL, updated INTEGER NOT NULL, textFile INTEGER NOT NULL,
      body TEXT, data BLOB NOT NULL
    )`)
  const lookup = db.prepare(`SELECT ${fields}, session FROM favorites WHERE id = ? AND (? IS NULL OR session = ?)`)
  const byPath = db.prepare('SELECT id, revision FROM favorites WHERE path = ?')
  const insert = db.prepare(`INSERT INTO favorites(id,revision,session,path,workspace,name,ext,title,size,created,updated,textFile,body,data)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(path) DO NOTHING`)
  const replace = db.prepare(`UPDATE favorites SET revision=?,session=?,workspace=?,name=?,ext=?,title=?,size=?,updated=?,textFile=?,body=?,data=?
    WHERE id=? AND revision=?`)

  function search(query = '', session = null) {
    if (typeof query !== 'string' || query.length > 256) throw new Fault('invalid')
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
    const rows = db.prepare(`SELECT ${fields}${terms.length ? ', body' : ''} FROM favorites
      WHERE (? IS NULL OR session = ?) ORDER BY created DESC, rowid DESC`).iterate(session, session)
    const items = []
    for (const row of rows) {
      if (terms.length) {
        const body = row.body || ''
        delete row.body
        const meta = `${row.title}\n${row.path}\n${row.workspace}`.toLowerCase()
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
    const { name, ext, title, text } = describe(absolutePath, data)
    const now = Date.now()
    const id = previous?.id || randomUUID()
    const revision = randomUUID()
    const attrs = [scope.workspaceRoot, name, ext, title, data.length]
    const payload = [now, Number(text !== null), text, data]
    const result = previous
      ? replace.run(revision, session, ...attrs, ...payload, id, previous.revision)
      : insert.run(id, revision, session, absolutePath, ...attrs, now, ...payload)
    if (!result.changes) throw new Fault('changed', 409)
    return { id, revision }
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
    if (action === 'update') return snapshot(current.session, current.path, current, signal)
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
