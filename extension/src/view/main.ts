// The webview's page: draws the pane the extension sends. Stage 3 is read only, but for folding,
// which the page keeps itself until stage 4 sends folds to the plugin.

import DOMPurify from 'dompurify'
import { marked } from 'marked'

import { absolute, file_refs, open_href, opened } from '../../../plugin/core/media.ts'
import { DECISION_ICON, ICON, branches, count, is_closed, is_finished, tree_of } from '../../../plugin/core/tree.ts'
import { until, usage_label, usage_order } from '../../../plugin/core/usage.ts'
import type { Item, Node, Note } from '../../../plugin/core/types.ts'
import type { PaneState } from '../../../plugin/core/protocol.ts'
import type { FromView, ToView } from './messages.ts'

declare function acquireVsCodeApi(): { postMessage(m: FromView): void; getState(): unknown; setState(s: unknown): void }
const vscode = acquireVsCodeApi()

// ---------------------------------------------------------------- the page's own state

type Folds = { folded: string[]; open: string[]; shut: string[] }
type Kept = { folds: Record<string, Folds> }

const kept: Kept = ((): Kept => {
  const s = vscode.getState() as Kept | undefined
  return s !== undefined && typeof s === 'object' && s.folds !== undefined ? s : { folds: {} }
})()

let last: ToView | undefined

function folds_of(session: string, pane: PaneState): Folds {
  let f = kept.folds[session]
  if (f === undefined) {
    // first sight of this conversation: start from the plugin pane's folds
    f = { folded: [...(pane.folded ?? [])], open: [...(pane.expanded ?? [])], shut: [...(pane.shutSections ?? [])] }
    kept.folds[session] = f
  }
  return f
}

function save(): void {
  vscode.setState(kept)
}

function toggle(list: string[], id: string): void {
  const i = list.indexOf(id)
  if (i >= 0) list.splice(i, 1)
  else list.push(id)
  save()
  draw()
}

// ---------------------------------------------------------------- elements

type Child = string | false | undefined | null | HTMLElement | Child[]

function h(tag: string, attrs: Record<string, string | ((e: Event) => void) | boolean | undefined> = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v)
    else if (v === true) el.setAttribute(k, '')
    else el.setAttribute(k, v)
  }
  const add = (c: Child): void => {
    if (c === undefined || c === null || c === false) return
    if (Array.isArray(c)) c.forEach(add)
    else if (typeof c === 'string') el.append(document.createTextNode(c))
    else if (c instanceof HTMLElement) el.append(c)
  }
  children.forEach(add)
  return el
}

// ---------------------------------------------------------------- markdown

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

