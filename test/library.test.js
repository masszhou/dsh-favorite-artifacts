import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openLibrary } from '../library.js'
import { routes, tool } from '../index.js'
import { kind } from '../src/files.js'

function setup(t, persist = false, init) {
  const files = new Map()
  const backend = {
    async scopeOf(sessionId) { return { workspaceRoot: '/' + sessionId, sessionId } },
    async stat(scope, path) {
      if (!files.has(path)) throw Error('missing')
      return { absolutePath: path }
    },
    async readBytes(scope, path) {
      const absolutePath = path.startsWith('/') ? path : scope.workspaceRoot + '/' + path
      if (!files.has(absolutePath)) throw Error('missing')
      const data = Buffer.from(files.get(absolutePath))
      return { data, bytes: data.length, absolutePath, eof: true }
    },
  }
  let filename = ':memory:'
  if (persist) {
    const folder = mkdtempSync(join(tmpdir(), 'dfa-test-'))
    filename = join(folder, 'test.sqlite')
    t.after(() => {
      assert.equal(dirname(folder), tmpdir())
      assert.match(folder.split(/[\\/]/).at(-1), /^dfa-test-\w{6}$/)
      rmSync(folder, { recursive: true })
    })
  }
  init?.(filename)
  let db = openLibrary(filename, backend)
  const signal = new AbortController().signal
  const run = (action, args) => db.run({ action, ...args }, signal)
  const api = (body, type = 'application/json') => routes(db).fetch(new Request('https://localhost/api/favorite-artifacts', {
    method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body),
  }))
  const agent = async (id, args) => JSON.parse(await tool(db).execute(args, { agent: { id }, signal }))
  t.after(() => db.close())
  return { files, backend, run, api, agent, restart() { db.close(); db = openLibrary(filename, backend) } }
}

test('snapshots survive restart, source edits and deletion; Unicode search matches all terms', async t => {
  const { files, run, restart } = setup(t, true)
  const path = '/a/alpha.MD'
  const original = '# 测试\r\nAn Example 文档\r\n'
  files.set(path, original)
  const ref = await run('save', { sessionId: 'a', path })
  files.set(path, 'new')
  restart()
  assert.deepEqual({ ...await run('status', { path }) }, ref)
  const [item] = await run('search', { query: 'ALPHA 文档 example' })
  assert.equal(item.ext, 'md')
  assert.equal(item.title, '测试')
  assert.match(item.snippet ?? item.path, /alpha/i)
  assert.equal((await run('search', { query: '文档 missing' })).length, 0)
  files.clear()
  await assert.rejects(run('update', ref), /unavailable/)
  assert.equal(Buffer.from(await run('download', ref)).toString(), original)
})

test('one snapshot per source; stale update, download and delete cannot target a new revision', async t => {
  const { run, files } = setup(t)
  const path = '/b/page.html'
  files.set(path, '<title>Alpha</title>')
  const attempts = await Promise.allSettled(['b', 'b'].map(sessionId => run('save', { sessionId, path })))
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1)
  const [item] = await run('search')
  assert.equal(item.title, 'Alpha')
  files.set(path, '<title>Beta</title>')
  const next = await run('update', { id: item.id, revision: item.revision })
  assert.notEqual(next.revision, item.revision)
  for (const action of ['update', 'remove', 'download']) await assert.rejects(run(action, item), /changed/)
  assert.equal((await run('search'))[0].title, 'Beta')
  await run('remove', next)
  assert.equal((await run('search')).length, 0)
  assert.equal(files.get(path), '<title>Beta</title>')
})

test('tool and UI operate on the same records, bounded to the calling session for tools', async t => {
  const { agent, api, files } = setup(t)
  const path = '/a/one.md'
  files.set(path, '# First')
  const first = await agent('a', { action: 'save', path: 'one.md', sessionId: 'b' })
  assert.deepEqual(await (await api({ action: 'status', path })).json(), first)
  assert.deepEqual(await agent('b', { action: 'search' }), [])
  await assert.rejects(agent('b', { action: 'remove', ...first }), /changed/)
  await assert.rejects(agent('a', { action: 'download', ...first }), /invalid/)
  files.set(path, '# Second')
  const second = await (await api({ action: 'update', ...first })).json()
  assert.equal((await agent('a', { action: 'search' }))[0].title, 'Second')
  await agent('a', { action: 'remove', ...second })
  assert.deepEqual(await (await api({ action: 'search' })).json(), [])
})

