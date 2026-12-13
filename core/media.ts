// Rich text in the pane: descriptions, decision explanations, notes and comments are markdown, with
// images and diagrams split out, since a surface's markdown draws an image as its alt text and a
// mermaid fence as code. Pure: the hooks module renders and caches what these name.

export type Part =
  | { kind: 'md'; text: string }
  | { kind: 'mermaid'; source: string }
  | { kind: 'svg'; source: string }
  | { kind: 'image'; alt: string; src: string }

// The longest Svg source a surface takes, less room for the wrapper around an embedded picture
export const SVG_LIMIT = 131072
export const DATA_LIMIT = SVG_LIMIT - 512

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w-]*)[^\n]*$/
const IMAGE = /!\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"'\n]*["'])?\s*\)/g

// Splits markdown into the parts drawn apart: mermaid and svg fences, and images; the rest stays
// markdown, other code fences included (an image inside one is code, not a picture)
export function parts(text: string): Part[] {
  const out: Part[] = []
  const push = (p: Part) => {
    const last = out[out.length - 1]
    if (p.kind === 'md' && last?.kind === 'md') last.text += `\n${p.text}`
    else out.push(p)
  }

  const lines = text.split(/\r?\n/)
  let prose: string[] = []
  const flush = () => {
    const joined = prose.join('\n')
    if (joined.trim() !== '') images(joined).forEach(push)
    prose = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const open = FENCE.exec(line)
    if (open === null) {
      prose.push(line)
      continue
    }

    const fence = open[1] ?? '```'
    const lang = (open[2] ?? '').toLowerCase()
    const close = new RegExp(`^ {0,3}${fence[0] === '~' ? '~' : '`'}{${fence.length},}\\s*$`)
    const body: string[] = []
    let j = i + 1
    while (j < lines.length && !close.test(lines[j] ?? '')) body.push(lines[j++] ?? '')

    flush()
    if (lang === 'mermaid' || lang === 'svg') out.push({ kind: lang, source: body.join('\n').trim() })
    else push({ kind: 'md', text: lines.slice(i, Math.min(j + 1, lines.length)).join('\n') })
    i = j
  }
  flush()
  return out
}

// Pulls the images out of a run of markdown; text around one stays markdown
function images(text: string): Part[] {
  const out: Part[] = []
  let at = 0
  for (const m of text.matchAll(IMAGE)) {
    const before = text.slice(at, m.index)
    if (before.trim() !== '') out.push({ kind: 'md', text: before.replace(/\n+$/, '') })
    out.push({ kind: 'image', alt: (m[1] ?? '').trim(), src: m[2] ?? '' })
    at = (m.index ?? 0) + m[0].length
  }
  const rest = text.slice(at)
  if (rest.trim() !== '') out.push({ kind: 'md', text: rest.replace(/^\n+/, '') })
  return out
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i

// Where a path or URL points: a remote URL, a local file, or nothing usable
export function locate(src: string, cwd: string, home: string): { url: string } | { file: string } | undefined {
  if (/^https?:\/\//i.test(src)) return { url: src }
  if (/^file:\/\//i.test(src)) return { file: safe_decode(src.replace(/^file:\/\//i, '')) }
  if (SCHEME.test(src)) return undefined
  return { file: absolute(src, cwd, home) }
}

function safe_decode(s: string): string {
  try {
    return decodeURI(s)
  } catch {
    return s
  }
}

export function absolute(path: string, cwd: string, home: string): string {
  if (path.startsWith('~/')) return `${home}${path.slice(1)}`
  if (path.startsWith('/')) return path
  const parts: string[] = cwd.split('/').filter(Boolean)
  for (const seg of path.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg !== '.' && seg !== '') parts.push(seg)
  }
  return `/${parts.join('/')}`
}

// A file a pane text names, drawn as a button that opens it: a remote surface draws only https:
// links as links, so a file: link would be plain text there
export type FileRef = { label: string; path: string; line?: number }

// Finds the files a markdown text names: a markdown link to a path (relative to the working
// directory, ~/ or absolute, with an optional #L12 or #12 line) and a bare absolute or ~/ path. A link
// keeps its label in the text; URLs, code spans and code fences are left alone.
// With link, each reference is written as what link answers for it (an inline link), or left as it was
export function file_refs(
  md: string,
  cwd: string,
  home: string,
  link?: (f: FileRef) => string | undefined,
): { text: string; files: FileRef[] } {
  const files: FileRef[] = []
  const add = (label: string, target: string, written: string): string => {
    const [path = '', anchor] = target.split('#', 2)
    const n = anchor === undefined ? NaN : Number(anchor.replace(/^L/i, '').split('-')[0])
    const ref: FileRef = { label, path: absolute(safe_decode(path), cwd, home), ...(Number.isInteger(n) && n > 0 ? { line: n } : {}) }
    if (!files.some(f => f.path === ref.path && f.line === ref.line)) files.push(ref)
    return link?.(ref) ?? written
  }

  let fenced = false
  const text = md
    .split('\n')
    .map(line => {
      if (FENCE.test(line)) {
        fenced = !fenced
        return line
      }
      return fenced ? line : refs_in_line(line, add)
    })
    .join('\n')
  return { text, files }
}

const TOKEN = /(`+)[^`]*?\1|!?\[[^\]\n]*\]\([^)\n]*\)|<[a-z][a-z0-9+.-]*:[^>\s]*>|https?:\/\/[^\s<>()]+/gi
const BARE = /(^|[\s(:;,])((?:~\/|\/)[\w.@+-]+(?:\/[\w.@+-]+)+\/?|~\/[\w.@+-]+)(?=$|[\s),;:!?]|\.(?:\s|$))/g
const LINK = /^\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(.*)\)$/

