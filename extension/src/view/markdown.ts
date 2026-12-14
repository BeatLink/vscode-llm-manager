// Pane text as markdown in the view: the file paths it names become links, the HTML is sanitized,
// and ```mermaid fences become diagrams drawn by mermaid.js (loaded by its own script tag).

import DOMPurify from 'dompurify'
import { marked } from 'marked'

import { absolute, file_refs, open_href, opened } from '../../../plugin/core/media.ts'

export type Where = { cwd: string; home: string }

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
  const linked = where === undefined ? text : file_refs(text, where.cwd, where.home, f => `[${f.label.replace(/[[\]]/g, '\\$&')}](${open_href(f)})`).text
  const el = document.createElement('div')
  el.className = `${cls} md`
  el.innerHTML = DOMPurify.sanitize(marked.parse(linked, { gfm: true, breaks: true, async: false }) as string)

  // a picture by path is shown as a link to it until pictures are drawn in the page (stage 5)
  for (const img of [...el.querySelectorAll('img')]) {
    const src = img.getAttribute('src') ?? ''
    if (/^(https:|data:image\/)/i.test(src) || where === undefined) continue
    const a = document.createElement('a')
    a.href = open_href({ label: '', path: absolute(decodeURI(src.replace(/^file:\/\//, '')), where.cwd, where.home) })
    a.textContent = `🖼 ${img.getAttribute('alt') || src}`
    img.replaceWith(a)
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
