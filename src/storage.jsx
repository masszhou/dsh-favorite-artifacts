import React, { useEffect, useState } from 'react'
import styles from './storage.css'

export function StorageSettings({ t, call, pending, notify, errorKey }) {
  const [info, setInfo] = useState(null)
  const [directory, setDirectory] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [saved, setSaved] = useState('')
  const [reload, retry] = useState(0)
  useEffect(() => {
    const ctrl = new AbortController()
    setInfo(null)
    fail('')
    call('location', {}, ctrl.signal).then(result => {
      if (ctrl.signal.aborted) return
      setInfo(result)
      setDirectory(result.directory)
    }).catch(e => { if (!ctrl.signal.aborted) fail(errorKey(e)) })
    return () => ctrl.abort()
  }, [reload])

  async function save(event) {
    event.preventDefault()
    if (!info || busy || !directory.trim() || directory.trim() === info.directory) return
    if (pending()) { fail('storageBusy'); return }
    if (!window.confirm(`${t('confirmLocation')}\n\n${directory.trim()}`)) return
    setBusy(true); fail(''); setSaved('')
    let target, failure
    try {
      target = await call('relocate', { directory: directory.trim(), from: info.path })
    } catch (e) { failure = errorKey(e) }
    // Reconciliation can briefly withdraw the route. Retry reads only, never the move.
    let active
    for (const delay of [0, 250, 750]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay))
      try {
        active = await call('location')
        if (!active.moving) break
      } catch { active = null }
    }
    setInfo(active)
    setBusy(false)
    if (!active) { fail('locationChanged'); return }
    if (active.path !== info.path || target) setDirectory(active.directory)
    if (failure) { fail(failure); return }
    if (!active.available || active.moving || active.path !== target.path) { fail('locationChanged'); return }
    setSaved(active.path === info.path ? 'locationSame' : 'locationSaved')
    notify()
  }
  const blocked = !info?.available ? 'locationOffline' : !info.editable ? 'noEditor' : info.moving ? 'storageBusy' : ''
  return <form className="dfa-storage" onSubmit={save}>
    <style>{styles}</style>
    <strong>{t('location')}</strong>
    {info ? <>
      <code dir="ltr">{info.path}</code>
      <label>{t('directory')}
        <input type="text" dir="ltr" value={directory} spellCheck={false} autoComplete="off" disabled={!!blocked || busy}
          onChange={event => { setDirectory(event.target.value); setSaved(''); fail('') }}/>
      </label>
      <div className="dfa-storage-row">
        <span>{t('locationHint')}</span>
        <button type="submit" disabled={!!blocked || busy || !directory.trim() || directory.trim() === info.directory}>
          {t(busy ? 'copying' : 'saveLocation')}
        </button>
      </div>
      {saved && <span role="status">{t(saved)}</span>}
    </> : !error && <span>{t('loading')}</span>}
    {(error || (info && blocked)) && <div role="alert">{t(error || blocked)}
      <button type="button" disabled={busy} onClick={() => { setInfo(null); setSaved(''); retry(i => i + 1) }}>{t('reload')}</button>
    </div>}
  </form>
}
