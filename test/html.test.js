import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { unzipSync } from 'fflate'
import { exportHtml, htmlPreview, isolatedStorage } from '../src/html.js'
import { archive } from '../src/files.js'
import { progressStore } from '../src/progress.js'

const bytes = s => new TextEncoder().encode(s)
const text = data => new TextDecoder().decode(data)
const source = bytes(`<!doctype html><html lang="de"><head><title>Notes</title></head><body>
<input type="checkbox"><input type="radio" checked><input value="old">
<textarea>first</textarea><select multiple><option selected>A</option><option>B</option></select>
<div contenteditable="true">Edit me</div><a href="https://example.org">Link</a>
<input type="password"><input type="file"><input type="hidden"></body></html>`)
const filled = { fields: [[0,true],[1,false],[2,'<"&'],[3,'next\n</textarea>'],[4,[1]],[5,'<b>hi</b>']], storage: [] }

test('clean HTML exports are byte-identical; filled files contain static, escaped controls and links', () => {
  assert.equal(exportHtml(source, null), source)
  assert.equal(exportHtml(source, {fields:[],storage:[]}), source)
  const html = text(exportHtml(source, filled))
  assert.match(html, /<html lang="de">/)
  assert.match(html, /<input type="checkbox" checked=""><input type="radio"><input value="&lt;&quot;&amp;">/)
  assert.match(html, /<textarea>next\n&lt;\/textarea&gt;<\/textarea>/)
  assert.match(html, /<option>A<\/option><option selected="">B<\/option>/)
  assert.match(html, /&lt;b&gt;hi&lt;\/b&gt;/)
  assert.match(html, /href="https:\/\/example.org"/)
  assert.doesNotMatch(html, /<script/)
  const invalid = { fields: [[6,'secret'],[7,'secret'],[8,'secret']], storage: [] }
  assert.doesNotMatch(text(exportHtml(source, invalid)), /secret/)
})

test('filtered ZIP uses the same filled HTML as individual export', async () => {
  const snapshots = [null, filled].map((state,i) => ({state, size:source.length, name:`n${i}.html`}))
  const zip = unzipSync(await archive(snapshots, item => exportHtml(source, item.state)))
  assert.deepEqual(zip['n0.html'],source)
  assert.deepEqual(zip['n1.html'],exportHtml(source, filled))
})

test('storage is separate per snapshot, handles key and property APIs, and signals real changes only', () => {
  const changes = []
  const a = isolatedStorage([['memo','hi']], entries => changes.push(entries))
  const b = isolatedStorage([], () => {})
  assert.equal(a.getItem('memo'), 'hi')
  assert.equal(b.memo, undefined)
  a.memo = 'hi'
  assert.equal(changes.length, 0)
  a.count = 2
  assert.equal(a.getItem('count'),'2')
  assert.equal(a.key(1),'count')
  delete a.count
  assert.deepEqual(Object.keys(a), ['memo'])
  a.clear()
  assert.deepEqual(changes.at(-1),[])
  assert.equal(a.length, 0)
})

test('untrusted input cannot end the bridge script, and HTML exports never include the DSH bridge', () => {
  const attack = '</script><script>alert(1)</script>'
  const state = { fields: [[0,attack]], storage: [['s',attack]] }
  const html = htmlPreview('<input>',state,'abcd',false)
  assert.match(html, /script-src 'nonce-abcd'/)
  assert.doesNotMatch(html, /script-src 'unsafe-inline'/)
  assert.equal(html.match(/<\/script>/g).length, 1)
  assert.ok(!html.includes(attack))
  const exported = text(exportHtml(source,state))
  assert.ok(!exported.includes(attack))
  assert.doesNotMatch(exported,/postMessage/)
  assert.match(exported,/localStorage/)
  assert.equal(exported.match(/<\/script>/g).length, 1)
})

test('minified bridge compiles without build-time closures and keeps storage isolated', async () => {
  const result = await build({entryPoints:['src/html.js'], bundle:true,minify:true,write:false,format:'esm',target:'es2022'})
  const mod = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
  const preview = mod.htmlPreview('<input>', null, 'abcd', false)
  const script = preview.match(/<script nonce="abcd">([\s\S]*?)<\/script>/)[1]
  assert.doesNotThrow(() => Function(script))
  const exported = text(mod.exportHtml(source, {fields:[],storage:[['k','v']]}))
  const restore = exported.match(/<script>([\s\S]*?)<\/script>/)[1]
  const scope = {}
  Function('window',restore)(scope)
  assert.equal(scope.localStorage.getItem('k'),'v')
})

test('immediate update/export drains pending edits in order, even while saving', async () => {
  const ref = {id:'a',revision:'r'}
  const writes = []
  const store = progressStore(async (action,args) => {
    if (action === 'progress') return { version:0, state:null }
    writes.push(args)
    return { version:args.version + 1 }
  })
  const record = await store.load(ref)
  store.edit(record,filled)
  const pending = store.settle(ref)
  assert.equal(store.hasPending(),true)
  const cleared = { fields:[], storage:[] }
  store.edit(record,cleared)
  await pending
  assert.deepEqual(writes.map(w => w.version),[0,1])
  assert.equal(writes[1].state,cleared)
  assert.equal(store.hasPending(),false)
})

test('failed writes retain the draft and block stale exports until retry succeeds', async () => {
  const ref = {id:'a',revision:'r'}
  let fail = true
  const store = progressStore(async action => {
    if (action === 'progress') return { version:0, state:null }
    if (fail) throw Error('network')
    return { version:1 }
  })
  const record = await store.load(ref)
  store.edit(record, filled)
  await assert.rejects(store.settle(ref), /network/)
  assert.equal((await store.load(ref)).state,filled)
  fail = false
  await store.settle(ref)
  assert.equal(record.version,1)
  assert.equal(store.hasPending(),false)
})

test('static control identifiers match export positions, including excluded controls', () => {
  const html = htmlPreview('<input type="password"><select></select><div contenteditable>Notes</div>',null,'ab12',false)
  assert.match(html, /<input type="password" data-dfa-ab12="0">/)
  assert.match(html, /<select data-dfa-ab12="1">/)
  assert.match(html, /<div contenteditable="" data-dfa-ab12="2">/)
})

test('capture completes before update; conflicted draft can be discarded to re-read the other tab', async () => {
  const ref = {id:'a',revision:'r'}
  const store = progressStore(async action => {
    if (action === 'progress') return { version:2, state:null }
    throw Error('changed')
  })
  const record = await store.load(ref)
  const detach = store.attach(ref, async () => { await Promise.resolve(); store.edit(record,filled) })
  await assert.rejects(store.settle(ref), /changed/)
  assert.equal((await store.load(ref)).state, filled)
  detach()
  store.discard(record)
  assert.equal(store.hasPending(),false)
  assert.equal((await store.load(ref)).state, null)
})