test('download preserves binary bytes, invalid calls and stale writes fail closed', async t => {
  const { api, files } = setup(t)
  assert.equal((await api({}, 'text/plain')).status, 415)
  assert.equal((await api({ action: 'search', query: 'x'.repeat(257) })).status, 400)
  const path = '/a/file.bin'
  files.set(path, Buffer.from([0, 0xff, 0x80, 10]))
  const ref = await (await api({ action: 'save', sessionId: 'a', path })).json()
  const response = await api({ action: 'download', ...ref })
  assert.equal(response.headers.get('content-disposition'), 'attachment')
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), files.get(path))
  assert.equal((await api({ action: 'remove', id: ref.id })).status, 409)
})

const empty = { version: 0, state: null }
const note = { fields: [[0, 'private field'], [1, false], [3, [0, 2]]], storage: [['key', 'private note']] }
const conflict = { message: 'changed', status: 409 }

test('only the owner can resolve a stored origin, without reading bytes or updating the snapshot', async t => {
  const { files, backend, run, api, agent, restart } = setup(t, true)
  const path = '/a/验收 #1.html'
  files.set(path, '<input>')
  const ref = await run('save', { sessionId: 'a', path })
  await run('autosave', { ...ref, version: 0, state: note })
  restart()
  files.set(path, 'new version')
  backend.readBytes = async () => assert.fail('opening the source must not take another snapshot')
  const request = { ...ref, action: 'origin', file: true, sessionId: 'b', path: '/b/other' }
  const result = await api(request)
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { sessionId: 'a', path })
  assert.equal((await api({ ...request, file: 'true' })).status, 400)
  assert.equal((await api({ ...request, revision: 'stale' })).status, 409)
  await assert.rejects(agent('a', request), /invalid/)
  await assert.rejects(agent('b', request), conflict)
  assert.equal('session' in (await run('search'))[0], false)
  assert.deepEqual(await run('progress', ref), { version: 1, state: note })
  assert.equal(Buffer.from(await run('download', ref)).toString(), '<input>')
})

test('a missing file still permits the session, a missing session leaves the favorite available', async t => {
  const { files, backend, run } = setup(t)
  const path = '/a/file.html'
  files.set(path, 'saved')
  const ref = await run('save', { sessionId: 'a', path })
  files.clear()
  await assert.rejects(run('origin', { ...ref, file: true }), /fileUnavailable/)
  backend.stat = async () => ({ absolutePath: '/b/file.html' })
  await assert.rejects(run('origin', { ...ref, file: true }), /fileUnavailable/)
  assert.deepEqual(await run('origin', { ...ref, file: false }), { sessionId: 'a', path })
  backend.scopeOf = async () => undefined
  for (const file of [true, false]) await assert.rejects(run('origin', { ...ref, file }), /sessionUnavailable/)
  assert.equal(Buffer.from(await run('download', ref)).toString(), 'saved')
})

test('a change during the source check invalidates the jump', async t => {
  const { files, backend, run } = setup(t)
  const path = '/a/file.txt'
  files.set(path, 'old')
  const ref = await run('save', { sessionId: 'a', path })
  backend.stat = async () => {
    files.set(path, 'new')
    await run('update', ref)
    return { absolutePath: path }
  }
  await assert.rejects(run('origin', { ...ref, file: true }), conflict)
})

const largeHtml = Buffer.alloc(3.5 * 1024 * 1024, ' ')
largeHtml.write('<title>集中验收</title><textarea>unindexed</textarea>')

test('large HTML supports preview, title search and progress without indexing the body', async t => {
  const { files, run } = setup(t)
  const path = '/a/check.HTM'
  files.set(path, largeHtml)
  const ref = await run('save', { sessionId: 'a', path })
  const [item] = await run('search')
  assert.equal(kind(item), 'html')
  assert.deepEqual(await run('search', { query: '集中验收' }), [item])
  assert.deepEqual(await run('search', { query: 'unindexed' }), [])
  await run('autosave', { ...ref, version: 0, state: note })
  files.set(path, '<title>Changed</title>')
  assert.equal((await run('update', ref)).archived, true)
  const copy = (await run('search')).find(row => row.historical)
  assert.equal(kind(copy), 'html')
  assert.deepEqual((await run('progress', copy)).state, note)
  assert.ok(largeHtml.equals(await run('download', copy)))
})

test('legacy large HTML reopens from stored bytes without refreshing the source or revision', async t => {
  const ref = { id: 'legacy', revision: 'r1' }
  const { run, restart } = setup(t, true, filename => {
    openLibrary(filename, {}).close()
    const db = new DatabaseSync(filename)
    db.prepare(`INSERT INTO favorites VALUES('legacy','r1','a','/a/old.html','/a','old.html','html','',?,1,2,0,NULL,?)`)
      .run(largeHtml.length, largeHtml)
    db.close()
  })
  const [item] = await run('search')
  assert.equal(kind(item), 'html')
  assert.equal(item.title, '集中验收')
  assert.equal(item.updated, 2)
  assert.deepEqual(await run('search', { query: 'unindexed' }), [])
  await run('autosave', { ...ref, version: 0, state: note })
  restart()
  assert.deepEqual(await run('progress', ref), { version: 1, state: note })
  assert.ok(largeHtml.equals(await run('download', ref)))
})

