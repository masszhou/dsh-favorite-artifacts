import { parse, serialize, defaultTreeAdapter as tree } from 'parse5'

// Both functions run inside the document, not the DSH origin. Keep them self-contained.
export function isolatedStorage(entries, changed) {
  const values = new Map(entries)
  const api = {
    get length() { return values.size },
    getItem(key) { return values.get(String(key)) ?? null },
    setItem(key, value) {
      key = String(key); value = String(value)
      if (values.get(key) === value) return
      values.set(key, value)
      changed([...values])
    },
    removeItem(key) { if (values.delete(String(key))) changed([...values]) },
    clear() { if (values.size) { values.clear(); changed([]) } },
    key(i) { return [...values.keys()][i] ?? null },
  }
  return new Proxy(api, {
    get: (obj, key) => key in obj ? obj[key] : values.get(key),
    set: (_, key, value) => { api.setItem(key, value); return true },
    deleteProperty: (_, key) => { api.removeItem(key); return true },
    has: (obj, key) => key in obj || values.has(key),
    ownKeys: () => [...values.keys()],
    getOwnPropertyDescriptor: (_, key) => values.has(key) ? { configurable: true, enumerable: true, value: values.get(key) } : undefined,
  })
}

function bridge(channel, initial, storageFactory) {
  let interacted = false
  for (const type of ['pointerdown', 'keydown', 'input', 'change', 'click']) {
    window.addEventListener(type, event => { if (event.isTrusted) interacted = true }, true)
  }
  let storage = initial?.storage || []
  let fields = initial?.fields || []
  let last = JSON.stringify({ fields, storage })
  function publish() {
    const state = { fields, storage }
    const next = JSON.stringify(state)
    if (next === last) return
    last = next
    window.parent.postMessage({ channel, state }, '*')
  }
  Object.defineProperty(window, 'localStorage', { value: storageFactory(storage, entries => {
    if (!interacted) return
    storage = entries
    publish()
  }) })
  const marker = 'data-dfa-' + channel
  function valueOf(el) {
    if (el.localName === 'select') return Array.from(el.selectedOptions, opt => opt.index)
    if (el.localName === 'textarea') return el.value
    if (el.localName !== 'input') return el.isContentEditable ? el.innerText : undefined
    if (['button','submit','reset','image','password','file','hidden'].includes(el.type)) return undefined
    return ['checkbox','radio'].includes(el.type) ? el.checked : el.value
  }
  document.addEventListener('DOMContentLoaded', () => {
    const nodes = []
    for (const el of document.querySelectorAll('[' + marker + ']')) {
      const index = Number(el.getAttribute(marker))
      el.removeAttribute(marker)
      if (Number.isInteger(index) && index >= 0 && index < 100000 && !nodes[index]) nodes[index] = el
    }
    const baseline = nodes.map(valueOf)
    for (const [i, value] of fields) {
      const el = nodes[i]
      if (baseline[i] === undefined || typeof baseline[i] !== typeof value) continue
      if (Array.isArray(value)) {
        for (const option of el.options) option.selected = value.includes(option.index)
      } else if (typeof value === 'boolean') el.checked = value
      else if (el.isContentEditable) el.innerText = value
      else el.value = value
    }
    function capture() {
      if (!interacted) return
      fields = fields.filter(([i]) => !nodes[i])
      nodes.forEach((el, i) => {
        if (baseline[i] === undefined) return
        const value = valueOf(el)
        if (value !== undefined && JSON.stringify(value) !== JSON.stringify(baseline[i])) fields.push([i, value])
      })
      publish()
    }
    for (const event of ['input', 'change', 'reset']) {
      document.addEventListener(event, () => event === 'reset' ? setTimeout(capture, 0) : queueMicrotask(capture), true)
    }
    window.addEventListener('message', event => {
      if (event.source !== window.parent || event.data?.channel !== channel || !event.data.flush) return
      capture()
      window.parent.postMessage({ channel, flushed: event.data.flush }, '*')
    })
    window.parent.postMessage({ channel, ready: true }, '*')
  }, { once: true })
}

// Never interpolate field text literally into a script element.
const literal = value => JSON.stringify(value).replaceAll('<', '\\u003c')
export function htmlPreview(text, state, channel, scripts) {
  const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; script-src ${scripts ? "'unsafe-inline'" : `'nonce-${channel}'`}`
  const doc = parse(text)
  formNodes([...walk(doc)]).forEach((el, index) => setAttr(el, 'data-dfa-' + channel, String(index)))
  const boot = `(${bridge})(${literal(channel)},${literal(state)},${isolatedStorage})`
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><script nonce="${channel}">${boot}</script>` + serialize(doc)
}

function attr(node, name) { return node.attrs.find(a => a.name === name)?.value }
function setAttr(node, name, value) {
  node.attrs = node.attrs.filter(a => a.name !== name)
  if (value !== false) node.attrs.push({ name, value: value === true ? '' : value })
}
function* walk(node) {
  for (const child of node.childNodes || []) {
    if (!child.tagName) continue
    yield child
    yield* walk(child)
  }
}
function formNodes(nodes) {
  return nodes.filter(el => ['input','textarea','select'].includes(el.tagName) || attr(el, 'contenteditable') !== undefined)
}
function setText(node, value) {
  node.childNodes = []
  tree.insertText(node, value)
}

// Write actual form defaults so a filled export is readable even without JS.
export function exportHtml(bytes, state) {
  if (!state || (!state.fields.length && !state.storage.length)) return bytes
  const doc = parse(new TextDecoder().decode(bytes))
  const nodes = [...walk(doc)]
  const controls = formNodes(nodes)
  for (const [index, value] of state.fields) {
    const el = controls[index]
    if (!el) continue
    if (el.tagName === 'input') {
      const type = (attr(el, 'type') || '').toLowerCase()
      if (['password','file','hidden'].includes(type)) continue
      if (typeof value === 'boolean') setAttr(el, 'checked', value)
      else if (typeof value === 'string') setAttr(el, 'value', value)
    } else if (el.tagName === 'select' && Array.isArray(value)) {
      const options = [...walk(el)].filter(node => node.tagName === 'option')
      options.forEach((option, i) => setAttr(option, 'selected', value.includes(i)))
    } else if (el.tagName === 'textarea' && typeof value === 'string') {
      setText(el, value.startsWith('\n') ? '\n' + value : value)
    } else if (typeof value === 'string' && !['script','style','iframe','noscript','xmp','noembed','noframes','plaintext'].includes(el.tagName)) {
      setText(el, value)
      setAttr(el, 'style', (attr(el, 'style') || '') + ';white-space:pre-wrap')
    }
  }
  if (state.storage.length) {
    const head = nodes.find(n => n.tagName === 'head')
    const script = tree.createElement('script', head.namespaceURI, [])
    setText(script, `Object.defineProperty(window,'localStorage',{value:(${isolatedStorage})(${literal(state.storage)},()=>{})})`)
    if (head.childNodes.length) tree.insertBefore(head, script, head.childNodes[0])
    else tree.appendChild(head, script)
  }
  return new TextEncoder().encode(serialize(doc))
}
