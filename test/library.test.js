import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { openLibrary } from '../library.js'
import { routes, tool } from '../index.js'

function setup(t, persist = false) {
  const files = new Map()
  const backend = {
    async scopeOf(sessionId) { return { workspaceRoot: '/' + sessionId, sessionId } },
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
  let db = openLibrary(filename, backend)
  const signal = new AbortController().signal
  const run = (action, args) => db.run({ action, ...args }, signal)
  const api = (body, type = 'application/json') => routes(db).fetch(new Request('https://localhost/api/favorite-artifacts', {
    method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body),
  }))
  const agent = async (id, args) => JSON.parse(await tool(db).execute(args, { agent: { id }, signal }))
  t.after(() => db.close())
  return { files, run, api, agent, restart() { db.close(); db = openLibrary(filename, backend) } }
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