type Add = (label: string, target: string, written: string) => string

function refs_in_line(line: string, add: Add): string {
  const bare = (text: string) => text.replace(BARE, (_, lead: string, path: string) => `${lead}${add(path, path, path)}`)

  let out = ''
  let at = 0
  for (const m of line.matchAll(TOKEN)) {
    out += bare(line.slice(at, m.index))
    out += m[0].startsWith('[') ? file_link(m[0], add) : m[0]
    at = (m.index ?? 0) + m[0].length
  }
  return out + bare(line.slice(at))
}

function file_link(link: string, add: Add): string {
  const m = LINK.exec(link)
  if (m === null) return link
  const label = m[1] ?? ''
  let target = m[2] ?? ''
  if (target === '' || target.startsWith('#')) return link
  if (/^file:\/\//i.test(target)) target = target.replace(/^file:\/\//i, '')
  else if (SCHEME.test(target)) return link
  return add(label, target, label)
}

// Inline file links: a remote surface draws only https: links as links, so a file is linked under a host
// that resolves nowhere, and the pane's link press opens it
export const OPEN_HOST = 'https://open.file.invalid'

export function open_href(f: FileRef): string {
  return `${OPEN_HOST}${encodeURI(f.path)}${f.line === undefined ? '' : `#L${f.line}`}`
}

// The open target an inline file link names, or undefined for any other link
export function opened(href: string): string | undefined {
  if (!href.startsWith(`${OPEN_HOST}/`)) return undefined
  const [path = '', anchor] = href.slice(OPEN_HOST.length).split('#', 2)
  const line = anchor === undefined ? undefined : Number(anchor.replace(/^L/, ''))
  return `${safe_decode(path)}${line !== undefined && Number.isInteger(line) && line > 0 ? `:${line}` : ''}`
}

const PICTURE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|tiff?)$/i

// A path the pane draws as a picture rather than a button that opens it
export function is_picture(path: string): boolean {
  return PICTURE.test(path)
}

// What the opener is given: the path, with :line when one was named
export function open_target(f: FileRef): string {
  return f.line === undefined ? f.path : `${f.path}:${f.line}`
}

// An embedded picture as an Svg source, sized by its pixels
export function picture_svg(base64: string, mime: string, width: number, height: number): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<image width="${width}" height="${height}" href="data:${mime};base64,${base64}"/></svg>`
  )
}

// A short stable key for a piece of media: FNV-1a over its kind and source
export function media_key(kind: string, source: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  const s = `${kind}\u0000${source}`
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0
  }
  return `${kind}-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

// What the pane shows in a picture's place while it renders or when it cannot
export function media_label(p: Part): string {
  if (p.kind === 'mermaid') return 'diagram'
  if (p.kind === 'svg') return 'drawing'
  if (p.kind === 'image') return p.alt === '' ? p.src : p.alt
  return ''
}
