import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, realpathSync, readFileSync, statSync, existsSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, basename, join } from 'node:path'
import { storageService } from '../storage.js'
import { routes, tool } from '../index.js'

function setup(t, persist) {
  const base = realpathSync(tmpdir())
  const root = mkdtempSync(join(base, 'dfa-location-'))
  const source = join(root, 'original')
  const target = join(root, 'new folder', 'notes')
  const filename = 'default.sqlite'
  const path = join(source, filename)
  const next = join(target, filename)
  let content = '<input>'
  const files = {
    async scopeOf() { return { workspaceRoot: '/test' } },
    async readBytes() { return { absolutePath: '/test/input.html', data: Buffer.from(content), eof: true } },
  }
  let service, saved
  function start(directory) {
    service?.close()
    service = storageService({ directory, defaultDirectory: source, filename, files,
      persist: persist === undefined ? async dir => { saved = dir; start(dir) } : persist })
  }
  const signal = new AbortController().signal
  const run = (action, args) => service.run({ action, ...args }, signal)
  const move = () => run('relocate', { directory: target, from: path })
  const request = async body => routes(service).fetch(new Request('https://localhost/api/favorite-artifacts', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  const agent = args => tool(service).execute(args, { agent: { id: 'a' }, signal })
  start()
  t.after(() => {
    service.close()
    assert.equal(dirname(realpathSync(root)), base)
    assert.match(basename(root), /^dfa-location-[a-zA-Z0-9]{6}$/)
    rmSync(root, { recursive: true })
  })
  return { source, target, path, next, run, start, move, request, agent,
    restart: () => start(saved), change: value => { content = value } }
}

const input = { sessionId: 'a', path: '/test/input.html' }
const state = { fields: [[0, '笔记']], storage: [['progress','1']] }

test('owner sees the active database; verified migration preserves historical copies, input, and the original', async t => {
  const { source, target, path, next, run, request, restart, change, start } = setup(t)
  assert.deepEqual(await (await request({action:'location'})).json(), {path, directory:source, available:true, editable:true, moving:false})
  const ref = await run('save', input)
  await run('autosave', { ...ref, version:0, state })
  change('<input><p>new</p>')
  const current = await run('update', ref)
  const rows = await run('search')
  const history = rows.find(row => row.historical)
  const response = await request({ action: 'relocate', from: path, directory:target })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).path, next)
  assert.equal((await run('location')).path, next)
  restart()
  assert.deepEqual(await run('search'), rows)
  assert.deepEqual((await run('progress', history)).state, state)
  assert.equal(Buffer.from(await run('download', current)).toString(), '<input><p>new</p>')
  if (process.platform !== 'win32') assert.equal(statSync(next).mode & 0o077, 0)
  await run('remove', history)
  start(source)
  assert.deepEqual(await run('search'), rows)
})

test('stale requests, invalid paths, symlink aliases, and existing databases cannot overwrite another library', async t => {
  const { path, target, next, run, move, source } = setup(t)
  for (const directory of ['','../notes','./test',null,'/x\0y']) {
    await assert.rejects(run('relocate', { directory, from:path }), /absoluteDirectory/)
  }
  await assert.rejects(run('relocate', {directory:target,from:next}), /locationChanged/)
  assert.equal(existsSync(target),false)
  assert.equal((await run('relocate', {directory:source,from:path})).path,path)
  mkdirSync(target,{recursive:true})
  symlinkSync(source,join(target,'alias'),'dir')
  assert.equal((await run('relocate',{directory:join(target,'alias'),from:path})).path,path)
  writeFileSync(next,'keep')
  await assert.rejects(move(),/destinationExists/)
  assert.equal(readFileSync(next,'utf8'),'keep')
  assert.equal((await run('location')).path,path)
})

test('profile rejection keeps the old database live and restores writes',async t => {
  const {move,run,path} = setup(t, async () => { throw Error('rejected') })
  const ref = await run('save', input)
  await assert.rejects(move(), /configFailed/)
  assert.equal((await run('location')).path,path)
  await run('autosave', {...ref,version:0,state})
  assert.deepEqual((await run('progress',ref)).state,state)
})

test('no persistence without an editor; agents cannot authorize moving or obtain paths', async t => {
  const {run,move,agent,target,path} = setup(t, null)
  assert.equal((await run('location')).editable,false)
  await assert.rejects(move(), /noEditor/)
  await assert.rejects(agent({action:'location'}), /invalid/)
  await assert.rejects(agent({action:'relocate',directory:target,from:path}), /invalid/)
  assert.equal(existsSync(target),false)
})

test('missing custom mount does not silently initialize another database',async t => {
  const {target,run,start} = setup(t)
  start(target)
  assert.equal((await run('location')).available,false)
  await assert.rejects(run('search'), /locationOffline/)
  assert.equal(existsSync(target),false)
})

test('overlapping writes and moves are rejected until the switch finishes',async t => {
  const {run,move} = setup(t, async () => {throw Error('rejected')})
  const saving = run('save', input)
  await assert.rejects(move(), /storageBusy/)
  await saving
  const changing = move()
  assert.equal((await run('location')).moving,true)
  await assert.rejects(run('save',input),/storageBusy/)
  await assert.rejects(move(), /storageBusy/)
  await assert.rejects(changing, /configFailed/)
})
