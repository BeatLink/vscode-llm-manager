// What a pane shows of the tree: the status filter, the kind filter, and what a row says beside its title.

import { is_closed, rolled } from './tree.ts'
import type { Item, ItemStatus, Node } from './types.ts'

// is_record: a decision once made that a plugin from before 0.62 keeps as a note
export type Line = Item & { is_record?: true }

export function is_open_decision(item: Item): boolean {
  return item.kind === 'decision' && !is_closed(item.status)
}

// What a decision's row says beside its title: the answer, or what there is to choose from
export function answer_words(item: Item): string {
  if (item.kind !== 'decision') return ''
  if (is_open_decision(item)) return item.options.join(' / ')
  const answer = item.note.trim()
  return answer === '' ? '' : `→ ${answer}`
}

// The notes that go with a note when it is removed: those under it, down to the first item that is none
export function notes_under(node: Node): number {
  return node.children.reduce((sum, child) => (child.kind === 'note' ? sum + 1 + notes_under(child) : sum), 0)
}

// ---------------------------------------------------------------- the status filter

export type StatusRows = { rows: Node[]; hidden: { status: ItemStatus; count: number }[] }

const STATUS_ORDER: readonly ItemStatus[] = ['active', 'open', 'waiting', 'done', 'dropped']

// Whether a status filter leaves work here: an item of a status it shows, or a decision the person still has to answer
function holds_shown_work(node: Node, hidden: ReadonlySet<string>): boolean {
  if (node.children.some(child => holds_shown_work(child, hidden))) return true
  if (node.kind === 'note') return false
  const status = rolled(node)
  return is_open_decision(node) || !hidden.has(status === 'decision' ? 'waiting' : status)
}

// One level of the tree with some statuses left out, and how many of each are. A note has no status: it shows wherever
// the item it lies under does.
export function status_rows(nodes: Node[], hidden: ReadonlySet<string>): StatusRows {
  if (hidden.size === 0) return { rows: nodes, hidden: [] }
  const is_shown = (node: Node) => node.kind === 'note' || holds_shown_work(node, hidden)
  const gone = nodes.filter(node => !is_shown(node))
  return {
    rows: nodes.filter(is_shown),
    hidden: STATUS_ORDER.map(status => ({ status, count: gone.filter(node => node.status === status).length })).filter(entry => entry.count > 0),
  }
}

// ---------------------------------------------------------------- the kind filter

export const KIND_FILTERS = ['everything', 'notes', 'open_decisions', 'decisions'] as const
export type KindFilter = (typeof KIND_FILTERS)[number]

export function is_kind_filter(value: unknown): value is KindFilter {
  return KIND_FILTERS.some(filter => filter === value)
}

export function matches(line: Line, filter: KindFilter): boolean {
  switch (filter) {
    case 'everything':
      return true
    case 'notes':
      return line.kind === 'note'
    case 'open_decisions':
      return is_open_decision(line)
    case 'decisions':
      return line.kind === 'decision' || line.is_record === true
  }
}

// is_match: false for an item that shows only because of what lies under it
export type FilteredRow = { node: Node; is_match: boolean; children: FilteredRow[] }

// What a kind filter leaves: each match, and the items above it, which say where it belongs
export function filtered_rows(nodes: Node[], filter: KindFilter): FilteredRow[] {
  return nodes.flatMap(node => {
    const children = filtered_rows(node.children, filter)
    const is_match = matches(node, filter)
    return is_match || children.length > 0 ? [{ node, is_match, children }] : []
  })
}

export const NOTHING_FOUND: Record<Exclude<KindFilter, 'everything'>, string> = {
  notes: 'No notes yet.',
  open_decisions: 'No decision waits on you.',
  decisions: 'No decisions yet.',
}

export const FILTER_HINT = 'A filter is on. Greyed items only show where the others belong.'

// The filter's choices, each with how many items it finds
export function filter_options(lines: readonly Line[]): { value: KindFilter; label: string }[] {
  const label = (value: KindFilter, words: string) => ({ value, label: `${words} (${lines.filter(line => matches(line, value)).length})` })
  return [{ value: 'everything', label: 'Everything' }, label('notes', 'Only notes'), label('open_decisions', 'Only open decisions'), label('decisions', 'Only decisions')]
}