test('large HTML requires valid UTF-8 throughout and no NUL, other text retains the index limit', async t => {
  const { files, run, restart } = setup(t, true)
  for (const [path, data] of [['/a/nul.html', Buffer.concat([largeHtml, Buffer.of(0)])],
    ['/a/bad.htm', Buffer.concat([largeHtml, Buffer.of(0xff)])], ['/a/large.txt', largeHtml]]) {
    files.set(path, data)
    const ref = await run('save', { sessionId: 'a', path })
    await assert.rejects(run('progress', ref), /invalid/)
  }
  restart()
  for (const item of await run('search')) {
    assert.equal(kind(item), 'binary')
    assert.equal(item.title, '')
    await assert.rejects(run('progress', item), /invalid/)
  }
})

test('progress uses independent CAS, survives restart and never leaks through tool, search or raw download', async t => {
  const { files, api, run, agent, restart } = setup(t, true)
  const path = '/a/note.HTM'
  const html = '<title>First</title><textarea></textarea>'
  files.set(path, html)
  const ref = await run('save', { sessionId: 'a', path })
  assert.deepEqual(await (await api({ action: 'progress', ...ref })).json(), empty)
  const save = { action: 'autosave', ...ref, version: 0, state: note }
  assert.deepEqual(await (await api(save)).json(), { version: 1 })
  assert.equal((await api(save)).status, 409)
  restart()
  assert.deepEqual(await run('progress', ref), { version: 1, state: note })
  assert.deepEqual({ ...await run('status', { path }) }, ref)
  assert.equal(Buffer.from(await run('download', ref)).toString(), html)
  assert.deepEqual(await run('search', { query: 'private' }), [])
  assert.doesNotMatch(JSON.stringify(await agent('a', { action: 'search' })), /private|storage|fields|state/)
  await assert.rejects(agent('a', { action: 'progress', ...ref }), /invalid/)
  await assert.rejects(agent('a', { ...save, version: 1, state: null }), /invalid/)
  assert.deepEqual(await run('update', ref), { ...ref, unchanged: true })
  assert.deepEqual(await run('progress', ref), { version: 1, state: note })
  assert.equal((await run('search')).length, 1)
})

test('tool update archives filled HTML, keeping an independent editable copy outside the source star', async t => {
  const { files, agent, run } = setup(t)
  const path = '/a/form.html'
  const first = '<title>Checklist</title><input>'
  files.set(path, first)
  const ref = await run('save', { sessionId: 'a', path })
  await run('autosave', { ...ref, version: 0, state: note })
  files.set(path, '<title>Updated</title>')
  const next = await agent('a', { action: 'update', ...ref })
  assert.equal(next.archived, true)
  assert.equal(next.id, ref.id)
  assert.notEqual(next.revision, ref.revision)
  await assert.rejects(run('progress', ref), conflict)
  await assert.rejects(run('autosave', { ...ref, version: 1, state: null }), conflict)
  assert.deepEqual(await run('progress', next), empty)
  const all = await run('search')
  assert.equal(all.length, 2)
  const old = all.find(row => row.historical)
  assert.notEqual(old.id, next.id)
  assert.equal(old.path, path)
  assert.deepEqual(await run('origin', { ...old, file: true }), { sessionId: 'a', path })
  assert.match(old.name, /^form - \d{4}-\d\d-\d\d .*\.html$/)
  assert.match(old.title, /^Checklist - \d{4}-/)
  assert.equal(Buffer.from(await run('download', old)).toString(), first)
  const saved = await run('progress', old)
  assert.deepEqual(saved.state, note)
  const state = { fields: [], storage: [['a', 'edited']] }
  await run('autosave', { ...old, version: saved.version, state })
  await assert.rejects(run('update', old), /invalid/)
  assert.deepEqual(await run('progress', next), empty)
  await run('remove', next)
  assert.equal(await run('status', { path }), null)
  assert.deepEqual((await run('progress', old)).state, state)
  const fresh = await run('save', { sessionId: 'a', path })
  await run('remove', old)
  assert.deepEqual({ ...await run('status', { path }) }, fresh)
  assert.equal((await run('search')).length, 1)
})

