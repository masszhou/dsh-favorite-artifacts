import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync } from 'fflate'
import { archive, filterItems, documentSource, kind, safeName } from '../src/files.js'

test('filter and sort are independent of creation order and do not mutate the source', () => {
  const rows = [
    { name: 'b.md', workspace: 'A', ext: 'md', created: 1, size: 2 },
    { name: 'c.htm', workspace: 'B', ext: 'htm', created: 2, size: 3 },
    { name: 'a.md', workspace: 'A', ext: 'md', created: 3, size: 1 },
  ]
  assert.deepEqual(filterItems(rows, 'md', 'A', 'name'), [rows[2], rows[0]])
  assert.deepEqual(filterItems(rows, null, '', 'size'), [rows[1], rows[0], rows[2]])
  assert.equal(filterItems(rows, null, '', 'oldest')[0].name, 'b.md')
})

test('ZIP preserves colliding and Unicode names, binary content and guards against oversized exports', async () => {
  const input = ['a.md', 'A.md', 'A (2).md', '结果.html'].map((name, i) => ({ name, size: 1, i }))
  const zip = await archive(input, async item => Uint8Array.of(item.i))
  const files = unzipSync(zip)
  assert.deepEqual(Object.keys(files), ['a.md', 'A (2).md', 'A (2) (2).md', '结果.html'])
  assert.deepEqual(files['结果.html'], Uint8Array.of(3))
  assert.equal(safeName('..'), 'file')
  assert.equal(safeName('con.txt'), '_con.txt')
  await assert.rejects(archive([{ size: 129 * 1024 * 1024 }]), /zipLimit/)
})

test('Markdown tables and code render with deny-by-default CSP; scripts require HTML opt-in', () => {
  const md = documentSource('markdown', '# 标题\n\n| A | B |\n|---|---|\n|1|2|\n\n`ok`', true, {})
  assert.match(md, /<h1>标题<\/h1>/)
  assert.match(md, /<table>/)
  assert.match(md, /<code>ok<\/code>/)
  assert.doesNotMatch(md, /script-src/)
  assert.match(documentSource('html', '', true), /script-src 'unsafe-inline'/)
  assert.doesNotMatch(documentSource('html', '', false), /script-src/)
  assert.equal(kind({ textFile: 1, ext: 'htm' }), 'html')
  assert.equal(kind({ textFile: 0, ext: 'docx' }), 'binary')
})
