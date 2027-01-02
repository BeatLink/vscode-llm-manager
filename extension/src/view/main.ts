// The webview's page: draws the pane the extension sends, and turns each click into an action the
// plugin applies (docs/companion.md). The plugin holds all state, folds included; a fold or a setting
// is drawn at once here and confirmed by the next pane the plugin sends.

import { ASK_AT, COMPACT_DEPTHS, MAX_DEPTHS } from '../../../plugin/core/protocol.ts'
import type { Action, PaneState } from '../../../plugin/core/protocol.ts'
import { mdiCheck, mdiCheckBold, mdiChevronDown, mdiChevronRight, mdiCircleMedium, mdiClose, mdiCloseThick, mdiDeleteOutline, mdiFormatListBulleted, mdiHelp, mdiHelpRhombus, mdiLightbulbOutline, mdiNoteTextOutline, mdiPlay, mdiScaleBalance, mdiRun, mdiTimerSand } from '@mdi/js'
import { DEFAULT_COMPACT_DEPTH, awaits_decision, rolled, rolled_from_below, rolled_word, branches, count, delete_request, descendants, drawn_item, folded_by, is_closed, staged_uids, tree_of } from '../../../plugin/core/tree.ts'
import { by_id_of, lineage } from '../../../plugin/core/ids.ts'
import { item_title } from '../../../plugin/core/saved.ts'
import { threshold_kind, until, usage_label, usage_order } from '../../../plugin/core/usage.ts'
import { mcp_status_label, sort_servers } from '../../../plugin/core/mcp.ts'
import { check_label } from '../../../plugin/core/debug.ts'
import { offered, ref_url, related_notes, tick_issue } from '../../../plugin/core/issues.ts'
import { is_polled } from '../../../plugin/core/watch.ts'
import { MAX_DEPTH } from '../../../plugin/core/types.ts'
import type { Item, ItemStatus, Node, NoteKind } from '../../../plugin/core/types.ts'
import { FILTER_HINT, NOTHING_FOUND, answer_words, filter_options, filtered_rows, is_kind_filter, is_open_decision, matches, notes_under, status_rows } from '../../../plugin/core/filters.ts'
import type { FilteredRow, KindFilter, Line } from '../../../plugin/core/filters.ts'
import { RowPresses } from '../../../plugin/core/presses.ts'
import { line_items } from './lines.ts'
import { DECISIONS_FILE, IDEAS_FILE, CHANGELOG_FILE, PROJECT_FILE, level_of } from '../../../plugin/core/repo.ts'
import { draw_diagrams, link_target, md } from './markdown.ts'
import { Drafts } from './memory.ts'
import type { Where } from './markdown.ts'
import type { CssToView, FromView, ToView } from './messages.ts'
import type { FileRow, RepoBlock, ScopeRow } from './repo.ts'

// what the page keeps while it is hidden: the kind filter, the conversation it was set for, and the folds of the
// Repository blocks
type Kept = { session?: string; filter?: KindFilter; flipped?: string[] }
// Antigravity's stand-in keeps nothing
declare function acquireVsCodeApi(): { postMessage(m: FromView): void; getState?(): Kept | undefined; setState?(kept: Kept): void }
const vscode = acquireVsCodeApi()

let last: ToView | undefined
// what the person has typed in each box, kept across redraws
const drafts = new Drafts()
const row_presses = new RowPresses()
let askingDelete = false
// the status filter's dropdown stays open across redraws
let filterOpen = false
// which kinds of item the tree shows. The page keeps this itself: a plugin of an earlier version would not
let kindFilter: KindFilter = 'everything'
function set_kind_filter(filter: KindFilter): void {
  kindFilter = filter
  vscode.setState?.({ ...vscode.getState?.(), session: last?.current, filter })
  draw()
}
// what of the Repository blocks is not as it starts (open or closed), for every conversation alike
let flipped = vscode.getState?.()?.flipped ?? []
function flip(key: string): void {
  flipped = set_in(flipped, key, !flipped.includes(key))
  vscode.setState?.({ ...vscode.getState?.(), flipped })
  draw()
}

function where(): Where | undefined {
  return last === undefined ? undefined : { cwd: last.cwd, home: last.home, files: last.files }
}

function send(action: Action): void {
  vscode.postMessage({ type: 'act', action })
}

// Folds, cards and settings change in the page at once; the plugin's next pane confirms them.
// A click shows at once. Until the plugin has taken it (it takes clicks between its tool calls),
// each pane that arrives still gets the change laid over it, and the pane says it is queued.
let laid: ((p: PaneState) => void)[] = []
function soon(change: (p: PaneState) => void, action: Action): void {
  laid.push(change)
  if (last?.pane !== undefined) {
    change(last.pane)
    draw()
  }
  send(action)
}

// the agent the pane belongs to, by name, and what its host can do
function agent(pane: PaneState | undefined): string {
  return pane?.host?.agent ?? 'Claude'
}
function can(pane: PaneState | undefined, cap: 'usageBars' | 'autoCompact' | 'compactReminder' | 'manualUsageControls' | 'scheduledResume' | 'deleteConversation' | 'siblingSessions'): boolean {
  const caps = pane?.host?.capabilities
  // a plugin from before hosts were named is Claude Code
  return caps === undefined ? cap === 'usageBars' || cap === 'autoCompact' || cap === 'deleteConversation' : caps[cap] === true
}

function set_in(list: string[] | undefined, id: string, on: boolean): string[] {
  const l = list ?? []
  return on ? (l.includes(id) ? l : [...l, id]) : l.filter(x => x !== id)
}

// ---------------------------------------------------------------- elements

type Child = string | false | undefined | null | Element | Child[]
type Attr = string | number | boolean | undefined | ((e: Event) => void)

function h(tag: string, attrs: Record<string, Attr> = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v)
    else if (v === true) el.setAttribute(k, '')
    else el.setAttribute(k, String(v))
  }
  const add = (c: Child): void => {
    if (c === undefined || c === null || c === false) return
    if (Array.isArray(c)) c.forEach(add)
    else if (typeof c === 'string') el.append(document.createTextNode(c))
    else el.append(c)
  }
  children.forEach(add)
  return el
}

// A Material Design icon (Pictogrammers' set, Apache-2.0), drawn as an inline SVG in the text's colour.
function mdi(path: string, cls = 'mdi'): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', cls)
  svg.setAttribute('aria-hidden', 'true')
  const p = document.createElementNS(NS, 'path')
  p.setAttribute('d', path)
  svg.append(p)
  return svg
}

const STATUS_ICON: Record<ItemStatus, string> = {
  active: mdiRun,
  open: mdiCircleMedium,
  waiting: mdiTimerSand,
  done: mdiCheckBold,
  dropped: mdiCloseThick,
}


function link_button(label: string, onclick: () => void, title?: string, cls = 'ghost', key?: string): HTMLElement {
  return h('button', { class: cls, type: 'button', onclick, title, 'data-key': key }, label)
}

function button(label: string, onclick: (e: Event) => void, kind: 'primary' | 'secondary' = 'secondary', title?: string): HTMLElement {
  return h('button', { class: `btn ${kind}`, type: 'button', onclick, title }, label)
}

// A one-line box with its send button; its text survives redraws, Enter sends. accepts: whether a press on the button
// counts; session: whose box it is
function entry(key: string, placeholder: string, label: string, onsend: (text: string) => void, accepts: (e: Event) => boolean = () => true, session = last?.current): HTMLElement {
  const input = h('input', { type: 'text', placeholder, 'data-key': key, 'aria-label': placeholder }) as HTMLInputElement
  input.value = drafts.get(session, key)
  const go = () => {
    const text = input.value.trim()
    if (text === '') return
    drafts.set(session, key, '')
    input.value = ''
    onsend(text)
  }
  input.addEventListener('input', () => drafts.set(session, key, input.value))
  input.addEventListener('keydown', e => {
    if ((e as KeyboardEvent).key === 'Enter') {
      e.preventDefault()
      go()
    }
  })
  return h('div', { class: 'entry' }, input, button(label, e => accepts(e) && go(), 'primary'))
}

