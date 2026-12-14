import { homedir } from 'node:os'
import { join } from 'node:path'
import { Fault } from './library.js'
import { storageService } from './storage.js'

export const inject = ['connection', 'workspaceFiles', 'tools']

export function routes(library) {
  return {
    path: '/api/favorite-artifacts', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
      try {
        if (request.headers.get('content-type') !== 'application/json') throw new Fault('invalid', 415)
        const args = await request.json().catch(() => { throw new Fault('invalid') })
        const value = await library.run(args, request.signal)
        if (value instanceof Uint8Array) return new Response(value, { headers: {
          ...headers, 'content-type': 'application/octet-stream', 'content-disposition': 'attachment',
        } })
        return Response.json(value, { headers })
      } catch (error) {
        const fault = error instanceof Fault ? error : new Fault('storageError', 500)
        return Response.json({ error: fault.message }, { status: fault.status, headers })
      }
    },
  }
}

export function tool(library) {
  return {
    name: 'favorite_artifact', deferLoading: true,
    description: 'On explicit request only, save or search file snapshots from this session (30 matches max). Update refreshes a live snapshot, preserving saved progress in a historical copy. Remove deletes one snapshot and its progress, never the source.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['action'],
      properties: {
        action: { type: 'string', enum: ['save', 'search', 'update', 'remove'] },
        path: { type: 'string', description: 'File to save.' },
        query: { type: 'string', description: 'Optional search terms.' },
        id: { type: 'string', description: 'Snapshot ID from search for update or remove.' },
        revision: { type: 'string', description: 'Snapshot revision for update or remove.' },
      },
    },
    async execute(args, exec) {
      if (!exec.agent?.id) throw new Error('No current session')
      return JSON.stringify(await library.run(args, exec.signal, exec.agent.id))
    },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
  }
}

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const profile = encodeURIComponent(process.env.DSH_PROFILE || 'default')
  const editor = ctx.get('configEditor')
  const entry = ctx.fiber.entry
  const library = storageService({
    directory: config.storageDirectory,
    defaultDirectory: join(home, 'favorite-artifacts'),
    filename: `${profile}.sqlite`,
    files: ctx.workspaceFiles,
    persist: editor && entry ? target => editor.edit(entry, current => {
      if (current.storageDirectory !== config.storageDirectory) throw new Error('Storage location changed')
      return { ...current, storageDirectory: target }
    }) : null,
  })
  ctx.effect(() => () => library.close())
  ctx.connection.fetch.register(routes(library))
  ctx.tools.register(tool(library))
}
