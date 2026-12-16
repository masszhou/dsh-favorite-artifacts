import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileAddress, openOrigin } from '../src/origin.js'

const target = { sessionId: 'original', path: '/work/验收 #1.html' }

function client() {
  const events = []
  const controller = new AbortController()
  const services = {
    uiWorkspace: { openSession(id) { events.push(id) } },
    sidebarRight: {
      mounted: { getSnapshot: () => target.sessionId },
      openResource(address, options) { events.push([address, options]) },
    },
  }
  const go = (file = true) => openOrigin({ get: key => services[key] }, target, file, controller.signal)
  return { go, events, services, controller }
}

test('session file addresses preserve absolute paths, drive letters and reserved characters', () => {
  assert.equal(fileAddress('s/1', '/work/验收 #1.html'),
    'dsh-resource://file/session/s%2F1//work/%E9%AA%8C%E6%94%B6%20%231.html')
  assert.equal(fileAddress('s', 'C:\\work\\100% ?.txt'), 'dsh-resource://file/session/s/C:/work/100%25%20%3F.txt')
})

test('a cold session opens first, then its file is revealed once the sidebar is ready', async () => {
  const { go, events, services } = client()
  const sidebar = services.sidebarRight
  let ready = false
  sidebar.mounted.getSnapshot = () => ready ? target.sessionId : undefined
  const open = sidebar.openResource
  sidebar.openResource = () => {
    sidebar.openResource = open
    throw Error('sidebarRight: no session surface is mounted')
  }
  const pending = go()
  assert.deepEqual(events, ['original'])
  ready = true
  await pending
  assert.deepEqual(events, ['original', [fileAddress(target.sessionId, target.path), { destination: 'sidebar' }]])
})

test('an intervening session switch, global panel or plugin disposal cancels a pending tab', async () => {
  for (const next of ['another', undefined, 'dispose']) {
    const { go, events, services, controller } = client()
    const sidebar = services.sidebarRight
    sidebar.openResource = () => {
      events.push('attempt')
      if (next === 'dispose') controller.abort()
      else sidebar.mounted.getSnapshot = () => next
      throw Error('sidebarRight: no session surface is mounted')
    }
    await go()
    assert.deepEqual(events, ['original', 'attempt'])
  }
})

test('an unavailable sidebar allows conversation-only navigation and archived sessions remain closed', async () => {
  const { go, events, services } = client()
  delete services.sidebarRight
  await assert.rejects(go(), /navigationUnavailable/)
  services.workspaces = { list: { getSnapshot: () => ({ archivedSessionIds: ['original'] }) } }
  await assert.rejects(go(false), /sessionArchived/)
  delete services.workspaces
  await go(false)
  assert.deepEqual(events, ['original'])
})

test('navigation rejection and unsupported file claims are surfaced without repeated opens', async () => {
  const { go, events, services } = client()
  services.sidebarRight.openResource = () => { events.push('claim'); throw Error('unsupported') }
  await assert.rejects(go(), /previewUnavailable/)
  services.uiWorkspace.openSession = () => { throw Error('gone') }
  await assert.rejects(go(), /sessionUnavailable/)
  assert.deepEqual(events, ['original', 'claim'])
})