function select(key: string, value: string, options: { value: string; label: string }[], onpick: (value: string) => void, label: string): HTMLElement {
  return h(
    'select',
    { 'data-key': key, 'aria-label': label, onchange: (e: Event) => onpick((e.target as HTMLSelectElement).value) },
    options.map(o => h('option', { value: o.value, selected: o.value === value }, o.label)),
  )
}

// ---------------------------------------------------------------- sections

function card(pane: PaneState, key: string, title: string, tools: Child, ...body: Child[]): HTMLElement {
  const shut = (pane.shutSections ?? []).includes(key)
  return h(
    'section',
    { class: 'card', 'data-card': key },
    h(
      'header',
      {},
      h(
        'button',
        {
          class: 'fold',
          type: 'button',
          'aria-expanded': shut ? 'false' : 'true',
          onclick: () => soon(p => (p.shutSections = set_in(p.shutSections, key, !shut)), { type: 'shut', section: key, on: !shut }),
        },
        mdi(shut ? mdiChevronRight : mdiChevronDown),
      ),
      h('h2', {}, title),
      !shut && tools,
    ),
    !shut && h('div', { class: 'body' }, ...body),
  )
}

// What a box or a button of an item is known by across redraws: an id moves with its place
function key_of(name: string, n: Item): string {
  return `${name}-${n.uid ?? n.id}`
}

// An item as a click names it: a plugin from 0.63 on goes by the uid, an earlier one by the id
function named(n: Item): { id: string; uid?: number } {
  return { id: n.id, ...(n.uid === undefined ? {} : { uid: n.uid }) }
}

// The id a drawn item has in a pane that came since
function id_in(p: PaneState, n: Item): string {
  return drawn_item([...p.tasks.items, ...(p.tasks.notes ?? [])], n)?.id ?? n.id
}

// A row's icon: a page for a note, a filled ? for an open decision and scales for a settled one. A task shows its
// status, rolled up from below (a parent never shows done while work under it is open), ringed when it comes from
// below rather than the item's own status
function line_icon(n: Node): HTMLElement {
  if (n.kind === 'note') {
    const is_record = (n as Line).is_record === true
    return h('span', { class: 'icon s-note', title: is_record ? 'a decision once made' : 'a note' }, mdi(is_record ? mdiScaleBalance : mdiNoteTextOutline))
  }
  const status = rolled(n)
  const own = is_open_decision(n) ? 'decision' : n.status
  if (rolled_from_below(n)) {
    return h(
      'span',
      { class: `icon s-${status} rolled`, title: `Shows ${rolled_word(status)}: from the work under it (its own status: ${rolled_word(own)})` },
      mdi(status === 'decision' ? mdiHelp : STATUS_ICON[status]),
    )
  }
  if (n.kind === 'decision') return h('span', { class: `icon s-${status}`, title: `a decision, ${is_open_decision(n) ? 'waiting on you' : n.status === 'dropped' ? 'dropped' : 'settled'}` }, mdi(is_open_decision(n) ? mdiHelpRhombus : mdiScaleBalance))
  return h('span', { class: `icon s-${status}`, title: rolled_word(status) }, mdi(status === 'decision' ? mdiHelp : STATUS_ICON[status]))
}

function comments(n: Item): HTMLElement | undefined {
  const list = n.comments ?? []
  if (list.length === 0) return undefined
  return h(
    'ul',
    { class: 'thread' },
    list.map(c =>
      h('li', { class: `by-${c.by}` }, h('span', { class: 'who' }, c.by === 'person' ? 'You' : c.by === 'agent' ? agent(last?.pane) : 'Claude'), md(c.text, 'said', where())),
    ),
  )
}

function settled_options(n: Item): HTMLElement | undefined {
  if (n.options.length === 0) return undefined
  return h(
    'div',
    { class: 'options' },
    n.options.map(o => {
      const picked = n.note.trim() === o.trim()
      return h('span', { class: `chip${picked ? ' picked' : ' passed'}` }, picked ? `✓ ${o}` : o)
    }),
  )
}

// Where the person answers: a decision's options and its own-words box, or a task's comment box.
// An answer settles the decision and a comment joins its thread on the page at once
function say(n: Item, type: 'answer' | 'comment', text: string): void {
  const said = text.trim()
  if (said === '') return
  soon(
    p => {
      const it = drawn_item(p.tasks.items, n)
      if (it === undefined || (it.comments ?? []).some(c => c.by === 'person' && c.text === said)) return
      if (type === 'answer') Object.assign(it, { status: 'done', note: said })
      it.comments = [...(it.comments ?? []), { by: 'person', text: said }]
    },
    { type, ...named(n), text: said },
  )
}

function reply(n: Item): HTMLElement {
  const open = is_open_decision(n)
  return h(
    'div',
    { class: 'reply' },
    open &&
      n.options.length > 0 &&
      h(
        'div',
        { class: 'options' },
        n.options.map((o, i) => button(o, e => is_meant(e, n, true) && say(n, 'answer', o), i === 0 ? 'primary' : 'secondary')),
      ),
    entry(
      key_of('reply', n),
      open ? 'Or answer in your own words' : `Comment on ${n.id}`,
      'Send',
      text => say(n, open ? 'answer' : 'comment', text),
      e => is_meant(e, n, open),
    ),
  )
}

// The title's look: open and active work blue, work waiting on someone (or a decision under it) yellow, a request to
// delete red, finished work plain, a note muted.
function tone(n: Node, staged: ReadonlySet<string>): string {
  if (staged.has(n.id)) return 'staged'
  if (n.kind === 'note') return 'note'
  const status = rolled(n)
  if (status === 'dropped') return 'dropped'
  if (status === 'done') return 'closed'
  // yellow: waiting on the person (an open decision, or one under it); green: waiting on something
  // outside, such as CI or a review
  if (n.kind === 'decision' || awaits_decision(n)) return 'waiting'
  if (status === 'waiting') return 'external'
  return 'live'
}

// Waiting tasks with no work under them: they wait on something outside
function waiting_outside(nodes: Node[]): number {
  return nodes.reduce((sum, n) => sum + (n.children.length === 0 ? (n.status === 'waiting' && n.kind !== 'decision' ? 1 : 0) : waiting_outside(n.children)), 0)
}

function note_details(n: Item): HTMLElement {
  return h(
    'div',
    { class: 'details' },
    n.description.trim() !== '' ? md(n.description, 'prose', where()) : h('p', { class: 'muted no-desc' }, 'No text beyond its title.'),
    comments(n),
  )
}

function details(pane: PaneState, n: Item): HTMLElement {
  if (n.kind === 'note') return note_details(n)
  const check = n.ref !== undefined && is_polled(n.ref) && !is_closed(n.status) ? pane.checks?.[n.ref] : undefined
  const watched = n.ref !== undefined && is_polled(n.ref) && !is_closed(n.status) && pane.checks !== undefined
  return h(
    'div',
    { class: `details${is_open_decision(n) ? ' asking' : ''}` },
    n.description.trim() !== '' ? md(n.description, 'prose', where()) : n.kind !== 'decision' && h('p', { class: 'muted no-desc' }, 'No description yet.'),
    n.note.trim() !== '' && h('div', { class: `details-note${n.status === 'waiting' ? (n.kind === 'decision' ? ' waiting' : ' external') : ''}` }, n.note),
    ref_url(n.ref) !== undefined && h('div', { class: 'details-check' }, h('a', { href: ref_url(n.ref) }, ref_url(n.ref))),
    watched && h('div', { class: `details-check${check?.error === undefined ? '' : ' failed'}` }, `${n.ref} · ${check_label(check, Date.now())}`),
    n.kind === 'decision' && md(n.explanation ?? '', 'prose', where()),
    n.kind === 'decision' && is_closed(n.status) && settled_options(n),
    comments(n),
    reply(n),
  )
}

// A row as a press knows it; a note without a uid (a plugin before 0.62) passes its id on when it goes
function row_name(n: Item): string {
  return n.uid === undefined ? `${n.id} ${item_title(n)}` : `uid ${n.uid}`
}

// Whether a press on an item's button counts, and is not the second half of a double press on another item. away: whether
// it can take the item away and bring the next one under the pointer
function is_meant(e: Event, n: Item, away: boolean): boolean {
  const { detail, clientX, clientY } = e as MouseEvent
  const press = { item: row_name(n), at: Date.now(), ...(detail === 0 ? {} : { x: clientX, y: clientY }) }
  if (!row_presses.accepts(press)) return false
  if (away) row_presses.takes_away(press)
  return true
}

