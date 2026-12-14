import { zipSync } from 'fflate'
import { marked } from 'marked'

export function filterItems(items, ext, workspace, sort) {
  const compare = {
    newest: (a, b) => b.created - a.created,
    oldest: (a, b) => a.created - b.created,
    changedAt: (a, b) => b.updated - a.updated,
    name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
    size: (a, b) => b.size - a.size,
  }[sort]
  return items.filter(f => (ext === null || f.ext === ext) && (!workspace || f.workspace === workspace)).sort(compare)
}

export function safeName(name) {
  const clean = name.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '') || 'file'
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean) ? '_' + clean : clean
}

export async function archive(items, read) {
  if (items.length > 65535 || items.reduce((sum, f) => sum + f.size, 0) > 128 * 1024 * 1024) throw Error('zipLimit')
  const files = Object.create(null)
  const used = new Set()
  let total = 0
  for (const item of items) {
    let name = safeName(item.name)
    const dot = name.lastIndexOf('.')
    const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
    let i = 1
    while (used.has(name.toLowerCase())) name = `${base} (${++i})${ext}`
    used.add(name.toLowerCase())
    files[name] = await read(item)
    total += files[name].byteLength
    if (total > 128 * 1024 * 1024) throw Error('zipLimit')
  }
  return zipSync(files, { level: 0 })
}

export function kind(f) {
  if (/^(png|jpe?g|gif|webp|avif|bmp|svg)$/.test(f.ext)) return 'image'
  if (f.ext === 'pdf') return 'pdf'
  if (!f.textFile) return 'binary'
  if (/^html?$/.test(f.ext)) return 'html'
  if (/^(md|mdown|markdown)$/.test(f.ext)) return 'markdown'
  return 'text'
}

export function documentSource(type, text, scripts, colors) {
  const script = scripts && type === 'html' ? "script-src 'unsafe-inline';" : ''
  const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; ${script}`
  const prefix = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">`
  if (type === 'html') return prefix + text
  const css = `body{margin:0 auto;padding:24px clamp(18px,5vw,60px) 80px;max-width:820px;overflow-wrap:anywhere;font:15px/1.72 ${colors.font};color:${colors.text};background:${colors.bg}}
    h1,h2,h3{line-height:1.35;margin:1.4em 0 .65em}h1{font-size:1.8em}h2{font-size:1.4em}body>:first-child{margin-top:0}
    a{color:${colors.link}}img{max-width:100%}pre,code{background:${colors.layer};border-radius:5px;font-size:13px}pre{padding:15px;overflow:auto}code{padding:2px 4px}pre code{padding:0}
    table{border-collapse:collapse;display:block;overflow:auto}th,td{padding:7px 12px;border:1px solid ${colors.line}}th{background:${colors.layer}}blockquote{margin:1em 0;border-left:3px solid ${colors.line};padding-left:16px}hr{border:0;border-top:1px solid ${colors.line}}`
  return `${prefix}<style>${css}</style><body>${marked.parse(text)}</body>`
}
