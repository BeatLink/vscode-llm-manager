// Pane text as markdown in the view: the file paths it names become links, the HTML is sanitized,
// and ```mermaid fences become diagrams drawn by mermaid.js (loaded by its own script tag).

import DOMPurify from 'dompurify'
import { marked } from 'marked'

import { absolute, file_refs, is_picture, open_href, opened } from '../../../plugin/core/media.ts'

export type Where = { cwd: string; home: string; files: string }

type Mermaid = {
  initialize(config: Record<string, unknown>): void
  render(id: string, text: string): Promise<{ svg: string }>
}
const diagrams = (globalThis as { mermaid?: Mermaid }).mermaid
const drawn = new Map<string, string>()
let diagramTheme = ''
let diagramCount = 0

function dark(): boolean {
  return document.body.classList.contains('vscode-dark') || document.body.classList.contains('vscode-high-contrast')
}

export function md(text: string, cls: string, where: Where | undefined): HTMLElement | undefined {
  if (text.trim() === '') return undefined
  // a picture path becomes the picture, any other file a link that opens it
  const label = (s: string) => s.replace(/[[\]]/g, '\\$&')
  const linked =
    where === undefined
      ? text
      : file_refs(text, where.cwd, where.home, f => (is_picture(f.path) && f.line === undefined ? `![${label(f.label)}](${encodeURI(f.path)})` : `[${label(f.label)}](${open_href(f)})`)).text
  const el = document.createElement('div')
  el.className = `${cls} md`
  el.innerHTML = DOMPurify.sanitize(marked.parse(linked, { gfm: true, breaks: true, async: false }) as string)

  // a picture by path is drawn from the extension's file address, and opens in the editor when
  // pressed; one that can't be drawn says so and stays a link
  for (const img of [...el.querySelectorAll('img')]) {
    const src = img.getAttribute('src') ?? ''
    if (/^(https:|data:image\/)/i.test(src) || where === undefined) continue
    let path: string
    try {
      path = absolute(decodeURI(src.replace(/^file:\/\//, '')), where.cwd, where.home)
    } catch {
      continue
    }
    const a = document.createElement('a')
    a.href = open_href({ label: '', path })
    a.className = 'picture'
    a.title = path
    const pic = document.createElement('img')
    pic.alt = img.getAttribute('alt') || path
    pic.src = `${where.files.replace(/\/$/, '')}${path.split('/').map(encodeURIComponent).join('/')}`
    pic.addEventListener('error', () => {
      a.textContent = `🖼 ${pic.alt} (not found, or outside the workspace and home folder)`
      a.classList.add('missing')
    })
    a.append(pic)
    img.replaceWith(a)
  }

  // an svg fence is drawn as the picture it holds; as an image it runs no script
  for (const code of [...el.querySelectorAll('pre > code.language-svg')]) {
    const pic = document.createElement('img')
    pic.className = 'svg-fence'
    pic.alt = 'drawing'
    pic.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(code.textContent ?? '')}`
    code.parentElement?.replaceWith(pic)
  }

  for (const code of [...el.querySelectorAll('pre > code.language-mermaid')]) {
    const box = document.createElement('div')
    box.className = 'diagram'
    box.dataset.src = code.textContent ?? ''
    code.parentElement?.replaceWith(box)
  }
  return el
}

// Draws the diagrams on the page; each source is drawn once per theme and kept.
export async function draw_diagrams(): Promise<void> {
  if (diagrams === undefined) return
  const theme = dark() ? 'dark' : 'default'
  if (theme !== diagramTheme) {
    diagrams.initialize({ startOnLoad: false, securityLevel: 'strict', theme, fontFamily: 'var(--vscode-font-family)' })
    diagramTheme = theme
    drawn.clear()
  }
  for (const box of [...document.querySelectorAll<HTMLElement>('.diagram:not(.done)')]) {
    const src = box.dataset.src ?? ''
    let svg = drawn.get(src)
    if (svg === undefined) {
      try {
        svg = (await diagrams.render(`d${++diagramCount}`, src)).svg
      } catch (e) {
        svg = ''
        const pre = document.createElement('pre')
        pre.className = 'diagram-error'
        pre.textContent = `Diagram could not be drawn: ${(e as Error).message}\n\n${src}`
        box.replaceChildren(pre)
      }
      drawn.set(src, svg)
    }
    if (svg !== '') box.innerHTML = svg
    box.classList.add('done')
  }
}

// What a pressed link opens: a file (path or path:line) or a web address; undefined for neither.
export function link_target(href: string): string | undefined {
  const file = opened(href)
  if (file !== undefined) return file
  return /^https?:\/\//i.test(href) ? href : undefined
}