// One button of a row; away as for is_meant
function row_button(n: Node, name: string, icon: string, title: string, action: Action, away: boolean): HTMLElement {
  const press = (e: Event) => is_meant(e, n, away) && send(action)
  return h('button', { class: 'act', type: 'button', onclick: press, title, 'aria-label': title, 'data-key': key_of(name, n) }, mdi(icon))
}

// What a row's buttons do: remove a note; start, finish or drop an open task
function row_actions(n: Node): HTMLElement[] {
  if (n.kind === 'note') {
    const more = notes_under(n)
    const title = `Remove ${n.id}${more === 0 ? '' : more === 1 ? ' and the note under it' : ` and the ${more} notes under it`}`
    return [row_button(n, 'remove', mdiDeleteOutline, title, { type: 'removeNote', ...named(n) }, true)]
  }
  // a decision is settled by its answer, not started, done or dropped from the row
  if (is_closed(n.status) || n.kind === 'decision') return []
  return [
    row_button(n, 'run', mdiPlay, `Start ${n.id} now`, { type: 'run', ...named(n) }, false),
    row_button(n, 'done', mdiCheck, `Mark ${n.id} done`, { type: 'done', ...named(n) }, true),
    row_button(n, 'drop', mdiClose, `Drop ${n.id}`, { type: 'drop', ...named(n) }, true),
  ]
}

function id_segment(n: Item): HTMLElement {
  return link_button(n.id, () => send({ type: 'ref', ...named(n) }), `${n.id}: put it in the prompt`, 'id', key_of('ref', n))
}

// What a decision's row says beside its title: the answer, or what there is to choose from
function answer_segment(n: Node): HTMLElement | false {
  const text = answer_words(n)
  return text !== '' && h('span', { class: 'answer', title: text }, text)
}

// How a row stands in the tree. fold: whether its children are shown; none when it has no arrow, for lack of children
// or because a filter always shows what it found. hidden: how many lines a fold hides. is_context: only there to say
// where a match belongs.
type RowPlace = { fold: 'shown' | 'folded' | 'none'; hidden: number; is_context?: boolean }

function row(pane: PaneState, n: Node, staged: ReadonlySet<string>, { fold, hidden, is_context = false }: RowPlace): HTMLElement {
  const folded = fold === 'folded'
  const open = (pane.expanded ?? []).includes(n.id)
  const is_top = n.parent === null
  return h(
    'div',
    { class: `row k-${n.kind}${open ? ' open' : ''}${is_top ? ' top-row' : ''}${is_open_decision(n) ? ' asking' : ''}${is_context ? ' context' : ''}`, 'data-id': n.id, 'data-row': row_name(n) },
    fold === 'none'
      ? h('span', { class: 'leaf' })
      : h(
            'button',
            {
              class: 'chev',
              type: 'button',
              'data-key': key_of('fold', n),
              'aria-expanded': folded ? 'false' : 'true',
              title: folded ? 'Show its items' : 'Hide its items',
              onclick: () => soon(p => (p.folded = set_in(p.folded, id_in(p, n), !folded)), { type: 'fold', ...named(n), on: !folded }),
            },
            mdi(folded ? mdiChevronRight : mdiChevronDown),
          ),
    h(
      'span',
      { class: `chip-group t-${tone(n, staged)}` },
      line_icon(n),
      id_segment(n),
      h(
        'button',
        {
          class: 'title',
          type: 'button',
          'data-key': key_of('open', n),
          'aria-expanded': open ? 'true' : 'false',
          title: open ? 'Hide details' : 'Show details',
          onclick: () => soon(p => (p.expanded = set_in(p.expanded, id_in(p, n), !open)), { type: 'expand', ...named(n), on: !open }),
        },
        item_title(n),
      ),
      !open && answer_segment(n),
      n.late === true && h('span', { class: 'late', title: 'Added after the first agent started' }, 'added later'),
      row_actions(n),
    ),
    folded && h('span', { class: 'more' }, `+${hidden}`),
  )
}

function tree(pane: PaneState, nodes: Node[], staged: ReadonlySet<string>, is_top: boolean): HTMLElement {
  const { rows, hidden } = status_rows(nodes, hidden_statuses(pane))
  // what the filter hides at this level, counted on one row at its end: "✓ 3 done · ✕ 1 dropped"
  const summary = hidden.map(({ status, count: n }) => h('span', { class: `s-${status}` }, mdi(STATUS_ICON[status]), ` ${n} ${status}`))
  return h(
    'ul',
    { class: is_top ? 'tree roots' : 'tree' },
    rows.map(n => {
      const folded = n.children.length > 0 && (pane.folded ?? []).includes(n.id)
      return h(
        'li',
        { 'data-line': key_of('open', n) },
        row(pane, n, staged, { fold: n.children.length === 0 ? 'none' : folded ? 'folded' : 'shown', hidden: descendants(n) }),
        (pane.expanded ?? []).includes(n.id) && details(pane, n),
        n.children.length > 0 && !folded && tree(pane, n.children, staged, false),
      )
    }),
    summary.length > 0 && h('li', { class: 'hidden-summary', title: 'Hidden by the status filter' }, ...summary.flatMap((x, i) => (i === 0 ? [x] : [' · ', x]))),
  )
}

function rows_in(rows: FilteredRow[]): number {
  return rows.reduce((sum, found) => sum + 1 + rows_in(found.children), 0)
}

// What the kind filter found, under the items it belongs to. Folds of those do not count here, so nothing found is
// hidden; a note's own fold does.
function filtered_tree(pane: PaneState, rows: FilteredRow[], staged: ReadonlySet<string>, is_top: boolean): HTMLElement {
  return h(
    'ul',
    { class: `tree filtered-tree${is_top ? ' roots' : ''}` },
    rows.map(({ node, is_match, children }) => {
      const can_fold = kindFilter === 'notes' && is_match && children.length > 0
      const folded = can_fold && (pane.folded ?? []).includes(node.id)
      return h(
        'li',
        { 'data-line': key_of('open', node) },
        row(pane, node, staged, { fold: folded ? 'folded' : can_fold ? 'shown' : 'none', hidden: rows_in(children), is_context: !is_match }),
        (pane.expanded ?? []).includes(node.id) && details(pane, node),
        children.length > 0 && !folded && filtered_tree(pane, children, staged, false),
      )
    }),
  )
}

// Expand all, Collapse all and Expand open act once, now. In the tree they fold branches; while a filter shows
// decisions, they show or hide those decisions' details.
function fold_tools(pane: PaneState, nodes: Node[]): HTMLElement[] {
  const fold = (mode: 'expand' | 'collapse' | 'open') => () => {
    const shut = folded_by(nodes, mode)
    soon(p => (p.folded = shut.map(n => n.id)), { type: 'foldAll', section: 'tasks', mode })
    // a plugin before 0.63 folds only what has tasks or decisions under it
    if (last?.mismatch === undefined) return
    const known = new Set(branches(nodes).map(n => n.id))
    for (const n of shut) if (!known.has(n.id)) send({ type: 'fold', ...named(n), on: true })
  }
  const show = (mode: 'expand' | 'collapse' | 'open') => () => {
    const decisions = pane.tasks.items.filter(i => i.kind === 'decision')
    const ids = new Set(decisions.map(d => d.id))
    const shown = mode === 'expand' ? decisions : mode === 'collapse' ? [] : decisions.filter(is_open_decision)
    soon(p => (p.expanded = [...(p.expanded ?? []).filter(id => !ids.has(id)), ...shown.map(d => d.id)]), { type: 'foldAll', section: 'decisions', mode })
  }
  switch (kindFilter) {
    case 'notes':
      return []
    case 'open_decisions':
      return [link_button('Expand all', show('open'), 'Show the details of every open decision'), link_button('Collapse all', show('collapse'), 'Hide the details of every decision')]
    case 'decisions':
      return [
        link_button('Expand all', show('expand'), 'Show the details of every decision'),
        link_button('Collapse all', show('collapse'), 'Hide the details of every decision'),
        link_button('Expand open', show('open'), 'Show the details of the open decisions only'),
      ]
    case 'everything':
      return [
        link_button('Expand all', fold('expand')),
        link_button('Collapse all', fold('collapse')),
        link_button('Expand open', fold('open'), 'Fold the finished branches now, open the rest'),
      ]
  }
}