test('autosave validates HTML, state types, versions and UTF-8 encoded size before committing', async t => {
  const { run, files, api } = setup(t)
  for (const [path, content] of [['/a/a.md', '# text'], ['/a/b.html', Buffer.of(0)]]) {
    files.set(path, content)
    const ref = await run('save', { sessionId: 'a', path })
    await assert.rejects(run('progress', ref), /invalid/)
    await assert.rejects(run('autosave', { ...ref, state: note, version: 0 }), /invalid/)
  }
  const path = '/a/a.html'
  files.set(path, '<input>')
  const ref = await run('save', { sessionId: 'a', path })
  for (const state of [undefined, {}, { fields: {}, storage: [] }, { ...note, other: 1 },
    { ...note, fields: [[-1, true]] }, { ...note, fields: [[0, [0, -1]]] }, { ...note, fields: [[1, 0]] },
    { ...note, fields: [[0, false], [0, true]] }, { ...note, storage: [[1, '']] }, { ...note, storage: [['x', {}]] }]) {
    await assert.rejects(run('autosave', { ...ref, state, version: 0 }), /invalid/)
  }
  for (const version of [null, -1, 1.1, '1']) await assert.rejects(run('autosave', { ...ref, state: note, version }), /invalid/)
  const state = { fields: [[0, '大'.repeat(180000)]], storage: [] }
  const response = await api({ action: 'autosave', ...ref, version: 0, state })
  assert.equal(response.status, 413)
  assert.deepEqual(await response.json(), { error: 'progressLimit' })
  assert.deepEqual(await run('progress', ref), empty)
})

test('cleared progress prevents stale resurrection and creates no copy on refresh', async t => {
  const { run, files } = setup(t)
  const path = '/a/form.html'
  files.set(path, '<input>')
  let ref = await run('save', { sessionId: 'a', path })
  for (const state of [null, { fields: [], storage: [] }]) {
    await run('autosave', { ...ref, state: note, version: 0 })
    await run('autosave', { ...ref, state, version: 1 })
    assert.deepEqual(await run('progress', ref), { version: 2, state: null })
    await assert.rejects(run('autosave', { ...ref, state: note, version: 0 }), conflict)
    files.set(path, files.get(path) + '<br>')
    ref = await run('update', ref)
    assert.equal((await run('search')).length, 1)
    assert.deepEqual(await run('progress', ref), empty)
  }
})

test('in-flight refresh preserves a racing save and rejects competing refreshes', async t => {
  const { run, files } = setup(t)
  const path = '/a/form.html'
  files.set(path, 'old')
  const ref = await run('save', { sessionId: 'a', path })
  files.set(path, 'new')
  const results = await Promise.allSettled([
    run('update', ref), run('update', ref), run('autosave', { ...ref, version: 0, state: note }),
  ])
  assert.equal(results[0].value.archived, true)
  assert.equal(results[1].reason.status, 409)
  assert.equal(results[2].value.version, 1)
  const rows = await run('search')
  assert.equal(rows.length, 2)
  assert.deepEqual((await run('progress', rows.find(r => r.historical))).state, note)
})

test('v0.1 database opens intact; failed replacement rolls back history and progress transfer', async t => {
  const path = '/a/old.html'
  const ref = { id: 'legacy', revision: 'r1' }
  const { run, files } = setup(t, true, filename => {
    const db = new DatabaseSync(filename)
    db.exec(`CREATE TABLE favorites (
      id TEXT PRIMARY KEY, revision TEXT NOT NULL, session TEXT NOT NULL,
      path TEXT UNIQUE NOT NULL, workspace TEXT NOT NULL, name TEXT NOT NULL,
      ext TEXT NOT NULL, title TEXT NOT NULL, size INTEGER NOT NULL,
      created INTEGER NOT NULL, updated INTEGER NOT NULL, textFile INTEGER NOT NULL,
      body TEXT, data BLOB NOT NULL
    );
    INSERT INTO favorites VALUES('legacy','r1','a','/a/old.html','/a','old.html','html','',3,1,1,1,'old',X'6F6C64');
    CREATE TRIGGER fail_replace BEFORE UPDATE ON favorites BEGIN SELECT RAISE(ABORT,'forced failure'); END;`)
    db.close()
  })
  assert.deepEqual({ ...await run('status', { path }) }, ref)
  assert.deepEqual(await run('progress', ref), empty)
  await run('autosave', { ...ref, version: 0, state: note })
  files.set(path, 'new')
  await assert.rejects(run('update', ref), /forced failure/)
  assert.deepEqual(await run('progress', ref), { version: 1, state: note })
  assert.equal(Buffer.from(await run('download', ref)).toString(), 'old')
  assert.equal((await run('search')).length, 1)
})
