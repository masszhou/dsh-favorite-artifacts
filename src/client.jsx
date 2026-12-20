import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { archive, documentSource, filterItems, kind, safeName } from './files.js'
import en from '../locale/en.json'
import zh from '../locale/zh.json'
import css from './style.css'
import { exportHtml, htmlPreview } from './html.js'
import { progressStore } from './progress.js'
import { StorageSettings } from './storage.jsx'
import { OriginActions } from './origin-actions.jsx'
import { openOrigin } from './origin.js'

const ID = 'dsh-favorite-artifacts'
const changes = new EventTarget()
const notify = () => changes.dispatchEvent(new Event('change'))
const refOf = ({ id, revision }) => ({ id, revision })
const when = time => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const size = n => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.ceil(n / 1024)} KiB` : `${(n / 1048576).toFixed(1)} MiB`
const errorKey = e => Object.hasOwn(en.ui, e.message) ? e.message : 'network'

async function call(action, args = {}, signal) {
  const res = await fetch('api/favorite-artifacts', {
    method: 'POST', keepalive: action === 'autosave' && JSON.stringify(args).length < 15000, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...args }), signal,
  })
  if (res.status === 403) throw Error('denied')
  if (!res.ok) throw Error((await res.json()).error)
  return action === 'download' ? new Uint8Array(await res.arrayBuffer()) : res.json()
}

const progress = progressStore(call)

async function exportBytes(item, original) {
  const ref = refOf(item)
  const data = original || await call('download', ref)
  if (kind(item) !== 'html') return data
  try { await progress.settle(ref) } catch (e) {
    // An explicit export can rescue the user's local draft after a CAS conflict.
    const draft = await progress.load(ref)
    if (!draft.dirty) throw e
    return exportHtml(data, draft.state)
  }
  const { state } = await call('progress', ref)
  return exportHtml(data, state)
}

function useVersion() {
  const [version, set] = useState(0)
  useEffect(() => {
    const refresh = () => set(v => v + 1)
    changes.addEventListener('change', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      changes.removeEventListener('change', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return version
}

const paths = {
  star: 'M12 2.4 15 8.6 21.9 9.6 17 14.4 18.1 21.2 12 18 5.9 21.2 7 14.4 2.1 9.6 9 8.6Z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
  reload: 'M20 5v6h-6 M20 11a8 8 0 1 0-1.6 6',
  down: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  back: 'M20 12H4m7-7-7 7 7 7',
  file: 'M5 2h9l5 5v15H5z M14 2v6h5 M9 13h6m-6 4h4',
  html: 'M7 6l-5 6 5 6M17 6l5 6-5 6M14 4l-4 16',
  markdown: 'M2 18V6l5 7 5-7v12M18 6v12m-4-4 4 4 4-4',
  image: 'M3 4h18v16H3z M3 17l6-6 5 5 3-3 4 4 M16 9h.2',
}
function Icon({ name = 'star', size = 16, filled }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" fill={filled ? 'currentColor' : 'none'} aria-hidden="true"><path d={paths[name] || paths.file}/></svg>
}

function Star({ absolutePath: path, sessionId, t }) {
  const version = useVersion()
  const [item, setItem] = useState(undefined)
  const [busy, setBusy] = useState(false)
  const [message, show] = useState('')
  const [checking, setChecking] = useState(true)
  useEffect(() => {
    const ctrl = new AbortController()
    call('status', { path }, ctrl.signal).then(result => {
      if (!ctrl.signal.aborted) setItem(result)
    }).catch(e => { if (!ctrl.signal.aborted) show(errorKey(e)) })
      .finally(() => { if (!ctrl.signal.aborted) setChecking(false) })
    return () => ctrl.abort()
  }, [path, version])
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => show(''), 4000)
    return () => clearTimeout(timer)
  }, [message])
  async function toggle() {
    if (item && !window.confirm(t('confirmRemove'))) return
    setBusy(true)
    try {
      if (item === undefined) { show(''); setItem(await call('status', { path })); return }
      if (item) { await progress.settle(item); await call('remove', refOf(item)) }
      setItem(item ? null : await call('save', { sessionId, path }))
      show(item ? 'removed' : 'saved')
      notify()
    } catch (e) { show(errorKey(e)); notify() } finally { setBusy(false) }
  }
  const label = t(checking ? 'loading' : item === undefined ? 'retry' : item ? 'remove' : 'save')
  return <span className="dfa-star"><style>{css}</style>
    <button type="button" title={label} aria-label={label} aria-pressed={!!item} disabled={busy || checking} onClick={toggle}><Icon filled={!!item}/></button>
    {message && <span role="status" onClick={() => show('')}>{t(message)}</span>}
  </span>
}

function download(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  const link = document.createElement('a')
  link.download = safeName(name)
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function HtmlReader({ text, scripts, record, t, reload }) {
  const frame = useRef(null)
  const [ready, setReady] = useState(false)
  const [status, setStatus] = useState(record.dirty ? 'saving' : record.state ? 'synced' : 'autosave')
  const [channel] = useState(() => Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join(''))
  // Rebuilding srcDoc on every save would reset the cursor and the document's JS.
  const [doc] = useState(() => htmlPreview(text, record.state, channel, scripts))
  useLayoutEffect(() => {
    let seq = 0
    const waiting = new Map()
    const detach = progress.attach(record.ref, () => new Promise((resolve, reject) => {
      const flush = ++seq
      const timer = setTimeout(() => { waiting.delete(flush); reject(Error('bridgeError')) }, 2000)
      waiting.set(flush, () => { clearTimeout(timer); resolve() })
      frame.current.contentWindow.postMessage({ channel, flush }, '*')
    }))
    function receive(event) {
      if (event.source !== frame.current?.contentWindow || event.data?.channel !== channel) return
      if (event.data.flushed) {
        waiting.get(event.data.flushed)?.()
        waiting.delete(event.data.flushed)
      } else if (event.data.ready) setReady(true)
      else if (Array.isArray(event.data.state?.fields) && Array.isArray(event.data.state?.storage)) {
        progress.edit(record, event.data.state)
      }
    }
    record.notify = setStatus
    window.addEventListener('message', receive)
    if (record.dirty) progress.flush(record).catch(() => {})
    const timer = setTimeout(() => setReady(v => v || 'timeout'), 5000)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('message', receive)
      detach()
      record.notify = null
      progress.flush(record).catch(() => {})
    }
  }, [channel, record])
  return <div className="dfa-html">
    <div className="dfa-save" role={status === 'failed' ? 'alert' : 'status'}>
      {ready === 'timeout' ? <span className="dfa-error">{t('bridgeError')}</span>
        : status === 'failed' ? <span className="dfa-error">{t('unsaved')} · {t(errorKey(record.error))}
          {record.error?.message === 'changed'
            ? <button onClick={() => { if (window.confirm(t('confirmDiscard'))) { progress.discard(record); reload() } }}>{t('reload')}</button>
            : <button onClick={() => progress.flush(record).catch(() => {})}>{t('retry')}</button>}</span>
        : !ready ? t('loading') : t(status)}
    </div>
    <iframe ref={frame} title={t('preview')} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={doc}/>
  </div>
}

function Preview({ item, t, back, onChange, navigate, show }) {
  const [attempt, retry] = useState(0)
  const [locked, lock] = useState(false)
  const inert = locked ? (React.version.startsWith('18.') ? '' : true) : undefined
  const [loadError, setLoadError] = useState('')
  const [theme, setTheme] = useState(0)
  useEffect(() => {
    const refresh = () => setTheme(n => n + 1)
    changes.addEventListener('theme', refresh)
    return () => changes.removeEventListener('theme', refresh)
  }, [])
  const [data, setData] = useState(null)
  const [record, setRecord] = useState(null)
  const [error, fail] = useState('')
  const [source, setSource] = useState(false)
  const [scripts, setScripts] = useState(false)
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState('')
  const root = useRef(null)
  const pendingOrigin = useRef(null)
  useLayoutEffect(() => () => pendingOrigin.current?.abort(), [])
  const type = kind(item)
  useEffect(() => {
    const ctrl = new AbortController()
    if (type === 'binary') return
    setLoadError('')
    let url
    Promise.all([
      call('download', refOf(item), ctrl.signal),
      type === 'html' ? progress.load(refOf(item), ctrl.signal) : null,
    ]).then(([bytes, saved]) => {
      if (ctrl.signal.aborted) return
      if (type === 'image' || type === 'pdf') {
        const mime = type === 'pdf' ? 'application/pdf' : `image/${item.ext === 'svg' ? 'svg+xml' : item.ext.replace(/^jpg$/, 'jpeg')}`
        url = URL.createObjectURL(new Blob([bytes], { type: mime }))
        setUrl(url)
      }
      setRecord(saved)
      setData(bytes)
    }).catch(e => { if (!ctrl.signal.aborted) setLoadError(errorKey(e)) })
    return () => { ctrl.abort(); if (url) URL.revokeObjectURL(url) }
  }, [item.revision, attempt])
  const text = useMemo(() => item.textFile && data ? new TextDecoder().decode(data) : '', [data])
  const doc = useMemo(() => {
    if (!data || source || type !== 'markdown') return null
    const styles = getComputedStyle(root.current)
    const token = key => styles.getPropertyValue('--dsw-alias-' + key)
    try {
      return documentSource(type, text, scripts, {
        text: token('label-primary'), bg: token('bg-base'), line: token('border-l1'),
        layer: token('bg-layer-2'), link: token('brand-primary'), font: styles.fontFamily,
      })
    } catch { return null }
  }, [data, scripts, source, type, theme])
  async function saveFile() {
    setBusy(true); fail('')
    try { download(await exportBytes(item, data), item.name) }
    catch (e) { fail(errorKey(e)) } finally { setBusy(false) }
  }
  async function visit(action) {
    fail('')
    if (action === 'copy') {
      try { await navigator.clipboard.writeText(item.path); show(t('copiedPath')) }
      catch { fail('copyPathFailed') }
      return
    }
    if (pendingOrigin.current) return
    const ctrl = new AbortController()
    pendingOrigin.current = ctrl
    setBusy(true); lock(true)
    try {
      await progress.settle(item)
      ctrl.signal.throwIfAborted()
      const file = action === 'file'
      const target = await call('origin', { ...refOf(item), file }, ctrl.signal)
      ctrl.signal.throwIfAborted()
      await navigate(target, file)
    } catch (e) {
      // The reader is gone if the file tab failed after a successful session switch.
      if (e.message === 'previewUnavailable') window.alert(t('previewUnavailable'))
      // The mounted reader already reports save failures and clears them on retry.
      else if (!ctrl.signal.aborted && !(record?.notify && record.error === e)) fail(errorKey(e))
    } finally {
      pendingOrigin.current = null
      lock(false); setBusy(false)
    }
  }
  async function change(action) {
    if (action === 'remove' && !window.confirm(t('confirmRemove'))) return
    setBusy(true); fail(''); lock(true)
    try {
      if (action === 'update') await progress.settle(item)
      else if (record) await progress.flush(record)
      const result = await call(action, refOf(item))
      if (result.unchanged) lock(false)
      onChange(action, item, result)
    } catch (e) { lock(false); fail(errorKey(e)) } finally { setBusy(false) }
  }
  return <section className="dfa-reader" ref={root}>
    <header inert={inert}>
      <div className="dfa-actions">
        <button className="dfa-back" onClick={back}><Icon name="back"/>{t('back')}</button>
        <strong title={item.path}>{item.name}</strong>
        <OriginActions busy={busy} t={t} open={visit}/>
        {!item.historical && <button disabled={busy || (!data && type !== 'binary')} onClick={() => change('update')}><Icon name="reload"/>{t('update')}</button>}
        <button disabled={busy || (!data && type !== 'binary')} onClick={saveFile}><Icon name="down"/>{t('export')}</button>
        <button className="dfa-gold" aria-label={t('remove')} title={t('remove')} disabled={busy} onClick={() => change('remove')}><Icon filled/></button>
      </div>
      <div className="dfa-path" title={item.path}>{item.path}</div>
      {!!item.historical && <div className="dfa-origin-message">{t('historyOrigin')}</div>}
      <div className="dfa-actions dfa-meta">
        <span>{t(item.historical ? 'history' : 'snapshot')} · {when(item.updated)} · {size(item.size)}{['markdown','html'].includes(type) && !source && ' · ' + t('singleFile')}</span>
        {type === 'html' && !source && /<script\b|\son[a-z]+\s*=/i.test(text) && <button aria-pressed={scripts} onClick={() => { if (scripts || window.confirm(t('trust'))) setScripts(!scripts) }}>{t(scripts ? 'stop' : 'scripts')}</button>}
        {!!item.textFile && ['markdown','html','image'].includes(type) && <div className="dfa-switch">
          <button aria-pressed={!source} onClick={() => setSource(false)}>{t('preview')}</button>
          <button aria-pressed={source} onClick={() => { setSource(true); setScripts(false) }}>{t('source')}</button>
        </div>}
      </div>
      {error && <div className="dfa-error" role="alert">{t(error)}
        {error === 'fileUnavailable' && <button onClick={() => visit('session')}>{t('openSession')}</button>}
      </div>}
    </header>
    <div className="dfa-content" inert={inert}>
      {type === 'binary' ? <p>{t('binary')}</p>
        : loadError ? <p role="alert">{t(loadError)} <button onClick={() => { retry(n => n+1); notify() }}>{t('retry')}</button></p>
        : !data ? <p>{t('loading')}</p>
        : source || type === 'text' ? <pre>{text}</pre>
        : type === 'image' ? <img src={url} alt={item.name} onError={() => fail('failed')}/>
        : type === 'pdf' ? <iframe title={item.name} src={url}/>
        : type === 'html' && record ? <HtmlReader key={String(scripts)} text={text} scripts={scripts} record={record} t={t}
          reload={() => { setData(null); retry(n => n + 1); notify() }}/>
        : doc ? <iframe title={item.name} sandbox="" referrerPolicy="no-referrer" srcDoc={doc}/>
        : <p>{t('failed')}</p>}
    </div>
  </section>
}

function Library({ t, navigate }) {
  const version = useVersion()
  const [query, setQuery] = useState('')
  const [items, setItems] = useState([])
  const [ext, setExt] = useState(null)
  const [workspace, setWorkspace] = useState('')
  const [sort, setSort] = useState('newest')
  const [id, select] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, fail] = useState('')
  const [zipping, setZipping] = useState(0)
  const [notice, show] = useState('')
  const [wide, setWide] = useState(false)
  const panel = useRef(null)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width > 750))
    observer.observe(panel.current)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => show(''), 4000)
    return () => clearTimeout(timer)
  }, [notice])
  const [reading, read] = useState(false)
  useEffect(() => {
    const ctrl = new AbortController()
    setLoading(true); fail('')
    const timer = setTimeout(async () => {
      try {
        const result = await call('search', { query }, ctrl.signal)
        if (!ctrl.signal.aborted) setItems(result)
      } catch (e) { if (!ctrl.signal.aborted) { setItems([]); fail(errorKey(e)) } }
      finally { if (!ctrl.signal.aborted) setLoading(false) }
    }, query ? 180 : 0)
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [query, version])
  const rows = useMemo(() => filterItems(items, ext, workspace, sort), [items, ext, workspace, sort])
  const selected = rows.find(row => row.id === id)
  const active = wide ? selected || rows[0] : reading && selected
  useEffect(() => { if (!selected) read(false) }, [selected])
  function changed(action, item, result) {
    if (action === 'remove') read(false)
    else select(item.id)
    const message = action === 'remove' ? 'removed' : result.unchanged ? 'unchanged' : result.archived ? 'archived' : 'updated'
    show(`${t(message)} · ${item.name}`)
    notify()
  }
  const extensions = [...new Set(items.map(i => i.ext).concat(ext === null ? [] : [ext]))].sort()
  const spaces = [...new Set(items.map(i => i.workspace).concat(workspace || []))].sort()
  const filtered = query || ext !== null || workspace
  async function exportZip() {
    setZipping(rows.length); fail('')
    try {
      const bytes = await archive(rows, item => exportBytes(item))
      download(bytes, 'favorite-artifacts.zip')
    } catch (e) { fail(errorKey(e)) } finally { setZipping(0) }
  }
  const reset = () => { setQuery(''); setExt(null); setWorkspace('') }
  return <div ref={panel} className="dfa" data-reading={!!active && reading}>
    {notice && <span className="dfa-notice" role="status">{notice}</span>}
    <style>{css}</style>
    <div className="dfa-grid">
      <section className="dfa-list">
        <header>
          <div className="dfa-actions"><strong>{t('title')} <small>{rows.length}</small></strong>
            <button title={t('reload')} aria-label={t('reload')} onClick={notify}><Icon name="reload"/></button>
          </div>
          <label className="dfa-search"><Icon name="search"/><input type="search" maxLength={256} placeholder={t('search')} aria-label={t('search')} value={query} onChange={e => setQuery(e.target.value)}/></label>
          <div className="dfa-filters">
            <select aria-label={t('extension')} value={ext === null ? '' : '.' + ext} onChange={e => setExt(e.target.value ? e.target.value.slice(1) : null)}>
              <option value="">{t('all')}</option>{extensions.map(x => <option key={x} value={'.'+x}>{x ? '.'+x : t('none')}</option>)}
            </select>
            <select aria-label={t('sort')} value={sort} onChange={e => setSort(e.target.value)}>{['newest','oldest','changedAt','name','size'].map(s => <option key={s} value={s}>{t(s)}</option>)}</select>
          </div>
          {spaces.length > 1 || workspace ? <select aria-label={t('workspace')} value={workspace} onChange={e => setWorkspace(e.target.value)}>
            <option value="">{t('allSpaces')}</option>{spaces.map(x => <option key={x} value={x}>{x}</option>)}
          </select> : null}
          {error && <div className="dfa-error" role="alert">{t(error)}</div>}
        </header>
        <div className="dfa-rows" aria-busy={loading}>
          {rows.map(f => <button key={f.id} title={f.path} className="dfa-row" aria-current={f === active} onClick={() => { select(f.id); read(true) }}>
            <Icon name={kind(f)} size={18}/>
            <span><b>{f.historical ? t('history') + ' · ' : ''}{f.title || f.name}</b><span>{f.snippet || (f.title ? f.name : f.workspace.split(/[\\/]/).at(-1))}</span>
              <small>{f.ext ? f.ext.toUpperCase() + ' · ' : ''}{when(sort === 'changedAt' ? f.updated : f.created)} · {size(f.size)}</small></span>
          </button>)}
          {!rows.length && !error && <div className="dfa-blank">
            <Icon size={28}/><strong>{t(loading ? 'loading' : filtered ? 'noResults' : 'empty')}</strong>
            {!loading && (filtered ? <button onClick={reset}>{t('reset')}</button> : <span>{t('hint')}</span>)}
          </div>}
        </div>
        <footer><button disabled={loading || zipping || !rows.length} onClick={exportZip}><Icon name="down"/>{t(zipping ? 'running' : 'zip')} ({zipping || rows.length})</button></footer>
      </section>
      {active ? <Preview key={active.revision} item={active} t={t} onChange={changed} back={() => read(false)} navigate={navigate} show={show}/> : <div className="dfa-placeholder"><Icon size={46}/></div>}
    </div>
  </div>
}

export const inject = ['slots', 'locale']
export function apply(ctx) {
  const lifetime = new AbortController()
  const navigate = (target, file) => openOrigin(ctx, target, file, lifetime.signal)
  ctx.effect(() => {
    function leave(event) {
      if (!progress.hasPending()) return
      progress.drain()
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', leave)
    window.addEventListener('pagehide', progress.drain)
    return () => {
      lifetime.abort()
      window.removeEventListener('beforeunload', leave)
      window.removeEventListener('pagehide', progress.drain)
      progress.drain()
    }
  })
  ctx.effect(() => ctx.locale.register(ID, { en: en.ui, zh: zh.ui }))
  ctx.on('theme/change', () => changes.dispatchEvent(new Event('theme')))
  const t = ctx.locale.bind(ID)
  const seat = (name, options, component) => ctx.slots.inject(name, () => ctx.slots.register({ name, locale: ID, ...options }, component))
  seat('plugins.bundle.config', { key: ID }, ({ view, t }) => view === 'page' &&
    <StorageSettings t={t} call={call} pending={progress.hasPending} notify={notify} errorKey={errorKey}/>)
  seat('main', { key: ID }, props => <Library {...props} navigate={navigate}/>)
  seat('sidebar.panellist', { id: ID, order: 30, label: () => t('title') }, ({ size, active }) => <Icon size={size} filled={active}/>)
  seat('sidebar.right.tab.document.actions', { id: ID, order: -10 }, props => <Star key={props.absolutePath} {...props}/>)
}