// Pane text as markdown: file paths it names become links that open them, the HTML is sanitized,
// and ```mermaid fences become diagrams.
function text_block(text: string, cls = 'prose'): HTMLElement | undefined {
  if (text.trim() === '') return undefined
  const linked = last === undefined ? text : file_refs(text, last.cwd, last.home, f => `[${f.label.replace(/[[\]]/g, '\\$&')}](${open_href(f)})`).text
  const el = h('div', { class: `${cls} md` })
  el.innerHTML = DOMPurify.sanitize(marked.parse(linked, { gfm: true, breaks: true, async: false }) as string)
  // a picture by path is shown as a link to it until pictures are drawn in the page (stage 5)
  for (const img of [...el.querySelectorAll('img')]) {
    const src = img.getAttribute('src') ?? ''
    if (/^(https:|data:image\/)/i.test(src) || last === undefined) continue
    const a = h('a', { href: open_href({ label: '', path: absolute(decodeURI(src.replace(/^file:\/\//, '')), last.cwd, last.home) }) }, `🖼 ${img.getAttribute('alt') || src}`)
    img.replaceWith(a)
  }
  for (const code of [...el.querySelectorAll('pre > code.language-mermaid')]) {
    const box = h('div', { class: 'diagram' })
    box.dataset.src = code.textContent ?? ''
    code.parentElement?.replaceWith(box)
  }
  return el
}

// Draws the diagrams on the page; each source is drawn once per theme and kept.
async function draw_diagrams(): Promise<void> {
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
        box.replaceChildren(h('pre', { class: 'diagram-error' }, `Diagram could not be drawn: ${(e as Error).message}\n\n${src}`))
      }
      drawn.set(src, svg)
    }
    if (svg !== '') box.innerHTML = svg
    box.classList.add('done')
  }
}

// Links open through the extension: in the editor for a file, the browser for a web address.
document.addEventListener('click', e => {
  const a = (e.target as Element | null)?.closest?.('a[href]')
  if (a === null || a === undefined) return
  e.preventDefault()
  const href = a.getAttribute('href') ?? ''
  const file = opened(href)
  if (file !== undefined) vscode.postMessage({ type: 'open', target: file })
  else if (/^https?:\/\//i.test(href)) vscode.postMessage({ type: 'open', target: href })
})

function button(label: string, onclick: () => void, title?: string): HTMLElement {
  return h('button', { class: 'ghost', type: 'button', onclick, title }, label)
}

// ---------------------------------------------------------------- sections

function card(f: Folds, key: string, title: string, tools: HTMLElement | undefined, ...body: Child[]): HTMLElement {
  const shut = f.shut.includes(key)
  return h(
    'section',
    { class: 'card' },
    h(
      'header',
      {},
      h('button', { class: 'fold', type: 'button', onclick: () => toggle(f.shut, key), 'aria-expanded': shut ? 'false' : 'true' }, shut ? '▸' : '▾'),
      h('h2', {}, title),
      !shut && tools,
    ),
    !shut && h('div', { class: 'body' }, ...body),
  )
}

function status_icon(n: Item): HTMLElement {
  return h('span', { class: `icon s-${n.status}`, title: n.status }, n.kind === 'decision' && !is_closed(n.status) ? DECISION_ICON : ICON[n.status])
}

function comments(n: Item): HTMLElement | undefined {
  const list = n.comments ?? []
  if (list.length === 0) return undefined
  return h(
    'ul',
    { class: 'thread' },
    list.map(c => h('li', { class: `by-${c.by}` }, h('span', { class: 'who' }, c.by === 'person' ? 'You' : c.by === 'agent' ? 'Agent' : 'Claude'), text_block(c.text, 'said'))),
  )
}

function options(n: Item): HTMLElement | undefined {
  if (n.options.length === 0) return undefined
  const settled = is_closed(n.status)
  return h(
    'div',
    { class: 'options' },
    n.options.map(o => {
      const picked = settled && n.note.trim() === o.trim()
      return h('span', { class: `chip${picked ? ' picked' : ''}${settled && !picked ? ' passed' : ''}` }, picked ? `✓ ${o}` : o)
    }),
  )
}

function details(n: Item): HTMLElement {
  return h(
    'div',
    { class: 'details' },
    text_block(n.description),
    n.kind === 'decision' && text_block(n.explanation ?? ''),
    n.kind === 'decision' && options(n),
    comments(n),
    n.description.trim() === '' && (n.explanation ?? '').trim() === '' && (n.comments ?? []).length === 0 && n.options.length === 0
      ? h('div', { class: 'muted' }, 'No details.')
      : undefined,
  )
}

function row(f: Folds, n: Node): HTMLElement {
  const branch = n.children.length > 0
  const folded = f.folded.includes(n.id)
  const open = f.open.includes(n.id)
  return h(
    'div',
    { class: `row${open ? ' open' : ''}`, 'data-id': n.id },
    branch
      ? h('button', { class: 'chev', type: 'button', title: folded ? 'Show its items' : 'Hide its items', onclick: () => toggle(f.folded, n.id) }, folded ? '▸' : '▾')
      : h('span', { class: 'leaf' }),
    status_icon(n),
    h('span', { class: 'id' }, n.id),
    h('button', { class: 'title', type: 'button', title: open ? 'Hide details' : 'Show details', onclick: () => toggle(f.open, n.id) }, n.title),
    n.note.trim() !== '' && h('span', { class: 'note' }, n.note),
  )
}

function tree(f: Folds, nodes: Node[], showDone: boolean, top: boolean): HTMLElement {
  const shown = showDone ? nodes : nodes.filter(n => !is_finished(n))
  return h(
    'ul',
    { class: top ? 'tree roots' : 'tree' },
    shown.map(n =>
      h(
        'li',
        {},
        row(f, n),
        f.open.includes(n.id) && details(n),
        n.children.length > 0 && !f.folded.includes(n.id) && tree(f, n.children, showDone, false),
      ),
    ),
  )
}

function fold_tools(f: Folds, all: string[], openOnes: string[], list: 'folded' | 'open'): HTMLElement {
  // `folded` lists what is shut, `open` what is open: the same three buttons set either
  const set = (ids: string[]) => {
    if (list === 'folded') f.folded = all.filter(id => !ids.includes(id))
    else f.open = [...new Set([...f.open.filter(id => !all.includes(id)), ...ids])]
    save()
    draw()
  }
  return h(
    'div',
    { class: 'tools' },
    button('Expand all', () => set(all)),
    button('Collapse all', () => set([])),
    button('Expand open', () => set(openOnes)),
  )
}

function tasks_card(f: Folds, pane: PaneState): HTMLElement {
  const nodes = tree_of(pane.tasks.items)
  const showDone = pane.showDone !== false
  const all = branches(nodes)
  const tools = fold_tools(
    f,
    all.map(n => n.id),
    all.filter(n => !is_finished(n)).map(n => n.id),
    'folded',
  )
  const counts = h(
    'div',
    { class: 'counts' },
    h('span', { class: 's-active' }, `${ICON.active} ${count(nodes, 'active')} active`),
    h('span', { class: 's-waiting' }, `${ICON.waiting} ${count(nodes, 'waiting')} waiting`),
    h('span', { class: 's-open' }, `${ICON.open} ${count(nodes, 'open')} open`),
    h('span', { class: 's-done' }, `${ICON.done} ${count(nodes, 'done')} done`),
  )
  return card(
    f,
    'tasks',
    'Tasks',
    tools,
    counts,
    nodes.length === 0 ? h('p', { class: 'muted' }, 'No tasks yet; Claude adds them as the conversation goes.') : tree(f, nodes, showDone, true),
  )
}

function decisions_card(f: Folds, pane: PaneState): HTMLElement {
  const all = pane.tasks.items.filter(i => i.kind === 'decision')
  const waiting = all.filter(i => !is_closed(i.status))
  const settled = all.filter(i => is_closed(i.status))
  const item = (d: Item) => {
    const open = f.open.includes(d.id)
    return h(
      'li',
      {},
      h(
        'div',
        { class: `row${open ? ' open' : ''}` },
        h('button', { class: 'chev', type: 'button', onclick: () => toggle(f.open, d.id) }, open ? '▾' : '▸'),
        status_icon(d),
        h('span', { class: 'id' }, d.id),
        h('button', { class: 'title', type: 'button', onclick: () => toggle(f.open, d.id) }, d.title),
        is_closed(d.status) && d.note.trim() !== '' && h('span', { class: 'note' }, d.note),
      ),
      open && details(d),
    )
  }
  const tools = fold_tools(
    f,
    all.map(d => d.id),
    waiting.map(d => d.id),
    'open',
  )
  return card(
    f,
    'decisions',
    'Decisions',
    tools,
    all.length === 0
      ? h('p', { class: 'muted' }, 'No decisions yet.')
      : [
          waiting.length > 0 && h('h3', {}, 'Open'),
          waiting.length > 0 && h('ul', { class: 'flat' }, waiting.map(item)),
          settled.length > 0 && h('h3', {}, 'Settled'),
          settled.length > 0 && h('ul', { class: 'flat' }, settled.map(item)),
        ],
  )
}

function notes_card(f: Folds, pane: PaneState): HTMLElement {
  const notes: Note[] = pane.tasks.notes ?? []
  return card(
    f,
    'notes',
    'Notes',
    undefined,
    notes.length === 0
      ? h('p', { class: 'muted' }, 'No notes yet.')
      : h(
          'ul',
          { class: 'notes' },
          notes.map(n => h('li', { class: `note-${n.kind}` }, h('span', { class: 'id' }, n.id), n.kind === 'decision' && h('span', { class: 'badge' }, 'decision'), text_block(n.text))),
        ),
  )
}

function bar(percent: number): HTMLElement {
  const p = Math.max(0, Math.min(100, percent))
  const fill = h('div', { class: 'fill' })
  fill.style.width = `${p}%`
  return h('div', { class: `bar${p >= 80 ? ' hot' : ''}` }, fill)
}

function usage_card(f: Folds, pane: PaneState, now: number): HTMLElement {
  const ctx = pane.context
  const kilo = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))
  const rows: HTMLElement[] = []
  if (ctx !== undefined && ctx.window > 0) {
    const pct = ctx.percent ?? (ctx.tokens !== undefined ? (100 * ctx.tokens) / ctx.window : 0)
    rows.push(
      h(
        'div',
        { class: 'usage' },
        h('span', { class: 'label' }, 'Context'),
        bar(pct),
        h('span', { class: 'pct' }, `${Math.round(pct)}%`),
        h('span', { class: 'when' }, ctx.tokens !== undefined ? `${kilo(ctx.tokens)} / ${kilo(ctx.window)} tokens` : ''),
      ),
    )
  }
  for (const w of [...(pane.usage ?? [])].sort((a, b) => usage_order(a.kind) - usage_order(b.kind))) {
    rows.push(
      h(
        'div',
        { class: 'usage' },
        h('span', { class: 'label' }, usage_label(w.kind)),
        bar(w.percentUsed),
        h('span', { class: 'pct' }, `${Math.round(w.percentUsed)}%`),
        h('span', { class: 'when' }, until(w.resetsAt, now)),
      ),
    )
  }
  return card(f, 'usage', 'Usage', undefined, rows.length === 0 ? h('p', { class: 'muted' }, 'No usage reading yet; it arrives with the next response.') : rows)
}

// ---------------------------------------------------------------- the page

const VIA: Record<ToView['via'], string> = {
  tab: 'the tab in front',
  active: 'where you last worked',
  picked: 'your pick',
  only: 'the only one connected',
  none: '',
}

function header(m: ToView): HTMLElement {
  const select = h(
    'select',
    {
      'aria-label': 'Conversation',
      onchange: (e: Event) => vscode.postMessage({ type: 'pick', session: (e.target as HTMLSelectElement).value }),
    },
    m.current === undefined && h('option', { value: '', selected: true, disabled: true }, 'Choose a conversation…'),
    m.sessions.map(s => h('option', { value: s.id, selected: s.id === m.current }, s.label)),
  )
  return h('div', { class: 'top' }, select, m.via !== 'none' && h('span', { class: 'via' }, `Shown: ${VIA[m.via]}`))
}

function draw(): void {
  const root = document.getElementById('root')
  const m = last
  if (root === null || m === undefined) return

  if (m.sessions.length === 0) {
    root.replaceChildren(
      h('p', { class: 'muted' }, 'No Claude Code session is connected in this window.'),
      h('p', { class: 'muted' }, 'Sessions with the vscode-llm-manager plugin 0.37 or later connect on their own.'),
    )
    return
  }

  if (m.current === undefined || m.pane === undefined) {
    root.replaceChildren(header(m), h('p', { class: 'muted' }, m.current === undefined ? 'Pick a conversation above.' : 'Waiting for its pane…'))
    return
  }

  const f = folds_of(m.current, m.pane)
  root.replaceChildren(header(m), tasks_card(f, m.pane), decisions_card(f, m.pane), notes_card(f, m.pane), usage_card(f, m.pane, m.now))
  void draw_diagrams()
}

window.addEventListener('message', (e: MessageEvent<ToView>) => {
  if (e.data?.type !== 'show') return
  last = e.data
  draw()
})

vscode.postMessage({ type: 'ready' })
