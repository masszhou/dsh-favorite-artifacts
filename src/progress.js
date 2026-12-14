// A detached reader may still have an in-flight write when it is opened again.
// Keep only dirty drafts and pending requests outside the component lifetime.
export function progressStore(call) {
  const pending = new Map()
  const readers = new Map()
  function attach(ref, capture) {
    readers.set(ref.revision, capture)
    return () => readers.delete(ref.revision)
  }
  function discard(record) {
    clearTimeout(record.timer)
    record.dirty = false
    pending.delete(record.ref.revision)
  }
  async function load(ref, signal) {
    const existing = pending.get(ref.revision)
    if (existing) return existing
    const saved = await call('progress', ref, signal)
    return pending.get(ref.revision) || { ref, ...saved, dirty: false }
  }
  function flush(record) {
    clearTimeout(record.timer)
    if (record.running) return record.running
    if (!record.dirty) return Promise.resolve()
    record.running = (async () => {
      while (record.dirty) {
        const { state, version } = record
        if (new TextEncoder().encode(JSON.stringify(state)).length > 512 * 1024) throw Error('progressLimit')
        const result = await call('autosave', { ...record.ref, version, state })
        record.version = result.version
        if (record.state === state) record.dirty = false
      }
      pending.delete(record.ref.revision)
      record.error = null
      record.notify?.('synced')
    })().catch(error => {
      record.error = error
      record.notify?.('failed')
      throw error
    }).finally(() => { record.running = null })
    return record.running
  }
  function edit(record, state) {
    record.state = state
    record.dirty = true
    record.error = null
    pending.set(record.ref.revision, record)
    record.notify?.('saving')
    clearTimeout(record.timer)
    record.timer = setTimeout(() => { flush(record).catch(() => {}) }, 240)
  }
  async function settle(ref) {
    const capture = readers.get(ref.revision)
    if (capture) await capture()
    const record = pending.get(ref.revision)
    if (record) await flush(record)
  }
  function drain() {
    for (const record of pending.values()) flush(record).catch(() => {})
  }
  return { load, edit, flush, settle, drain, attach, discard, hasPending: () => pending.size !== 0 }
}
