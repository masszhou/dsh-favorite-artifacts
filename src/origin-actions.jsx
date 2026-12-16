import React, { useEffect, useRef, useState } from 'react'

export function OriginActions({ busy, t, open }) {
  const [expanded, setExpanded] = useState(false)
  const root = useRef(null)
  const toggle = useRef(null)
  useEffect(() => {
    if (!expanded) return
    function outside(event) {
      if (!root.current?.contains(event.target)) setExpanded(false)
    }
    function close() { setExpanded(false) }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    window.addEventListener('blur', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('blur', close)
    }
  }, [expanded])
  function choose(action) {
    setExpanded(false)
    open(action)
  }
  return <div ref={root} className="dfa-origin" onKeyDown={event => {
    if (expanded && event.key === 'Escape') {
      event.stopPropagation()
      setExpanded(false)
      toggle.current.focus()
    }
  }}>
    <button disabled={busy} title={t('openOriginal')} onClick={() => choose('file')}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M14 4h6v6m0-6L10 14m0-9H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5"/>
      </svg>{t('openOrigin')}
    </button>
    <button ref={toggle} disabled={busy} title={t('originOptions')} aria-label={t('originOptions')}
      aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M2 4l4 4 4-4"/></svg>
    </button>
    {expanded && <div className="dfa-origin-options" role="group" aria-label={t('originOptions')}>
      <button onClick={() => choose('file')}>{t('openOriginal')}</button>
      <button onClick={() => choose('session')}>{t('openSession')}</button>
      <button onClick={() => choose('copy')}>{t('copyPath')}</button>
    </div>}
  </div>
}