const STATUSES: { status: ItemStatus; label: string }[] = [
  { status: 'active', label: 'Active' },
  { status: 'open', label: 'Open' },
  { status: 'waiting', label: 'Waiting' },
  { status: 'done', label: 'Done' },
  { status: 'dropped', label: 'Dropped' },
]

function hidden_statuses(pane: PaneState): Set<string> {
  return new Set(pane.hidden ?? (pane.showDone === false ? ['done', 'dropped'] : []))
}

// Which statuses the tree shows: a dropdown of checkboxes
function status_filter(pane: PaneState): HTMLElement {
  const hidden = hidden_statuses(pane)
  const shownLabels = STATUSES.filter(s => !hidden.has(s.status)).map(s => s.label.toLowerCase())
  const summary = hidden.size === 0 ? 'Show: all' : shownLabels.length === 0 ? 'Show: none' : `Show: ${shownLabels.length} of ${STATUSES.length}`
  const box = h('details', { class: 'filter' }) as HTMLDetailsElement
  box.open = filterOpen
  box.addEventListener('toggle', () => (filterOpen = box.open))
  box.append(
    h('summary', { title: 'Which task statuses to show' }, summary),
    h(
      'div',
      { class: 'filter-menu' },
      STATUSES.map(({ status, label }) => {
        const input = h('input', { type: 'checkbox' }) as HTMLInputElement
        input.checked = !hidden.has(status)
        input.addEventListener('change', () => {
          const next = STATUSES.map(s => s.status).filter(st => (st === status ? !input.checked : hidden.has(st)))
          soon(p => (p.hidden = next), { type: 'setting', key: 'hidden', value: next })
        })
        return h('label', {}, input, ` ${label}`)
      }),
    ),
  )
  return box
}

// Which kinds of item the tree shows, each with how many there are
function kind_filter(lines: Line[]): HTMLElement {
  const box = select(
    'kind-filter',
    kindFilter,
    filter_options(lines),
    value => is_kind_filter(value) && set_kind_filter(value),
    'Which kinds of item to show',
  )
  box.classList.add('kind-filter')
  box.classList.toggle('on', kindFilter !== 'everything')
  return box
}

// The tree, or what the kind filter leaves of it
function lines_shown(pane: PaneState, nodes: Node[], staged: ReadonlySet<string>): Child[] {
  if (kindFilter === 'everything') {
    return [nodes.length === 0 ? h('p', { class: 'muted' }, `Nothing here yet; ${agent(pane)} adds tasks, decisions and notes as the conversation goes.`) : tree(pane, nodes, staged, true)]
  }
  const rows = filtered_rows(nodes, kindFilter)
  return [
    h(
      'p',
      { class: 'filtered' },
      h('span', {}, rows.length === 0 ? NOTHING_FOUND[kindFilter] : FILTER_HINT),
      link_button('Show everything', () => set_kind_filter('everything'), undefined, 'ghost', 'show-everything'),
    ),
    rows.length > 0 && filtered_tree(pane, rows, staged, true),
  ]
}

// How deep items may nest below a top task; a plugin from before 0.62 has no such limit
function max_depth(pane: PaneState): HTMLElement | false {
  if (pane.tasks.counters.layout === undefined) return false
  return h(
    'label',
    { class: 'inline', title: 'How deep items may nest below a top task' },
    ' nest ',
    select('max-depth', String(pane.tasks.maxDepth ?? MAX_DEPTH), MAX_DEPTHS, v => soon(p => (p.tasks.maxDepth = Number(v)), { type: 'setting', key: 'maxDepth', value: Number(v) }), 'Levels below a top task'),
  )
}

function setting_toggle(label: string, on: boolean, key: 'autoCompact' | 'autoClose' | 'showDone', show: [string, string] = ['on', 'off']): HTMLElement {
  return link_button(`${label}${on ? show[0] : show[1]}`, () => soon(p => (p[key] = !on), { type: 'setting', key, value: !on }))
}

// The items offered as GitHub issues: the person ticks the ones to file
function issues_offer(pane: PaneState): HTMLElement | false {
  const offer = pane.tasks.pendingIssues
  const list = offered(pane.tasks)
  if (offer === undefined || list.length === 0) return false
  const picked = list.filter(i => offer.ticked.includes(i.uid as number)).length
  const file = button('File', () => send({ type: 'fileIssues', repo: offer.repo }), 'primary')
  file.textContent = `File ${picked}`
  ;(file as HTMLButtonElement).disabled = picked === 0
  return h(
    'div',
    { class: 'issues-offer' },
    h('div', { class: 'issues-title' }, `File left-open items as issues on ${offer.repo}?`),
    offer.isPublic && h('p', { class: 'warn' }, 'This repository is public: anyone can read the item, its steps and its notes.'),
    list.map(i => {
      const uid = i.uid as number
      const input = h('input', { type: 'checkbox', 'data-key': `issue-${uid}` }) as HTMLInputElement
      input.checked = offer.ticked.includes(uid)
      input.addEventListener('change', () => {
        const on = input.checked
        soon(p => {
          p.tasks = tick_issue(p.tasks, uid, on)
        }, { type: 'tickIssue', uid, on })
      })
      const notes = related_notes(pane.tasks, i).map(n => n.id)
      return h('label', {}, input, ` ${i.id} ${i.title}`, notes.length > 0 && h('span', { class: 'muted' }, ` with ${notes.join(', ')}`))
    }),
    h('div', { class: 'bar-buttons' }, file, button('File none', () => send({ type: 'keepIssues' }))),
  )
}

function tasks_card(pane: PaneState): HTMLElement {
  const lines = line_items(pane.tasks)
  const nodes = tree_of(lines)
  // the posted items without the notes, which the counts leave out
  const work = tree_of(pane.tasks.items)
  const staged = new Set(pane.tasks.pendingDelete ?? [])
  // Smart expand is the standing setting (the plugin's auto-close): while the agent works, a branch folds when it
  // finishes and a new decision opens
  const smart = pane.autoClose !== false
  const tools = h(
    'div',
    { class: 'tools' },
    fold_tools(pane, nodes),
    link_button(
      smart ? '✓ Smart expand' : 'Smart expand',
      () => soon(p => (p.autoClose = !smart), { type: 'setting', key: 'autoClose', value: !smart }),
      smart ? 'On: finished branches fold, branches with new work open and new decisions open; your own folds stay until one of those happens. Press to turn off' : 'Off: the tree stays as you leave it; press to fold finished branches and open new work and decisions as they come',
      smart ? 'ghost on' : 'ghost',
    ),
  )
  // the counts: linked badges of one width, each an icon, a number and a word
  const badge = (cls: string, icon: string, n: number, word: string, title: string) =>
    h('span', { class: `badge ${cls}`, title: `${n} ${title}` }, mdi(icon), h('b', {}, String(n)), h('span', { class: 'word' }, word))
  const counts = h(
    'div',
    { class: 'counts' },
    badge('s-total', mdiFormatListBulleted, pane.tasks.items.length, 'Total', 'tasks and decisions in all'),
    badge('s-active', STATUS_ICON.active, count(work, 'active'), 'Active', 'active'),
    badge('s-waiting', mdiHelp, lines.filter(is_open_decision).length, 'Pending decision', 'decisions waiting on you'),
    badge('s-external', STATUS_ICON.waiting, waiting_outside(work), 'Waiting', 'waiting on CI, a review or another outside event'),
    badge('s-open', STATUS_ICON.open, count(work, 'open'), 'Open', 'open'),
    badge('s-done', STATUS_ICON.done, count(work, 'done'), 'Done', 'done'),
    badge('s-dropped', STATUS_ICON.dropped, count(work, 'dropped'), 'Dropped', 'dropped'),
  )
  // one line after the title: the fold controls and the filter, then space, then the counts
  // line one, after the title: the fold controls and the filter; line two: the counts, full width
  const head = [h('div', { class: 'tasks-head' }, h('div', { class: 'controls' }, tools, kind_filter(lines), kindFilter === 'everything' && status_filter(pane), max_depth(pane))), counts]
  return card(
    pane,
    'tasks',
    'Tasks',
    head,
    staged.size > 0 &&
      h(
        'div',
        { class: 'confirm' },
        h('span', {}, `${agent(pane)} asks to delete ${delete_request(pane.tasks)}`),
        button('Delete', () => send({ type: 'confirmDelete', uids: staged_uids(pane.tasks) }), 'primary'),
        button('Keep', () => send({ type: 'keepDelete' })),
      ),
    issues_offer(pane),
    lines_shown(pane, nodes, staged),
    entry('new-task', 'New task, or a GitHub issue link', 'Add', text => send({ type: 'addTask', text })),
    note_entry(pane),
  )
}

