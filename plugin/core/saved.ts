// The tree as it is saved. In memory notes are items of the one tree; in the pane's file, and in what the plugin posts
// to the view, they are the list `notes` beside the items, which every version since notes exist can read and show.
// Each entry holds its real place, so to_tree(to_lists(tree)) is the same tree. A version that knows only the list keeps
// those fields, and a note it added or moved is filed again by the rules for notes from before the one tree.

import { NOTE_ID, PATH_ID, by_id_of, is_rooted, lineage, named_ids, normal_id, renumber } from './ids.ts'
import type { Item, Note, Tasks } from './types.ts'

// counters.layout in the saved form; the older versions keep counters whole
export const LAYOUT = 2

// ---------------------------------------------------------------- titles

// a note's title, or for a note from before titles the start of its text
export function note_title(n: Pick<Note, 'title' | 'text'>): string {
  if (n.title !== undefined && n.title.trim() !== '') return n.title
  const line = n.text.split('\n').find(l => l.trim() !== '')?.trim() ?? ''
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

export function item_title(i: Item): string {
  return i.kind === 'note' ? note_title({ title: i.title, text: i.description }) : i.title
}

// ---------------------------------------------------------------- items from notes

export type NewItem = Omit<Item, 'id' | 'uid'>

export function note_item(note: Pick<Note, 'title' | 'text'>, parent: string | null): NewItem {
  return { parent, kind: 'note', title: note.title ?? '', description: note.text, status: 'done', note: '', options: [] }
}

// A decision once made: the start of its text is the answer, and the description holds the text where that is more
export function decision_item(note: Pick<Note, 'title' | 'text'>, parent: string | null): NewItem {
  const title = note_title(note)
  const start = note_title({ text: note.text })
  return { parent, kind: 'decision', title, description: note.text.trim() === start ? '' : note.text, status: 'done', note: start === title ? '' : start, options: [] }
}

// The decision with a note as its answer: the note's words, without the id they start with, and its whole text in the description
function answered_with(decision: Item, note: Note): Item {
  const words = [note.title ?? '', note.text].filter(t => t.trim() !== '').join('\n\n')
  const start = note_title(note)
  const own = start.slice(0, start.search(/\s|$/)).replace(/[:,]$/, '')
  const said = normal_id(own) === normal_id(decision.id) ? start.slice(own.length).replace(/^\s*[:,–—-]?\s*/, '') : start
  const answer = said !== '' ? said : note_title({ text: note.text }) || start
  return {
    ...decision,
    status: decision.status === 'dropped' ? 'dropped' : 'done',
    note: answer,
    description: words.trim() === answer ? decision.description : [decision.description, words].filter(t => t.trim() !== '').join('\n\n'),
  }
}

// The one task a text names; undefined when it names none or several
export function named_task(items: readonly Item[], text: string): Item | undefined {
  const ids = named_ids(text)
  const hits = items.filter(i => i.kind === 'task' && ids.has(i.id))
  return hits.length === 1 ? hits[0] : undefined
}

// The task that what applies to the whole session lies under
export function top_task(items: readonly Item[]): Item | undefined {
  return items.find(i => i.kind === 'task' && i.parent === null)
}

// ---------------------------------------------------------------- the one tree, from what was saved

// a note that lies where this version put it
export function is_placed(n: Note): boolean {
  return n.uid !== undefined && n.under !== undefined && n.at === n.id
}

function is_tree(state: Tasks): boolean {
  return (
    state.notes === undefined &&
    state.noteCount === undefined &&
    state.counters.layout === undefined &&
    state.items.every(i => i.uid !== undefined && i.under === undefined && (i.kind === 'note' ? NOTE_ID : PATH_ID).test(i.id)) &&
    is_rooted(state.items)
  )
}

const text_of = (n: Note) => `${n.title ?? ''}\n${n.text}`
export const parent_path = (id: string) => normal_id(id).split('.').slice(0, -1).join('.')
export const by_place = (a: Note, b: Note) => normal_id(a.id).localeCompare(normal_id(b.id), 'en', { numeric: true })

// The items in their order: each placed note after the item it followed, then the rest
export function in_order(items: Item[], placed: { item: Item; after: number }[], rest: Item[]): Item[] {
  const followers = new Map<number, Item[]>()
  for (const { item, after } of placed) followers.set(after, [...(followers.get(after) ?? []), item])
  const out: Item[] = []
  const add = (first: Item[]) => {
    const todo = [...first].reverse()
    for (let item = todo.pop(); item !== undefined; item = todo.pop()) {
      out.push(item)
      const next = followers.get(item.uid!) ?? []
      followers.delete(item.uid!)
      todo.push(...next.reverse())
    }
  }

  const start = followers.get(0) ?? []
  followers.delete(0)
  add(start)
  for (const item of items) add([item])
  // the item one followed can be gone
  for (const [after, left] of [...followers]) {
    if (followers.delete(after)) add(left)
  }
  return [...out, ...rest]
}

// A field a saved pane lacks, with its default; a pane that has them all comes back as it is
function with_defaults(saved: Tasks): Tasks {
  const is_whole = (i: Item) =>
    i !== null && [i.id, i.kind, i.title, i.description, i.status, i.note].every(v => typeof v === 'string') && i.parent !== undefined && Array.isArray(i.options)
  const is_note = (n: Note) => n !== null && typeof n.id === 'string' && ['string', 'undefined'].includes(typeof n.title)
  const has_notes = saved.notes === undefined || (Array.isArray(saved.notes) && saved.notes.every(is_note))
  if (saved.counters && has_notes && saved.items.every(is_whole)) return saved

  const text = (value: unknown): string => (value === undefined || value === null ? '' : String(value))
  return {
    ...saved,
    counters: saved.counters ?? {},
    items: saved.items.flatMap((i: Partial<Item> | null, k) =>
      i === null
        ? []
        : [{ ...i, id: text(i.id) || `item:${k}`, parent: i.parent ?? null, kind: i.kind ?? 'task', title: text(i.title), description: text(i.description), status: i.status ?? 'open', note: text(i.note), options: i.options ?? [] }],
    ),
    ...(has_notes
      ? {}
      : { notes: (saved.notes ?? []).flatMap((n: Partial<Note> | null) => (n === null ? [] : [{ ...n, id: text(n.id), kind: n.kind ?? 'note', text: text(n.text), title: text(n.title) }])) }),
  }
}

// Every saved form as the one tree, with the ids that changed. No note is dropped, and a tree comes back as it is.
export function to_tree(given: Tasks): { state: Tasks; renames: Map<string, string> } {
  const saved = with_defaults(given)
  if (is_tree(saved)) return { state: saved, renames: new Map() }
  const { notes: raw = [], noteCount: _count, items: _items, counters: { layout: _layout, ...counters }, ...rest } = saved

  // ---- a uid for every item and note, none twice
  let last = counters.uid ?? 0
  for (const i of [...saved.items, ...raw]) last = Math.max(last, i.uid ?? 0)
  const taken = new Set<number>()
  const uid_for = (wanted: number | undefined): number => {
    const uid = wanted === undefined || taken.has(wanted) ? ++last : wanted
    taken.add(uid)
    return uid
  }
  let items = saved.items.map((i): Item => {
    const { under: _under, ...item } = i
    // up to 0.61 a task could be saved with kind note
    return { ...item, ...(i.kind === 'note' && !NOTE_ID.test(i.id) ? { kind: 'task' as const } : {}), uid: uid_for(i.uid) }
  })
  const notes = raw.map(n => {
    const note = { ...n, text: String(n.text ?? '') }
    const placed = is_placed(n) && !taken.has(n.uid!)
    const uid = uid_for(placed ? n.uid : undefined)
    return { note, placed, uid, key: `note:${uid}` }
  })

  // ---- what each note names, and where it goes
  const by_uid = new Map([...items.map(i => [i.uid!, i.id] as const), ...notes.map(n => [n.uid, n.key] as const)])
  // the first of two notes with one id has the notes under it
  const by_id = new Map([...notes].reverse().map(n => [normal_id(n.note.id), n] as const))
  const named = new Map(
    notes.map(n => {
      const ids = named_ids(text_of(n.note))
      return [n, items.filter(i => ids.has(i.id))] as const
    }),
  )
  const times = new Map<Item, number>()
  for (const list of named.values()) for (const i of list) times.set(i, (times.get(i) ?? 0) + 1)
  const first_task = top_task(items)
  const home_of = (list: Item[]): string | null => {
    const tasks = list.filter(i => i.kind === 'task')
    return (tasks.length === 1 ? tasks[0] : first_task)?.id ?? null
  }

  const became = new Map<string, string>()
  const placed: { item: Item; after: number }[] = []
  const filed: Item[] = []
  const answers = new Map<Item, Note>()
  const parent_of = (n: (typeof notes)[number]): string | null => {
    const list = named.get(n)!
    if (n.placed) return n.note.under === 0 ? null : (by_uid.get(n.note.under!) ?? home_of(list))
    const above = by_id.get(parent_path(n.note.id))
    if (above !== undefined && above !== n) return above.key
    return n.note.kind === 'decision' && list.length === 1 ? list[0]!.id : home_of(list)
  }

  for (const n of [...notes].sort((a, b) => by_place(a.note, b.note))) {
    const { note, uid, key } = n
    const [target, ...others] = named.get(n)!
    // an answer would go with a decision that a request to delete, made before it was there, names
    const is_staged = target !== undefined && (saved.pendingDelete ?? []).includes(target.id)
    const is_answer = !is_staged && note.kind === 'decision' && target?.kind === 'decision' && others.length === 0 && target.note.trim() === '' && times.get(target) === 1
    became.set(note.id, is_answer ? target.id : key)
    if (is_answer) {
      answers.set(target, note)
      became.set(key, target.id)
      continue
    }
    const { id: _id, kind: _kind, text: _text, title: _title, uid: _uid, under: _under, after: _after, at: _at, ...more } = note
    const made = note.kind === 'decision' ? decision_item(note, parent_of(n)) : note_item(note, parent_of(n))
    const item: Item = { id: key, ...made, ...more, uid }
    if (n.placed) placed.push({ item, after: note.after ?? 0 })
    else filed.push(item)
  }
  // an item under a note that became an answer lies under the decision
  const settled = (i: Item): Item => (i.parent !== null && i.parent.startsWith('note:') && became.has(i.parent) ? { ...i, parent: became.get(i.parent)! } : i)

  // ---- items that lie under a note, where that is still so
  const all = by_id_of([...items, ...placed.map(p => p.item), ...filed])
  const above_notes = (id: string) => lineage(all, id).find(i => i.kind !== 'note')?.id ?? null
  items = items.map((i, k) => {
    const answer = answers.get(i)
    const under = saved.items[k]!.under
    const key = under === undefined ? undefined : by_uid.get(under)
    const is_there = key !== undefined && all.get(key)?.kind === 'note' && above_notes(key) === i.parent
    return { ...(answer === undefined ? i : answered_with(i, answer)), ...(is_there ? { parent: key } : {}) }
  })

  // texts still name a note that an older version moved by the id it had before
  for (const { note, key } of notes) if (note.at !== undefined && !became.has(note.at)) became.set(note.at, key)
  const aliases = new Map([...became].filter(([from]) => !from.startsWith('note:')))
  // A request to delete follows its items: 0.61.2 leaves the id of a staged note as it was when it removes or moves the
  // note, so only the note that this version wrote under that id is meant
  const staged = (saved.pendingDelete ?? []).flatMap(id => {
    if (!NOTE_ID.test(id)) return saved.items.some(i => i.id === id) ? [id] : []
    const key = notes.find(n => n.note.uid !== undefined && n.note.at === id)?.key
    return key === undefined ? [] : [became.get(key) ?? key]
  })
  const { pendingDelete: _staged, ...kept } = rest
  const done = renumber({ ...kept, ...(staged.length === 0 ? {} : { pendingDelete: staged }), items: in_order(items, placed, filed).map(settled), counters }, aliases)
  return { state: done.state, renames: new Map([...done.renames].filter(([from]) => !from.startsWith('note:'))) }
}

// ---------------------------------------------------------------- the saved form

// The tree with the notes as the list beside the items; a saved form comes back as it is.
export function to_lists(state: Tasks): Tasks {
  if (state.counters.layout === LAYOUT) return state
  const tree = to_tree(state).state
  const by_id = by_id_of(tree.items)
  const uid_of = (id: string | null) => (id === null ? 0 : (by_id.get(id)?.uid ?? 0))
  // the nearest item above that is no note
  const above = (id: string | null) => lineage(by_id, id).find(i => i.kind !== 'note')?.id ?? null

  const items: Item[] = []
  const notes: Note[] = []
  let after = 0
  let noteCount = 0
  for (const item of tree.items) {
    if (item.kind === 'note') {
      const { id, parent, kind: _kind, title, description, status: _status, note: _note, options: _options, uid, ...more } = item
      notes.push({ ...more, id, kind: 'note', text: description, ...(title === '' ? {} : { title }), uid: uid!, under: uid_of(parent), after, at: id })
      // an older version numbers its next note after this one, so it never takes the place above a saved note
      noteCount = Math.max(noteCount, Number(id.split('.')[1]))
    } else {
      const parent = above(item.parent)
      items.push(parent === item.parent ? item : { ...item, parent, under: uid_of(item.parent) })
    }
    after = item.uid!
  }
  // the order of the fields is fixed, so that one tree has one text
  const { items: _items, roots: _roots, counters, maxDepth, pendingDelete, pendingIssues, ...rest } = tree
  return {
    items,
    roots: items.filter(i => i.parent === null).length,
    counters: { ...counters, layout: LAYOUT },
    notes,
    noteCount,
    ...(maxDepth === undefined ? {} : { maxDepth }),
    ...(pendingDelete === undefined ? {} : { pendingDelete }),
    ...(pendingIssues === undefined ? {} : { pendingIssues }),
    ...rest,
  }
}

// ---------------------------------------------------------------- the notes as the views draw them

export type NoteNode = { note: Note; children: NoteNode[] }

// The saved notes as their tree, in the order of their places; a note whose parent is no note is a root
export function note_tree(notes: Note[]): NoteNode[] {
  const nodes = new Map(notes.map(n => [n.id, { note: n, children: [] as NoteNode[] }]))
  const roots: NoteNode[] = []
  for (const node of nodes.values()) (nodes.get(parent_path(node.note.id))?.children ?? roots).push(node)
  const order = (list: NoteNode[]): NoteNode[] => list.sort((a, b) => by_place(a.note, b.note)).map(n => ({ ...n, children: order(n.children) }))
  return order(roots)
}
