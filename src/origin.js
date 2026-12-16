// Match DSH's sessionFileAddress. A POSIX absolute path keeps its leading
// slash after the session separator, and each component is encoded once.
export function fileAddress(sessionId, path) {
  const encode = part => encodeURIComponent(part).replace(/%3A/gi, ':')
  return 'dsh-resource://file/session/' + encode(sessionId) + '/' +
    path.replaceAll('\\', '/').split('/').map(encode).join('/')
}

// The panel unmounts as soon as openSession reveals the conversation. The
// sidebar's mounted id changes before React installs the corresponding surface.
// Keep the handoff alive only for that selection and this plugin instance.
export async function openOrigin(ctx, { sessionId, path }, file, lifetime) {
  if (lifetime.aborted) return
  const workspace = ctx.get('uiWorkspace')
  const sidebar = file && ctx.get('sidebarRight')
  if (!workspace?.openSession || (file && (!sidebar?.mounted?.getSnapshot || !sidebar.openResource))) {
    throw Error('navigationUnavailable')
  }
  if (ctx.get('workspaces')?.list?.getSnapshot()?.archivedSessionIds?.includes(sessionId)) {
    throw Error('sessionArchived')
  }
  const address = file && fileAddress(sessionId, path)
  try { workspace.openSession(sessionId) } catch { throw Error('sessionUnavailable') }
  if (!file) return

  // A cold tab can need another render before openResource works. Never
  // redirect a later selection or retry a resource claim error.
  let selected = false
  for (let attempt = 0; attempt < 50; attempt++) {
    if (lifetime.aborted) return
    const mounted = sidebar.mounted.getSnapshot()
    if (mounted !== sessionId && (selected || mounted !== undefined)) return
    if (mounted === sessionId) {
      selected = true
      try {
        sidebar.openResource(address, { destination: 'sidebar' })
        return
      } catch (error) {
        if (error.message !== 'sidebarRight: no session surface is mounted') break
      }
    }
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  throw Error('previewUnavailable')
}
