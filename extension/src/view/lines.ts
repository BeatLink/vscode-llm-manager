// The one tree the view draws, and what its two filters leave of it. No page here, so the tests run it under plain Node.

import { NOTE_ID, by_id_of, lineage, normal_id } from '../../../plugin/core/ids.ts'
import { by_place, in_order, is_placed, named_task, note_item, parent_path, top_task } from '../../../plugin/core/saved.ts'
import { is_closed, rolled } from '../../../plugin/core/tree.ts'
import type { Item, ItemStatus, Node, Note, Tasks } from '../../../plugin/core/types.ts'

// is_record: a decision once made that a plugin from before 0.62 keeps as a note
export type Line = Item & { is_record?: true }

// ---------------------------------------------------------------- the lines, from what the plugin posts

// The posted items and notes as one list of lines, each under the item it belongs to and with the id the plugin knows
// it by, since a click names it by that. A note from a plugin before 0.62 holds no place: it goes where 0.62 files it.
export function line_items(tasks: Tasks): Line[] {
  // up to 0.61 a task could be saved with kind note
  const work = tasks.items.map((item): Item => (item.kind === 'note' && !NOTE_ID.test(item.id) ? { ...item, kind: 'task' } : item))
  const notes = tasks.notes ?? []
  if (notes.length === 0) return rooted(work)

  const id_of_uid = new Map([...work, ...notes.filter(is_placed)].flatMap(line => (line.uid === undefined ? [] : [[line.uid, line.id] as const])))
  const note_ids = new Map([...notes].reverse().map(note => [normal_id(note.id), note.id]))
  const parent_of = (note: Note): string | null => {
    if (is_placed(note) && note.under === 0) return null
    const holder = is_placed(note) ? id_of_uid.get(note.under!) : note_ids.get(parent_path(note.id))
    return holder ?? (named_task(work, `${note.title ?? ''}\n${note.text}`) ?? top_task(work))?.id ?? null
  }
  const line_of = (note: Note): Line => {
    const { kind, text: _text, title: _title, under: _under, after: _after, at: _at, ...more } = note
    return { ...note_item(note, parent_of(note)), ...more, ...(kind === 'decision' ? { is_record: true as const } : {}) }
  }

  const placed = notes.filter(is_placed).map(note => ({ item: line_of(note), after: note.after ?? 0 }))
  const rest = notes.filter(note => !is_placed(note)).sort(by_place).map(line_of)

  // an item under a note is posted under the nearest item above that is no note
  const all = by_id_of([...work, ...placed.map(line => line.item), ...rest])
  const above_notes = (id: string) => lineage(all, id).find(line => line.kind !== 'note')?.id ?? null
  const items = work.map(item => {
    const holder = item.under === undefined ? undefined : id_of_uid.get(item.under)
    return holder !== undefined && all.get(holder)?.kind === 'note' && above_notes(holder) === item.parent ? { ...item, parent: holder } : item
  })
  return rooted(in_order(items, placed, rest))
}

// A line whose parent is missing, or whose parents form a circle, stands at the top, so none is left out
function rooted(lines: Line[]): Line[] {
  const by_id = by_id_of(lines)
  const is_lost = (line: Line) => line.parent !== null && lineage(by_id, line.id).at(-1)!.parent !== null
  const lost = lines.find(is_lost)
  if (lost === undefined) return lines
  const top = lineage(by_id, lost.id).at(-1)!
  return rooted(lines.map(line => (line === top ? { ...line, parent: null } : line)))
}

// The notes that go with a note when it is removed: those under it, down to the first item that is none
export function notes_under(node: Node): number {
  return node.children.reduce((sum, child) => (child.kind === 'note' ? sum + 1 + notes_under(child) : sum), 0)
}

// ---------------------------------------------------------------- the status filter

export type StatusRows = { rows: Node[]; hidden: { status: ItemStatus; count: number }[] }

const STATUS_ORDER: readonly ItemStatus[] = ['active', 'open', 'waiting', 'done', 'dropped']

export function is_open_decision(item: Item): boolean {
  return item.kind === 'decision' && !is_closed(item.status)
}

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
