// The one tree the view draws. No page here, so the tests run it under plain Node.

import { NOTE_ID, by_id_of, lineage, normal_id } from '../../../plugin/core/ids.ts'
import { by_place, in_order, is_placed, named_task, note_item, parent_path, top_task } from '../../../plugin/core/saved.ts'
import type { Line } from '../../../plugin/core/filters.ts'
import type { Item, Note, Tasks } from '../../../plugin/core/types.ts'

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