// The box for a note of the person's own, or for a decision made without a question
function note_entry(pane: PaneState): HTMLElement {
  const kind: NoteKind = pane.noteKind ?? 'note'
  return h(
    'div',
    { class: 'note-add' },
    select(
      'note-kind',
      kind,
      [
        { value: 'note', label: 'Note' },
        { value: 'decision', label: 'Decision' },
      ],
      v => soon(p => (p.noteKind = v as NoteKind), { type: 'setting', key: 'noteKind', value: v as NoteKind }),
      'Kind of note',
    ),
    entry('new-note', kind === 'decision' ? 'Record a decision (its first line is the title)' : 'Add a note (its first line is the title)', 'Add', text => send({ type: 'addNote', text, kind })),
  )
}

// ---------------------------------------------------------------- what waits on the person

// Shows a line in the tree whatever hides it, opens its details, and puts the focus on it
function go_to(pane: PaneState, id: string): void {
  const lines = line_items(pane.tasks)
  const target = lines.find(line => line.id === id)
  if (target === undefined) return
  if (kindFilter !== 'everything' && !matches(target, kindFilter)) set_kind_filter('everything')
  if ((pane.shutSections ?? []).includes('tasks')) soon(p => (p.shutSections = set_in(p.shutSections, 'tasks', false)), { type: 'shut', section: 'tasks', on: false })
  for (const above of lineage(by_id_of(lines), target.parent)) {
    if ((pane.folded ?? []).includes(above.id)) soon(p => (p.folded = set_in(p.folded, id_in(p, above), false)), { type: 'fold', ...named(above), on: false })
  }
  if (!(pane.expanded ?? []).includes(id)) soon(p => (p.expanded = set_in(p.expanded, id_in(p, target), true)), { type: 'expand', ...named(target), on: true })

  const title = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key_of('open', target))}"]`)
  if (title === null) return
  title.focus({ preventScroll: true })
  const covered = document.querySelector('.waiting-on-you')?.getBoundingClientRect().height ?? 0
  window.scrollBy(0, title.getBoundingClientRect().top - covered - 12)
}

// Every open decision by name, above all cards and in view while the page scrolls, whatever the folds, the filters and
// the Tasks card hide
function waiting_on_you(pane: PaneState): HTMLElement[] {
  const waiting = line_items(pane.tasks).filter(is_open_decision)
  if (waiting.length === 0) return []
  return [
    h(
      'section',
      { class: 'waiting-on-you', 'aria-label': 'Decisions waiting on you' },
      h('h2', {}, mdi(mdiHelpRhombus), waiting.length === 1 ? '1 decision waits on you' : `${waiting.length} decisions wait on you`),
      h(
        'ul',
        {},
        waiting.map(d =>
          h(
            'li',
            {},
            h('button', { type: 'button', 'data-key': key_of('go-to', d), title: `Go to ${d.id} to answer it`, onclick: () => go_to(pane, d.id) }, h('span', { class: 'id' }, d.id), h('span', { class: 'question' }, d.title)),
          ),
        ),
      ),
    ),
  ]
}

function bar(percent: number, askAt = 80): HTMLElement {
  const p = Math.max(0, Math.min(100, percent))
  const fill = h('div', { class: 'fill' })
  fill.style.width = `${p}%`
  const level = p >= askAt ? 'red' : p >= askAt - 20 ? 'yellow' : p >= askAt - 40 ? 'blue' : 'green'
  return h('div', { class: `bar lvl-${level}` }, fill)
}

// Auto-compact sits with the context it frees
function auto_compact(pane: PaneState, label = 'Auto-compact: '): HTMLElement {
  const on = pane.autoCompact === true
  return h(
    'span',
    { class: 'auto-compact' },
    setting_toggle(label, on, 'autoCompact'),
    on &&
      h(
        'label',
        { class: 'inline' },
        ' after ',
        select('compact-depth', String(pane.compactDepth ?? DEFAULT_COMPACT_DEPTH), COMPACT_DEPTHS, v => soon(p => (p.compactDepth = Number(v)), { type: 'setting', key: 'compactDepth', value: Number(v) }), 'Auto-compact after'),
      ),
  )
}

function usage_card(pane: PaneState, now: number): HTMLElement {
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
        button('Compact', () => send({ type: 'compact' }), 'secondary', 'Compact the conversation now'),
        h(
          'span',
          { class: 'when split' },
          auto_compact(pane),
          h('span', {}, ctx.tokens !== undefined ? `${kilo(ctx.tokens)} / ${kilo(ctx.window)} tokens` : ''),
        ),
      ),
    )
  }
  const asked = new Set<string>()
  for (const w of [...(pane.usage ?? [])].sort((a, b) => usage_order(a.kind) - usage_order(b.kind))) {
    const which = threshold_kind(w.kind)
    // one Ask-at per kind of window, on the first of its rows
    const first = !asked.has(which)
    asked.add(which)
    const key = which === 'weekly' ? 'weeklyThreshold' : 'threshold'
    const value = which === 'weekly' ? (pane.weeklyThreshold ?? pane.threshold ?? 80) : (pane.threshold ?? 80)
    rows.push(
      h(
        'div',
        { class: 'usage' },
        h('span', { class: 'label' }, usage_label(w.kind)),
        bar(w.percentUsed, value),
        h('span', { class: 'pct' }, `${Math.round(w.percentUsed)}%`),
        first
          ? select(
              `ask-${which}`,
              String(value),
              ASK_AT.map(p => ({ value: String(p), label: `Ask ${p}%` })),
              v => soon(p => (p[key] = Number(v)), { type: 'setting', key, value: Number(v) }),
              `Ask at, ${which}`,
            )
          : h('span', {}),
        h('span', { class: 'when' }, until(w.resetsAt, now)),
      ),
    )
  }
  const pacing = pacing_rows(pane, now)
  return card(
    pane,
    'usage',
    'Usage',
    undefined,
    rows.length === 0 ? h('p', { class: 'muted' }, 'No usage reading yet; it arrives with the next response.') : rows,
    pacing.length > 0 && h('div', { class: 'pacing' }, pacing),
  )
}

// ---------------------------------------------------------------- hosts without usage readings

// Antigravity tells no usage, so the person paces the agent: lean mode, and a pause that resumes at a
// time. Auto-compact there is a reminder: the person runs /compact.
const PAUSES = [30, 60, 120]

function clock_time(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function in_time(at: number, now: number): string {
  const mins = Math.max(0, Math.ceil((at - now) / 60_000))
  return mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`
}

// the next time of day hh:mm comes round
function next_at(hhmm: string, now: number): number | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim())
  if (m === null || Number(m[1]) > 23 || Number(m[2]) > 59) return undefined
  const at = new Date(now)
  at.setHours(Number(m[1]), Number(m[2]), 0, 0)
  if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  return at.getTime()
}

function compact_banner(pane: PaneState): HTMLElement[] {
  if (!can(pane, 'compactReminder') || pane.compactDue !== true) return []
  return [
    h(
      'div',
      { class: 'bar-buttons confirm' },
      h('span', {}, 'A task closed at the auto-compact depth: run /compact in the chat to free context.'),
      button('Dismiss', () => soon(p => (p.compactDue = false), { type: 'dismissCompact' })),
    ),
  ]
}

// Lean mode and a pause that resumes at a time: in the Session card, or under the usage bars.
function pacing_rows(pane: PaneState, now: number): HTMLElement[] {
  if (!can(pane, 'manualUsageControls')) return []
  const lean = pane.leanMode === true
  const at = pane.resumeAt ?? 0
  const rows: HTMLElement[] = [
    h(
      'div',
      { class: 'session-row' },
      h('span', { class: 'label' }, 'Lean mode'),
      link_button(lean ? '✓ On' : 'Off', () => soon(p => (p.leanMode = !lean), { type: 'lean', on: !lean }), 'Shorter replies, fewer tool calls, no subagents', lean ? 'ghost on' : 'ghost'),
    ),
    at > now
      ? h(
          'div',
          { class: 'session-row' },
          h('span', { class: 'label' }, 'Paused'),
          h('span', {}, `resumes at ${clock_time(at)} (in ${in_time(at, now)})`),
          button('Resume now', () => soon(p => (p.resumeAt = 0), { type: 'resume' }), 'primary'),
          button('Cancel', () => soon(p => (p.resumeAt = 0), { type: 'clearResume' })),
        )
      : h(
          'div',
          { class: 'session-row' },
          h('span', { class: 'label' }, 'Pause'),
          h(
            'span',
            { class: 'tools' },
            PAUSES.map(mins =>
              link_button(mins >= 60 ? `${mins / 60}h` : `${mins}m`, () => {
                const until_ = Date.now() + mins * 60_000
                soon(p => (p.resumeAt = until_), { type: 'pause', at: until_ })
              }, `Stop after this step and resume in ${mins} minutes`),
            ),
          ),
          entry('resume-at', 'or until hh:mm', 'Pause', text => {
            const until_ = next_at(text, Date.now())
            if (until_ !== undefined) soon(p => (p.resumeAt = until_), { type: 'pause', at: until_ })
          }),
        ),
  ]
  if (can(pane, 'usageBars')) {
    const on = pane.autoResume !== false
    rows.push(
      h(
        'div',
        { class: 'session-row' },
        h('span', { class: 'label' }, 'At a limit'),
        link_button(on ? '✓ Resume when it resets' : 'Wait for me', () => soon(p => (p.autoResume = !on), { type: 'setting', key: 'autoResume', value: !on }), 'When a turn stops at a usage limit, resume the conversation when the limit resets', on ? 'ghost on' : 'ghost'),
      ),
    )
  }
  return rows
}

// The session's id, transcript and peer details, each with Copy: what another session, a script or
// a search through the transcripts needs to find this one
function id_rows(pane: PaneState): HTMLElement[] {
  const s = pane.session
  if (s === undefined || s.id === '') return []
  const row = (label: string, what: string, value: string | undefined, file = false): HTMLElement | undefined =>
    value === undefined || value === ''
      ? undefined
      : h(
          'div',
          { class: 'session-row id-row' },
          h('span', { class: 'label' }, label),
          file
            ? link_button(value, () => vscode.postMessage({ type: 'open', target: value }), `Open ${value}`, 'value mono')
            : h('span', { class: 'value mono', title: value }, value),
          button('Copy', () => vscode.postMessage({ type: 'copy', text: value, what }), 'secondary', `Copy the ${what}`),
        )
  return [
    row('Session ID', 'session ID', s.id),
    row('Transcript', 'transcript path', s.transcript, true),
    row('Scratchpad', 'scratchpad path', s.scratchpad, true),
    row('Peer name', 'peer name', s.peerName),
    row('Peer address', 'peer address', s.peerAddress),
  ].filter((r): r is HTMLElement => r !== undefined)
}

function session_card(pane: PaneState, now: number): HTMLElement {
  const rows = [...id_rows(pane), ...pacing_rows(pane, now)]
  if (can(pane, 'compactReminder')) {
    rows.push(h('div', { class: 'session-row' }, h('span', { class: 'label' }, 'Compact'), auto_compact(pane, 'Remind me to compact: ')))
  }
  return card(pane, 'usage', 'Session', undefined, rows)
}

// The session's MCP servers (hosts that switch them): each on or off now, all off, and which are held
// at each session's start. A switch shows at once; the plugin's next pane says how it went.
function mcp_card(pane: PaneState): HTMLElement[] {
  const m = pane.mcp
  if (m === undefined) return []
  const servers = sort_servers(m.servers)
  const tools = h(
    'span',
    { class: 'tools' },
    link_button(
      `Off at start: ${m.offAtStart ? 'on' : 'off'}`,
      () => soon(p => p.mcp !== undefined && (p.mcp.offAtStart = !m.offAtStart), { type: 'mcpOffAtStart', on: !m.offAtStart }),
      'Hold every MCP server at the start of each session, but those marked to start on',
      m.offAtStart ? 'ghost on' : 'ghost',
    ),
    servers.some(s => s.status === 'on') &&
      link_button(
        'All off',
        () => soon(p => p.mcp?.servers.forEach(s => s.status === 'on' && (s.status = 'off')), { type: 'mcpAllOff' }),
        'Switch every MCP server off now: their tools leave this session',
      ),
  )
  const rows = servers.map(s => {
    const on = s.status === 'on'
    const starts = m.startOn.includes(s.name)
    return h(
      'div',
      { class: 'session-row mcp-row', 'data-mcp': s.name },
      h('span', { class: 'label mono', title: s.message ?? s.name }, s.name),
      h('span', { class: `value mcp-${s.status}` }, mcp_status_label(s)),
      m.offAtStart &&
        link_button(
          starts ? '★ starts on' : '☆ starts off',
          () => soon(p => p.mcp !== undefined && (p.mcp.startOn = set_in(p.mcp.startOn, s.name, !starts)), { type: 'mcpStartOn', server: s.name, on: !starts }),
          starts ? 'Held at the start of each session like the others' : 'Let it connect at the start of each session',
          starts ? 'ghost on' : 'ghost',
        ),
      button(on ? 'Switch off' : 'Switch on', () => soon(p => p.mcp?.servers.forEach(x => x.name === s.name && (x.status = on ? 'off' : 'on')), { type: 'mcp', server: s.name, on: !on }), 'secondary', on ? 'Take its tools out of this session' : 'Connect it now'),
    )
  })
  return [card(pane, 'mcp', 'MCP servers', tools, rows.length === 0 ? h('p', { class: 'muted' }, 'No MCP servers seen in this session.') : rows)]
}

// Where usage has its own card (Claude Code), the ids get a Session card of their own
function ids_card(pane: PaneState): HTMLElement[] {
  const rows = id_rows(pane)
  return rows.length > 0 ? [card(pane, 'session', 'Session', undefined, rows)] : []
}

// A pause resumes the conversation when its time comes, once, from the open pane.
let resumeTimer: ReturnType<typeof setTimeout> | undefined
let resumedAt = 0
function keep_resume(pane: PaneState): void {
  if (resumeTimer !== undefined) clearTimeout(resumeTimer)
  resumeTimer = undefined
  const at = pane.resumeAt ?? 0
  // a host that times the resume itself (Claude Code) needs no open page for it
  if (!can(pane, 'manualUsageControls') || can(pane, 'scheduledResume') || at <= 0) return
  const wait = at - Date.now()
  if (wait <= 0) {
    if (resumedAt !== at) {
      resumedAt = at
      soon(p => (p.resumeAt = 0), { type: 'resume' })
    }
    return
  }
  // wake at least each minute, so the countdown stays current
  resumeTimer = setTimeout(() => {
    if (last !== undefined) last = { ...last, now: Date.now() }
    draw()
  }, Math.min(wait + 250, 60_000))
}

// ---------------------------------------------------------------- the repository's own tree

// A row of the Repository block. below: what it holds, drawn while it is open; end: what stands at its right
type RepoRow = { key: string; title: string; hint: string; press: () => void; icon?: string; tone?: string; is_open?: boolean; below?: () => Child; end?: Child }

function repo_row({ key, title, hint, press, icon, tone = 'note', is_open, below, end }: RepoRow): HTMLElement {
  return h(
    'li',
    { 'data-line': key },
    h(
      'div',
      { class: 'row', 'data-id': key },
      is_open === undefined
        ? h('span', { class: 'leaf' })
        : h('button', { class: 'chev', type: 'button', 'data-key': `fold ${key}`, 'aria-expanded': String(is_open), title: is_open ? 'Hide its items' : 'Show its items', onclick: () => flip(key) }, mdi(is_open ? mdiChevronDown : mdiChevronRight)),
      h('span', { class: `chip-group t-${tone}` }, icon !== undefined && h('span', { class: 'icon' }, mdi(icon)), h('button', { class: 'title', type: 'button', 'data-key': `open ${key}`, title: hint, onclick: press }, title)),
      end,
    ),
    is_open === true && below?.(),
  )
}

// What starts a session for a scope, or says that one runs: pressed, that one's pane shows
function start_or_running(session: string | undefined, root: string, scope: string, label: string, hint: string): HTMLElement {
  if (session === undefined) return button(label, () => vscode.postMessage({ type: 'start', root, scope }), 'secondary', hint)
  return link_button('● running', () => vscode.postMessage({ type: 'pick', session }), 'A session works on this: show its pane', 'ghost running')
}

// An open decision of a repository: its question, and its text and the answer box under it
function repo_decision({ title, body }: { title: string; body: string }, { root, folder }: RepoBlock): HTMLElement {
  const key = `${root} decision ${title}`
  const open = flipped.includes(key)
  // the repository's box, whichever conversation is shown. The text stays until the decision is gone: the answer may be refused
  const answer = (text: string) => {
    drafts.set('repository', key, text)
    vscode.postMessage({ type: 'resolve', root, title, text })
    draw()
  }
  return h(
    'li',
    { 'data-line': key },
    h(
      'div',
      { class: `row k-decision asking${open ? ' open' : ''}`, 'data-id': key },
      h('span', { class: 'leaf' }),
      h(
        'span',
        { class: 'chip-group t-waiting' },
        h('span', { class: 'icon' }, mdi(mdiHelpRhombus)),
        h('button', { class: 'title', type: 'button', 'data-key': `open ${key}`, 'aria-expanded': String(open), title: open ? 'Hide details' : 'Show details', onclick: () => flip(key) }, title),
      ),
    ),
    open &&
      h(
        'div',
        { class: 'details asking' },
        body !== '' && md(body, 'prose', last === undefined ? undefined : { cwd: folder, home: last.home, files: last.files }),
        h('div', { class: 'reply' }, entry(key, 'Your answer', 'Answer', answer, undefined, 'repository')),
      ),
  )
}

// A repository of the workspace. Every key in it starts with its folder: another one can hold the same names
function repo_card(repo: RepoBlock): HTMLElement {
  const { name, root, folder, tree, session, running } = repo
  const fold = `repo ${root}`
  const is_open = repo.open !== flipped.includes(fold)
  const waiting = tree?.decisions.length ?? 0
  const counts = [running > 0 && `${running} running`, waiting > 0 && `${waiting} decision${waiting === 1 ? '' : 's'}`].filter(Boolean).join(' · ')
  const open_file = (file: string) => () => vscode.postMessage({ type: 'open', target: `${folder}/${file}` })
  const file_row = (icon: string, tone: string) => (row: FileRow) => repo_row({ key: `${root} ${row.file}`, title: row.title, hint: `${row.title}\nOpen project/${row.file}`, press: open_file(row.file), icon, tone })
  const scope_row = (row: ScopeRow, more: Partial<RepoRow>) => repo_row({ key: `${root} ${row.scope}`, title: row.title, hint: `${row.title}\nOpen project/${row.file}`, press: open_file(row.file), tone: 'live', ...more })
  const list = (rows: HTMLElement[]) => h('ul', { class: 'tree' }, rows)

  const section = (title: string, starts_open: boolean, count: string, rows: () => HTMLElement[], file?: string) => {
    const key = `${root} section ${title}`
    const end = [count !== '' && h('span', { class: 'more' }, count), file !== undefined && link_button('Open file', open_file(file), `Open project/${file}`)]
    return repo_row({ key, title, hint: 'Show or hide its items', press: () => flip(key), is_open: starts_open !== flipped.includes(key), below: () => list(rows()), end })
  }
  const body = (t: NonNullable<RepoBlock['tree']>) =>
    h(
      'ul',
      { class: 'tree roots' },
      section('Tasks', true, '', () =>
        t.deliverables.map(d =>
          scope_row(d, {
            icon: mdiFormatListBulleted,
            is_open: d.tasks.length === 0 ? undefined : !flipped.includes(`${root} ${d.scope}`),
            below: () =>
              list(
                d.tasks.map(task =>
                  scope_row(task, { icon: task.session === undefined ? STATUS_ICON.open : STATUS_ICON.active, end: start_or_running(task.session, root, task.scope, 'Start', 'Open a new session that works on this task') }),
                ),
              ),
            end: start_or_running(d.session, root, d.scope, 'Plan', 'Open a new session that plans this deliverable'),
          }),
        ),
      ),
      section('Decisions', true, `${t.decisions.length} open`, () => t.decisions.map(d => repo_decision(d, repo)), t.decisions.length > 0 ? DECISIONS_FILE : undefined),
      section('Notes', false, String(t.notes.length), () => t.notes.map(file_row(mdiNoteTextOutline, 'note'))),
      section('Changelog', false, String(t.changelog.length), () => t.changelog.map(file_row(mdiCheckBold, 'closed')), t.changelog.length > 0 ? CHANGELOG_FILE : undefined),
      section('Ideas', false, String(t.ideas.length), () => t.ideas.map(file_row(mdiLightbulbOutline, 'note')), t.ideas.length > 0 ? IDEAS_FILE : undefined),
    )

  return h(
    'section',
    { class: 'card', 'data-card': `repository ${root}` },
    h(
      'header',
      {},
      h('button', { class: 'fold', type: 'button', 'data-key': fold, 'aria-expanded': String(is_open), title: is_open ? 'Hide its tree' : 'Show its tree', onclick: () => flip(fold) }, mdi(is_open ? mdiChevronDown : mdiChevronRight)),
      tree === undefined ? h('span', { class: 'muted repo-name' }, name) : link_button(name, open_file(PROJECT_FILE), `Open project/${PROJECT_FILE}`, 'ghost repo-name'),
      counts !== '' && h('span', { class: 'more' }, counts),
      start_or_running(session, root, '', 'Start project session', "Open a new session that manages the repository's tree"),
    ),
    is_open && h('div', { class: 'body' }, tree === undefined ? h('p', { class: 'muted' }, 'No project/ folder yet: a project session sets it up.') : body(tree)),
  )
}

// What of the repository's tree the shown session works on
function scope_line(pane: PaneState): HTMLElement[] {
  const { scope } = pane
  if (scope === undefined) return []
  return [h('div', { class: 'session-row' }, h('span', { class: 'label' }, 'This session'), h('span', {}, scope === '' ? 'project' : `${level_of(scope)}: ${scope}`))]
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
  const pick = h(
    'select',
    {
      'aria-label': 'Conversation',
      'data-key': 'conversation',
      onchange: (e: Event) => vscode.postMessage({ type: 'pick', session: (e.target as HTMLSelectElement).value }),
    },
    m.current === undefined && h('option', { value: '', selected: true, disabled: true }, 'Choose a conversation…'),
    m.sessions.map(s => h('option', { value: s.id, selected: s.id === m.current }, s.label)),
  )
  return h('div', { class: 'top' }, pick, m.via !== 'none' && h('span', { class: 'via' }, `Shown: ${VIA[m.via]}`))
}

function top_bar(pane: PaneState): HTMLElement {
  const buttons = h(
    'div',
    { class: 'bar-buttons' },
    button('Sync tasks', () => send({ type: 'bar', name: 'sync' }), 'secondary', `Ask ${agent(pane)} to bring the task tree up to date`),
    button('Summarize', () => send({ type: 'bar', name: 'summarize' }), 'secondary', 'What this session was about, what is done and open, and the next step'),
    button('Proceed', () => send({ type: 'bar', name: 'proceed' }), 'secondary', `Carry out the next step ${agent(pane)} recommended`),
    can(pane, 'siblingSessions') &&
      button('Hand off', () => send({ type: 'bar', name: 'handoff' }), 'secondary', `${agent(pane)} picks the open work that can go on apart and hands it to sibling sessions in new tabs`),
    button('Finalize', () => send({ type: 'bar', name: 'finalize' }), 'primary', 'Wrap up: land the work and close the tree'),
    can(pane, 'deleteConversation') &&
      button('Delete', () => {
        askingDelete = true
        draw()
      }),
  )
  const waiting = last?.queued ?? 0
  const queued =
    waiting > 0 &&
    h('p', { class: 'queued muted' }, mdi(mdiTimerSand), ` ${waiting === 1 ? 'A click waits' : `${waiting} clicks wait`} for ${agent(pane)} to finish its current step; it shows here already.`)
  // the bar stays; the question shows under it
  if (!askingDelete) return queued === false ? buttons : h('div', {}, buttons, queued)
  return h(
    'div',
    {},
    buttons,
    queued,
    h(
      'div',
      { class: 'bar-buttons confirm' },
      h('span', {}, pane.host?.id === 'antigravity' ? 'Delete this conversation? Antigravity deletes it and its pane.' : 'Delete this conversation? Its tab closes, its transcript goes to the trash and its scratchpad is removed.'),
      button('Delete', () => {
        askingDelete = false
        send({ type: 'bar', name: 'delete' })
        draw()
      }, 'primary'),
      button('Cancel', () => {
        askingDelete = false
        draw()
      }),
    ),
  )
}

// What the reader looks at: the first row (or card) whose top is in view, and where it sits. Rows
// added or removed above it (the agent working) would push it away; after a redraw it is put back.
type Anchor = { selector: string; top: number }
function view_anchor(): Anchor | undefined {
  const rows = document.querySelectorAll<HTMLElement>('section[data-card] [data-id], section[data-card]')
  // the first row in view; while reading inside a tall one (an open decision), the row above
  let inside: HTMLElement | undefined
  let el: HTMLElement | undefined
  for (const r of rows) {
    const top = r.getBoundingClientRect().top
    if (top < 0) {
      inside = r
      continue
    }
    el = top <= window.innerHeight ? r : inside
    break
  }
  el ??= inside
  if (el === undefined) return undefined
  const card = el.closest<HTMLElement>('section[data-card]')?.dataset.card
  if (card === undefined) return undefined
  const id = el.dataset.id
  const scope = `section[data-card="${CSS.escape(card)}"]`
  return { selector: id === undefined ? scope : `${scope} [data-id="${CSS.escape(id)}"]`, top: el.getBoundingClientRect().top }
}
function hold_anchor(anchor: Anchor | undefined): void {
  if (anchor === undefined) return
  const el = document.querySelector<HTMLElement>(anchor.selector)
  if (el === null) return
  const moved = el.getBoundingClientRect().top - anchor.top
  if (Math.abs(moved) >= 1) window.scrollBy(0, moved)
}

// What tells a control from the others across redraws: its key, else its line or card with what it says
function control_name(el: HTMLElement): string {
  const { key } = el.dataset
  if (key !== undefined) return key
  const holder = el.closest<HTMLElement>('[data-line]')?.dataset.line ?? el.closest<HTMLElement>('[data-card]')?.dataset.card ?? ''
  return `${holder} ${el.tagName} ${el.getAttribute('aria-label') ?? el.textContent}`
}

function line_title(line: Element | undefined): HTMLElement | undefined {
  return line?.querySelector<HTMLElement>('.title') ?? undefined
}

// Puts the focus back on the control that had it before a redraw. When that is gone it goes to its line's title (the
// option of an answered question), or to the line that came in its place (a removed note).
function focus_again(root: HTMLElement, name: string, line: string | undefined, place: number): HTMLElement | undefined {
  const lines = [...root.querySelectorAll<HTMLElement>('[data-line]')]
  const title = line === undefined ? undefined : line_title(lines.find(el => el.dataset.line === line) ?? lines[Math.min(place, lines.length - 1)])
  const same = [...root.querySelectorAll<HTMLElement>('button, input, select, summary, a[href]')].find(el => control_name(el) === name)
  // a row's buttons show only while the focus is in the row
  if (same?.classList.contains('act')) title?.focus({ preventScroll: true })
  const target = same ?? title
  // without scrolling to it: the reader stays where they are
  target?.focus({ preventScroll: true })
  return target
}

// The shown conversation: which one it is, and its pane
function session_part(m: ToView): HTMLElement[] {
  if (m.sessions.length === 0) {
    return [
      h('p', { class: 'muted' }, 'No Claude Code session is connected in this window.'),
      h('p', { class: 'muted' }, 'Sessions with the vscode-llm-manager plugin 0.37 or later connect on their own.'),
    ]
  }
  if (m.current === undefined || m.pane === undefined) {
    return [header(m), h('p', { class: 'muted' }, m.current === undefined ? 'Pick a conversation above.' : 'Waiting for its pane…')]
  }
  return [header(m), ...scope_line(m.pane), ...(m.mismatch !== undefined ? [h('p', { class: 'warn' }, m.mismatch)] : []), top_bar(m.pane), ...compact_banner(m.pane), ...waiting_on_you(m.pane), tasks_card(m.pane), ...mcp_card(m.pane), ...(can(m.pane, 'usageBars') ? [usage_card(m.pane, m.now), ...ids_card(m.pane)] : [session_card(m.pane, m.now)]), h('p', { class: 'hint' }, 'Click an id to reference it, a title for its details, ▾ to fold its children.')]
}

let drawn_session: string | undefined
function draw(): void {
  const root = document.getElementById('root')
  const m = last
  if (root === null || m === undefined) return

  // keep the focused control, and a box's caret, across the redraw
  const focused = document.activeElement as HTMLElement | null
  // another conversation's boxes are not the ones the person was in
  const is_same_conversation = drawn_session === m.current
  drawn_session = m.current
  const focus_name = focused === null || focused === document.body || !(is_same_conversation || focused.dataset.key === 'conversation') ? undefined : control_name(focused)
  const focus_line = focused?.closest<HTMLElement>('[data-line]') ?? undefined
  const focus_place = focus_line === undefined ? -1 : [...root.querySelectorAll('[data-line]')].indexOf(focus_line)
  const strip_scroll = root.querySelector('.waiting-on-you ul')?.scrollTop ?? 0
  const caret = focused instanceof HTMLInputElement ? ([focused.selectionStart, focused.selectionEnd] as const) : undefined
  const scroll = window.scrollY
  const anchor = view_anchor()

  root.replaceChildren(...m.repos.map(repo_card), ...session_part(m))

  if (focus_name !== undefined) {
    const again = focus_again(root, focus_name, focus_line?.dataset.line, focus_place)
    if (again instanceof HTMLInputElement && caret !== undefined && control_name(again) === focus_name) again.setSelectionRange(caret[0], caret[1])
  }
  if (is_same_conversation) root.querySelector('.waiting-on-you ul')?.scrollTo(0, strip_scroll)
  row_presses.drawn(new Set([...root.querySelectorAll<HTMLElement>('[data-row]')].map(el => el.dataset.row ?? '')), Date.now())
  window.scrollTo(0, scroll)
  // at the top of the page the reader stays there, so what comes above the cards is seen
  if (scroll > 0) hold_anchor(anchor)
  void draw_diagrams()
  if (m.pane !== undefined) keep_resume(m.pane)
}

// Links open through the extension: in the editor for a file, the browser for a web address.
document.addEventListener('click', e => {
  const a = (e.target as Element | null)?.closest?.('a[href]')
  if (a === null || a === undefined) return
  e.preventDefault()
  const target = link_target(a.getAttribute('href') ?? '')
  if (target !== undefined) vscode.postMessage({ type: 'open', target })
})

// The person's stylesheet, after the built-in one so its rules win.
function user_css(text: string): void {
  let el = document.getElementById('user-css')
  if (el === null) {
    el = document.createElement('style')
    el.id = 'user-css'
    document.head.append(el)
  }
  el.textContent = text
}

window.addEventListener('message', (e: MessageEvent<ToView | CssToView>) => {
  if (e.data?.type === 'css') {
    user_css(e.data.text)
    return
  }
  if (e.data?.type !== 'show') return
  if (e.data.current !== last?.current) {
    askingDelete = false
    laid = []
    const kept = vscode.getState?.()
    kindFilter = kept !== undefined && kept.session === e.data.current && is_kind_filter(kept.filter) ? kept.filter : 'everything'
  }
  last = e.data
  if ((e.data.holding ?? e.data.queued ?? 0) === 0) laid = []
  else if (e.data.pane !== undefined) for (const change of laid) change(e.data.pane)
  draw()
})

vscode.postMessage({ type: 'ready' })
