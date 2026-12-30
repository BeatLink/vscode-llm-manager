import { by_id_of, lineage, normal_id, rename_line, renumber } from './ids.ts'
import { decision_item, item_title, named_task, note_item, note_title, to_tree, top_task } from './saved.ts'
import type { AddOp, CommentAuthor, Item, ItemStatus, Node, NoteOp, Op, Tasks, UpdateOp } from './types.ts'
import { MAX_DEPTH } from './types.ts'
import { parse_watch } from './watch.ts'

export const ICON: Record<ItemStatus, string> = {
  active: '●',
  open: '○',
  waiting: '◐',
  done: '✓',
  dropped: '✕',
}

export const DECISION_ICON = '?'

export const TITLE_MAX = 64

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function short(title: string, max = TITLE_MAX): string {
  const parts = Array.from(GRAPHEMES.segment(title), s => s.segment)
  if (parts.length <= max) return title
  return `${parts.slice(0, Math.max(0, max - 1)).join('').trimEnd()}…`
}

// Moves an item to its place among its new siblings: position 1 is first; absent or past the end, last
function place(items: Item[], item: Item, position?: number): Item[] {
  const rest = items.filter(i => i !== item && i.uid !== item.uid)
  const siblings = rest.filter(i => i.parent === item.parent)
  const before = position === undefined || position < 1 ? undefined : siblings[Math.floor(position) - 1]
  if (before === undefined) return [...rest, item]
  const at = rest.indexOf(before)
  return [...rest.slice(0, at), item, ...rest.slice(at)]
}

function is_under(items: Item[], id: string, ancestor: string): boolean {
  return id === ancestor || lineage(by_id_of(items), id).some(i => i.id === ancestor)
}

// The item a click names: the one that was drawn, wherever it is by now, and none once it is gone. Without a uid, the
// one at that id.
export function drawn_item<T extends { id: string; uid?: number }>(items: readonly T[], drawn: { id: string; uid?: number }): T | undefined {
  return items.find(i => (drawn.uid === undefined ? i.id === drawn.id : i.uid === drawn.uid))
}

export function is_closed(status: ItemStatus): boolean {
  return status === 'done' || status === 'dropped'
}

// ---------------------------------------------------------------- the rules that keep the tree ordered and shallow

// The items without the notes; what lies under a note counts for the item above it
export function without_notes(items: Item[]): Item[] {
  if (!items.some(i => i.kind === 'note')) return items
  const by_id = by_id_of(items)
  const above = (id: string | null) => lineage(by_id, id).find(i => i.kind !== 'note')?.id ?? null
  return items.filter(i => i.kind !== 'note').map(i => (above(i.parent) === i.parent ? i : { ...i, parent: above(i.parent) }))
}

// A row the plugin keeps itself, such as a pull request's or a background command's; an imported issue is work
function is_kept_by_plugin(i: Item): boolean {
  return i.ref !== undefined && !i.ref.startsWith('issue:')
}

// The active task that keeps this one from becoming active: one task is active at a time, its parents aside
export function other_active(items: Item[], item: Item): Item | undefined {
  if (item.kind !== 'task' || is_kept_by_plugin(item)) return undefined
  return items.find(
    i => i.kind === 'task' && i.status === 'active' && i.id !== item.id && !is_kept_by_plugin(i) && !is_under(items, i.id, item.id) && !is_under(items, item.id, i.id),
  )
}

function active_line(id: string, other: Item): string {
  return `${id} not set active: ${other.id} (${short(other.title)}) is active, and one task is active at a time; set that one done, waiting or open first`
}

const named = (i: Item) => `${i.id} (${short(item_title(i))})`

// Why a branch of so many levels lies too deep under a parent, and where it fits
function too_deep(items: Item[], parent: string | null, levels: number, maxDepth: number): string | undefined {
  const path = lineage(by_id_of(items), parent).reverse()
  const most = maxDepth + 1
  if (path.length + levels <= most) return undefined
  const fit = path[most - levels - 1]
  return `items nest at most ${maxDepth} levels below a top task; it fits ${fit === undefined ? 'at the top level' : `under ${named(fit)}`}`
}

// How many levels a branch has, its notes left out; what was passed is left out below, so a circle ends
function levels_of(items: Item[], id: string): number {
  const rest = items.filter(i => i.id !== id)
  return 1 + Math.max(0, ...rest.filter(i => i.parent === id && i.kind !== 'note').map(i => levels_of(rest, i.id)))
}

// An agent started: from here on a new task names its section
export function agent_started(state: Tasks): Tasks {
  return state.counters.agents === undefined && state.items.length > 0 ? { ...state, counters: { ...state.counters, agents: 1 } } : state
}

// ---------------------------------------------------------------- applying ops

export type Applied = {
  state: Tasks
  lines: string[]
  // the notes written and the decisions recorded, whose text the answer shows
  written: string[]
  // an id from before the call, as it is after it
  now: (id: string) => string
}

// Why an op may not change the words of a note, or remove it. Ids follow place, so an id read before a renumbering can be
// another note's by now; the uid says which note is meant.
function wrong_note(items: Item[], id: string, target: Item | undefined, uid: unknown, is_rewrite: boolean): string | undefined {
  const quoted = (i: Item) => `"${short(item_title(i))}"`
  if (uid === undefined || uid === null) {
    if (!is_rewrite || target === undefined) return undefined
    return `skipped: ${id} is unchanged. Ids move, so rewriting or removing a note takes its uid too: ${id} is now ${quoted(target)}; give uid ${target.uid} if that is the one you mean`
  }
  if (target?.uid === Number(uid)) return undefined
  const meant = items.find(i => i.uid === Number(uid))
  const where = meant === undefined ? `no item has uid ${uid} any more` : `uid ${uid} is ${meant.id} ${quoted(meant)}`
  if (target === undefined) return `skipped: no item ${id}; ${where}`
  return `skipped: ${id} is unchanged. It is now ${quoted(target)} (uid ${target.uid}), and ${where}`
}

// Applies ops in order; answers the new state and a line per op
export function apply(state: Tasks, ops: Op[], defaultAuthor: CommentAuthor = 'claude'): Applied {
  const saved = to_tree(state)
  const first = renumber(saved.state)
  let { items, roots, counters } = first.state
  let staged = first.state.pendingDelete ?? []
  const maxDepth = state.maxDepth ?? MAX_DEPTH
  const lines: string[] = []
  const migrated = rename_line(new Map([...saved.renames, ...first.renames]))
  if (migrated !== undefined) lines.push(migrated)
  const written = new Set<number>()
  // the tasks another active one kept from becoming active, each with where its line is
  let held: { uid: number; at: number }[] = []

  // after an op that may have moved items, gives every item the id of its place
  const settle = (skip: ReadonlySet<string> = new Set()): Map<string, string> => {
    const done = renumber({ items, roots, counters, ...(staged.length > 0 ? { pendingDelete: staged } : {}) })
    ;({ items, roots, counters } = done.state)
    staged = done.state.pendingDelete ?? []
    const line = rename_line(done.renames, skip)
    if (line !== undefined) lines.push(line)
    return done.renames
  }

  // each id that an op of this call answered for the item it added or moved, with the item's uid; one given out twice
  // stands for the last
  const given_out = new Map<string, number>()
  const give_out = (id: string, uid: number): void => {
    // the last is also the one found by its place
    given_out.delete(id)
    given_out.set(id, uid)
  }

  // puts a new item in its place and answers the id it got
  const put = (made: Omit<Item, 'id' | 'uid'>, position: number | undefined): string => {
    const uid = (counters.uid ?? 0) + 1
    counters = { ...counters, uid }
    const temp = `new:${uid}`
    const item: Item = { id: temp, ...made, uid }
    items = place([...items, item], item, position)
    const id = settle(new Set([temp])).get(temp) ?? temp
    give_out(id, uid)
    return id
  }

  // a note, or a decision once made, under the item it belongs to
  const add_note = (op: Omit<NoteOp, 'op'>): void => {
    const text = String(op.text ?? '')
    const title = op.title?.trim()
    const note = { text, ...(title === undefined || title === '' ? {} : { title }) }
    const label = short(title === undefined || title === '' ? text.trim() : title)
    if (title === undefined && text.trim() === '') {
      lines.push('skipped: a note needs text')
      return
    }

    let parent: string | null
    if (op.parent === undefined) {
      // filed by the plugin, so it can lie one level under the deepest task
      parent = (named_task(items, `${title ?? ''}\n${text}`) ?? working_item(items) ?? top_task(items))?.id ?? null
    } else if (op.parent === '') {
      parent = top_task(items)?.id ?? null
    } else if (items.some(i => i.id === op.parent)) {
      parent = op.parent
      const deep = too_deep(items, parent, 1, maxDepth)
      if (deep !== undefined) {
        lines.push(`skipped note "${label}": ${deep}`)
        return
      }
    } else {
      lines.push(`skipped note "${label}": no item ${op.parent} to file it under`)
      return
    }

    const at = lines.length
    const id = put(op.kind === 'decision' ? decision_item(note, parent) : note_item(note, parent), op.position)
    const made = items.find(n => n.id === id)!
    written.add(made.uid!)
    const above = items.find(i => i.id === made.parent)
    lines.splice(at, 0, `added ${id}${made.kind === 'note' ? ` [note ${made.uid}]` : ''}${above === undefined ? '' : ` under ${named(above)}`}`)
  }

  const change_note = (target: Item, op: UpdateOp): void => {
    const parent = op.parent === undefined ? target.parent : op.parent === '' ? (top_task(items)?.id ?? null) : op.parent
    const refusal =
      parent !== null && !items.some(i => i.id === parent)
        ? `no item ${parent} to file it under`
        : parent !== null && is_under(items, parent, target.id)
          ? 'it cannot lie under itself'
          : parent !== target.parent
            ? too_deep(items, parent, 1, maxDepth)
            : undefined
    written.add(target.uid!)
    const changed: Item = { ...target, title: op.title ?? target.title, description: op.note ?? op.description ?? target.description, ...(refusal === undefined ? { parent } : {}) }
    const moves = changed.parent !== target.parent || op.position !== undefined
    items = moves ? place(items, changed, op.position) : items.map(i => (i === target ? changed : i))
    const at = lines.length
    const now = moves ? (settle(new Set([target.id])).get(target.id) ?? target.id) : target.id
    if (now !== target.id) give_out(now, target.uid!)
    lines.splice(at, 0, `updated ${target.id}${now === target.id ? '' : `; moved: it is now ${now}`}${refusal === undefined ? '' : `; not moved: ${refusal}`}`)
    if (op.status !== undefined) lines.push(`${now} is a note, which has no status`)
    if (op.comment !== undefined) lines.push(`${now} is a note, which takes no comments: rewrite it, or comment on the item above it`)
  }

  // ids written the earlier way (t2.1, n3) still find their items
  const given = ops.map(op => {
    const o = { ...op } as Op & { id?: string; parent?: string; ids?: string[] }
    if (typeof o.id === 'string') o.id = normal_id(o.id)
    if (typeof o.parent === 'string' && o.parent !== '') o.parent = normal_id(o.parent)
    if (Array.isArray(o.ids)) o.ids = o.ids.map(normal_id)
    return o as Op
  })

  // The ops of one call name items by the ids from before it, whatever the ones above them moved or removed. An id that
  // was free then is the item an op of this call gave it to, wherever that is by now
  const before = new Map(items.map(i => [i.id, i.uid!]))
  // T.2.2 written for the decision D.2.2 (or the other way round) finds it by its place
  const place_of = (id: string): string | undefined => /^[TD]\.(\d+(?:\.\d+)*)$/.exec(id)?.[1]
  const place_before = new Map(items.flatMap(i => (place_of(i.id) === undefined ? [] : [[place_of(i.id)!, i.uid!] as const])))
  const found = (id: string): string => {
    const at = place_of(id)
    const at_place = () => (at === undefined ? undefined : (place_before.get(at) ?? [...given_out].reverse().find(([given]) => place_of(given) === at)?.[1]))
    const uid = before.get(id) ?? given_out.get(id) ?? at_place()
    if (uid !== undefined) return items.find(i => i.uid === uid)?.id ?? `${id} (removed above)`
    if (items.some(i => i.id === id)) return id
    return (at === undefined ? undefined : items.find(i => place_of(i.id) === at)?.id) ?? id
  }

  const hold = (id: string, other: Item): void => {
    held.push({ uid: items.find(i => i.id === id)!.uid!, at: lines.length })
    lines.push(active_line(id, items.find(i => i.uid === other.uid) ?? other))
  }

  for (const raw of given) {
    const r = raw as Op & { id?: string; parent?: string; ids?: string[] }
    const op = {
      ...r,
      ...(typeof r.id === 'string' ? { id: found(r.id) } : {}),
      ...(typeof r.parent === 'string' && r.parent !== '' ? { parent: found(r.parent) } : {}),
      ...(Array.isArray(r.ids) ? { ids: r.ids.map(found) } : {}),
    } as Op
    if (op.op === 'handoff') {
      // the host opens the session (register.tsx); a host that cannot leaves it here
      lines.push('skipped: handoff opens a sibling session, which this host cannot')
      continue
    }
    if (op.op === 'file' || op.op === 'import') {
      // these ask GitHub, which a pure apply cannot: the host runs them (issues.ts)
      lines.push(`skipped: ${op.op} runs in the host`)
      continue
    }
    if (op.op === 'delete') {
      const asked = [...(op.ids ?? []), ...(op.id === undefined ? [] : [op.id])]
      if (asked.length === 0) {
        lines.push('skipped: delete needs ids')
        continue
      }
      const missing = asked.filter(id => !items.some(i => i.id === id))
      const found = asked.filter(id => items.some(i => i.id === id))
      const fresh = with_subtrees(items, found).filter(id => !staged.includes(id))

      if (missing.length > 0) lines.push(`skipped: no item ${missing.join(', ')}`)
      if (fresh.length === 0) {
        if (found.length > 0) lines.push(`already awaiting deletion: ${found.join(', ')}`)
        continue
      }

      staged = [...staged, ...fresh]
      lines.push(
        `asked the person to confirm deleting ${fresh.join(', ')}; nothing is removed until they press Delete in the pane, and their answer arrives as a message`,
      )
    } else if (op.op === 'note' || (op.op === 'add' && op.kind === 'note')) {
      add_note(op.op === 'note' ? op : note_of(op))
    } else if (op.op === 'remove') {
      const target = items.find(i => i.id === op.id)
      const wrong = wrong_note(items, op.id, target, op.uid, target?.kind === 'note')
      if (wrong !== undefined) {
        lines.push(wrong)
        continue
      }
      if (target?.kind !== 'note') {
        lines.push(`skipped: no note ${op.id}; op delete removes tasks and decisions, once the person confirms`)
        continue
      }

      // a note goes with the notes filed under it; a decision there moves up to the item above the note
      const gone = new Set([target.id])
      for (let size = 0; size !== gone.size; ) {
        size = gone.size
        for (const i of items) if (i.kind === 'note' && i.parent !== null && gone.has(i.parent)) gone.add(i.id)
      }
      const at = lines.length
      items = items.filter(i => !gone.has(i.id)).map(i => (i.parent !== null && gone.has(i.parent) ? { ...i, parent: target.parent } : i))
      staged = staged.filter(id => !gone.has(id))
      settle()
      lines.splice(at, 0, `removed ${op.id}`)
    } else if (op.op === 'add') {
      if (typeof op.title !== 'string' || op.title.trim() === '') {
        lines.push(`skipped: an add needs a title${op.parent === undefined ? '' : ` (under ${op.parent})`}`)
        continue
      }

      const above = op.parent === undefined || op.parent === '' ? undefined : items.find(i => i.id === op.parent)
      const kind = op.kind ?? (op.options !== undefined ? 'decision' : 'task')
      // rows the plugin adds for a command carry a ref
      const is_late = kind === 'task' && op.ref === undefined && counters.agents !== undefined && items.some(i => i.kind === 'task' && i.parent === null)
      const refusal =
        op.parent !== undefined && op.parent !== '' && above === undefined
          ? `no item ${op.parent}`
          : above?.kind === 'note' && kind === 'task'
            ? `${above.id} is a note, which holds no tasks`
            : is_late && op.parent === undefined
              ? "an agent has started, so a new task names its section: give parent, the item it goes under, or '' for a section of its own"
              : above !== undefined && op.ref === undefined
                ? too_deep(items, above.id, 1, maxDepth)
                : undefined
      if (refusal !== undefined) {
        lines.push(`skipped "${op.title}": ${refusal}`)
        continue
      }

      const watched = op.watch === undefined ? undefined : parse_watch(op.watch)
      if (op.watch !== undefined && watched === undefined) lines.push(`not watched: ${op.watch} (give pr:owner/repo#12, run:owner/repo/<id>, ci:owner/repo@<sha or tag>, issue:owner/repo#12, or a pull request, run or issue URL)`)
      // an issue is work to do, not something to wait on
      const waits = watched !== undefined && !watched.startsWith('issue:')
      const made: Omit<Item, 'id' | 'uid'> = {
        parent: above?.id ?? null,
        kind,
        title: op.title,
        description: op.description ?? '',
        status: op.status ?? (kind === 'decision' || waits ? 'waiting' : 'open'),
        note: op.note ?? (waits ? 'watching' : ''),
        options: op.options ?? [],
        ...(op.explanation === undefined || op.explanation === '' ? {} : { explanation: op.explanation }),
        ...(watched !== undefined ? { ref: watched } : op.ref === undefined ? {} : { ref: op.ref }),
        ...(op.repository === undefined || op.repository.trim() === '' ? {} : { repository: op.repository.trim() }),
        ...(op.issue === undefined || op.issue.trim() === '' ? {} : { issue: op.issue.trim() }),
        ...(op.ruleSections === undefined || op.ruleSections.length === 0
          ? {}
          : { ruleSections: op.ruleSections.map(s => s.trim()).filter(Boolean) }),
        ...(is_late ? { late: true as const } : {}),
      }
      const other = made.status === 'active' ? other_active([...items, { ...made, id: 'new' }], { ...made, id: 'new' }) : undefined
      const at = lines.length
      const id = put(other === undefined ? made : { ...made, status: 'open' }, op.position)
      const parent = items.find(i => i.id === id)?.parent
      const under = items.find(i => i.id === parent)
      lines.splice(at, 0, `added ${id}${under === undefined ? '' : ` under ${named(under)}`}`)
      if (other !== undefined) hold(id, other)
    } else {
      const target = items.find(i => i.id === op.id)
      const body = op.note ?? op.description
      const is_rewrite = target?.kind === 'note' && ((op.title !== undefined && op.title !== target.title) || (body !== undefined && body !== target.description))
      const wrong = wrong_note(items, op.id, target, op.uid, is_rewrite)
      if (wrong !== undefined) {
        lines.push(wrong)
        continue
      }
      if (target === undefined) {
        lines.push(`skipped: no item ${op.id}`)
        continue
      }
      if (target.kind === 'note') {
        change_note(target, op)
        continue
      }

      const parent = op.parent === undefined ? target.parent : op.parent === '' ? null : op.parent
      if (parent !== null && !items.some(i => i.id === parent)) {
        lines.push(`skipped: no item ${parent} to move ${op.id} under`)
        continue
      }
      if (parent !== null && is_under(items, parent, target.id)) {
        lines.push(`skipped: ${op.id} cannot move under itself`)
        continue
      }
      if (parent !== target.parent) {
        const levels = levels_of(items, target.id)
        const above = items.find(i => i.id === parent)
        // a branch that is too deep already may move to where it is no deeper
        const is_deeper = (above === undefined ? 0 : depth_of(items, above)) + 1 > depth_of(items, target)
        const deep = is_deeper ? too_deep(items, parent, levels, maxDepth) : undefined
        if (deep !== undefined || (above?.kind === 'note' && target.kind === 'task')) {
          lines.push(`skipped: ${op.id} not moved under ${parent}: ${deep ?? 'a note holds no tasks'}`)
          continue
        }
      }

      const watched = op.watch === undefined || op.watch === '' ? undefined : parse_watch(op.watch)
      if (op.watch !== undefined && op.watch !== '' && watched === undefined) {
        lines.push(`not watched: ${op.watch} (give pr:owner/repo#12, run:owner/repo/<id>, ci:owner/repo@<sha or tag>, issue:owner/repo#12, or a pull request, run or issue URL)`)
      }
      const waits = watched !== undefined && !watched.startsWith('issue:')
      const { ref: _old, repository: _oldRepo, issue: _oldIssue, ruleSections: _oldSections, ...rest } = target
      const nextRepo = op.repository === undefined ? target.repository : op.repository.trim() === '' ? undefined : op.repository.trim()
      const nextIssue = op.issue === undefined ? target.issue : op.issue.trim() === '' ? undefined : op.issue.trim()
      const nextSections =
        op.ruleSections === undefined
          ? target.ruleSections
          : op.ruleSections.map(s => s.trim()).filter(Boolean)
      const changed: Item = {
        ...rest,
        ...(op.watch === '' ? {} : watched !== undefined ? { ref: watched } : target.ref === undefined ? {} : { ref: target.ref }),
        ...(nextRepo === undefined ? {} : { repository: nextRepo }),
        ...(nextIssue === undefined ? {} : { issue: nextIssue }),
        ...(nextSections === undefined || nextSections.length === 0 ? {} : { ruleSections: nextSections }),
        title: op.title ?? target.title,
        description: op.description ?? target.description,
        status: op.status ?? (waits && !is_closed(target.status) ? 'waiting' : target.status),
        note: op.note ?? (waits ? 'watching' : target.note),
        options: op.options ?? target.options,
        ...(op.explanation === undefined ? {} : { explanation: op.explanation }),
        ...(op.comment === undefined
          ? {}
          : { comments: [...(target.comments ?? []), { by: op.by ?? defaultAuthor, text: op.comment }] }),
        parent,
      }
      const other = changed.status === 'active' && target.status !== 'active' ? other_active(items.map(i => (i === target ? changed : i)), changed) : undefined
      if (other !== undefined) changed.status = target.status
      const moves = parent !== target.parent || op.position !== undefined
      items = moves ? place(items, changed, op.position) : items.map(i => (i === target ? changed : i))
      const at = lines.length
      const now = moves ? (settle().get(op.id) ?? op.id) : op.id
      if (now !== op.id) give_out(now, target.uid!)
      lines.splice(at, 0, now === op.id ? `updated ${op.id}` : `moved ${op.id} → ${now}`)
      if (op.status !== undefined) held = held.filter(h => h.uid !== target.uid)
      if (other !== undefined) hold(now, other)
    }
  }

  // the call as a whole counts: a task becomes active when a later op made way for it
  const cleared = new Set<number>()
  for (const { uid, at } of held) {
    const item = items.find(i => i.uid === uid)!
    const other = other_active(items, item)
    if (other === undefined) {
      items = items.map(i => (i === item ? { ...i, status: 'active' } : i))
      cleared.add(at)
    } else {
      lines[at] = active_line(item.id, other)
    }
  }
  if (cleared.size > 0) lines.splice(0, lines.length, ...lines.filter((_, k) => !cleared.has(k)))

  // a parent closed while work under it is open still shows that work; say so
  const tree = tree_of(items)
  const find = (nodes: Node[], id: string): Node | undefined => {
    for (const n of nodes) {
      if (n.id === id) return n
      const hit = find(n.children, id)
      if (hit !== undefined) return hit
    }
    return undefined
  }
  for (const op of ops) {
    if (op.op !== 'update' || (op.status !== 'done' && op.status !== 'dropped')) continue
    const n = find(tree, found(normal_id(op.id)))
    if (n === undefined || !rolled_from_below(n) || ['done', 'dropped'].includes(rolled(n))) continue
    const open = work_under(n).flatMap(function walk(c): Node[] {
      const r = own_rolled(c)
      return [...(r === 'done' || r === 'dropped' ? [] : [c]), ...work_under(c).flatMap(walk)]
    })
    lines.push(`note: ${n.id} still shows ${rolled_word(rolled(n))}: work under it is open (${open.slice(0, 5).map(c => `${c.id} ${rolled_word(own_rolled(c))}`).join(', ')})`)
  }

  return {
    state: {
      items,
      roots,
      counters,
      ...(state.maxDepth === undefined ? {} : { maxDepth: state.maxDepth }),
      ...(staged.length > 0 ? { pendingDelete: staged } : {}),
      ...(state.pendingIssues === undefined ? {} : { pendingIssues: state.pendingIssues }),
    },
    lines,
    written: items.filter(i => written.has(i.uid!)).map(i => i.id),
    now: id => found(normal_id(id)),
  }
}

// An op that runs after the call's other ops, with its ids as they are then
export function with_ids_now<T extends { ids?: string[]; parent?: string }>(op: T, now: Applied['now']): T {
  return {
    ...op,
    ...(Array.isArray(op.ids) ? { ids: op.ids.map(id => now(String(id))) } : {}),
    ...(typeof op.parent === 'string' && op.parent !== '' ? { parent: now(op.parent) } : {}),
  }
}

// An item added with kind note, as the note it is
function note_of(op: AddOp): Omit<NoteOp, 'op'> {
  return {
    title: op.title,
    text: [op.description, op.note].filter(t => t !== undefined && t.trim() !== '').join('\n\n'),
    ...(op.parent === undefined ? {} : { parent: op.parent }),
    ...(op.position === undefined ? {} : { position: op.position }),
  }
}

// The ids given and every item under them, in tree order
export function with_subtrees(items: Item[], ids: string[]): string[] {
  const keep = new Set<string>()
  const add = (id: string): void => {
    if (keep.has(id)) return
    keep.add(id)
    for (const c of items.filter(i => i.parent === id)) add(c.id)
  }
  for (const id of ids) if (items.some(i => i.id === id)) add(id)
  return items.filter(i => keep.has(i.id)).map(i => i.id)
}

// What a request to delete names and takes along, as the person reads it. Works on the tree and on its saved form.
export function delete_request(state: Tasks): string {
  const path = (id: string) => id.replace(/^[TDN]\./, '')
  const all = [...state.items.map(i => ({ id: i.id, title: item_title(i) })), ...(state.notes ?? []).map(n => ({ id: n.id, title: note_title(n) }))].sort((a, b) =>
    path(a.id).localeCompare(path(b.id), 'en', { numeric: true }),
  )
  const staged = new Set(state.pendingDelete ?? [])
  // the notes of a pane from before 0.62 are numbered apart from the items
  const is_one_tree = state.notes === undefined || state.counters.layout !== undefined
  const paths = new Set([...staged].map(path))
  const is_below = (id: string): boolean => {
    if (id.startsWith('N') && !is_one_tree) return false
    for (let at = path(id), cut = at.lastIndexOf('.'); cut > 0; cut = at.lastIndexOf('.')) {
      at = at.slice(0, cut)
      if (paths.has(at)) return true
    }
    return false
  }
  const counted = (list: { id: string }[]): string => {
    const words = (['T', 'D', 'N'] as const).flatMap((letter, k) => {
      const n = list.filter(i => i.id.startsWith(letter)).length
      return n === 0 ? [] : [`${n} ${['task', 'decision', 'note'][k]}${n === 1 ? '' : 's'}`]
    })
    return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
  }

  const asked = all.filter(i => staged.has(i.id))
  const tops = asked.filter(i => !is_below(i.id))
  const them = tops.length === 1 ? 'it' : 'them'
  const under = counted(asked.filter(i => is_below(i.id)))
  const later = counted(all.filter(i => !staged.has(i.id) && is_below(i.id)))
  return [
    `${tops.map(i => `${i.id} (${short(i.title, 40)})`).join(', ')}${under === '' ? '' : `, with ${under} under ${them}`}.`,
    ...(later === '' ? [] : [`What is not part of the request stays: ${later}.`]),
  ].join(' ')
}

// The items of the request, as the view drew them. Works on the tree and on its saved form.
export function staged_uids(state: Tasks): number[] {
  const staged = new Set(state.pendingDelete ?? [])
  return [...state.items, ...(state.notes ?? [])].flatMap(i => (staged.has(i.id) && i.uid !== undefined ? [i.uid] : []))
}

// The person confirmed: removes the items the request showed (uids: those the view drew; absent, all of them). What came
// under them since moves to the nearest item above that stays; a note with none goes under the first top-level task.
export function confirm_delete(state: Tasks, uids?: readonly number[]): { state: Tasks; deleted: Item[] } {
  const staged = new Set(state.pendingDelete ?? [])
  const gone = new Set(state.items.filter(i => staged.has(i.id) && (uids === undefined || uids.includes(i.uid!))).map(i => i.id))
  const by_id = by_id_of(state.items)
  const left = state.items.filter(i => !gone.has(i.id))
  const home_of = (item: Item): string | null => {
    // a note holds no tasks
    const above = lineage(by_id, item.parent).find(i => !gone.has(i.id) && (item.kind !== 'task' || i.kind !== 'note'))
    return above?.id ?? (item.kind === 'note' ? (top_task(left)?.id ?? null) : null)
  }
  const { pendingDelete: _staged, ...rest } = state
  const waiting = [...staged].filter(id => !gone.has(id) && by_id.has(id))
  return {
    state: renumber({
      ...rest,
      items: left.map(i => (i.parent !== null && gone.has(i.parent) ? { ...i, parent: home_of(i) } : i)),
      ...(waiting.length > 0 ? { pendingDelete: waiting } : {}),
    }).state,
    deleted: state.items.filter(i => gone.has(i.id)),
  }
}

// The person kept them: clears the request
export function cancel_delete(state: Tasks): { state: Tasks; kept: string[] } {
  const { pendingDelete, ...rest } = state
  return { state: rest, kept: (pendingDelete ?? []).filter(id => state.items.some(i => i.id === id)) }
}

// A parent that is not closed shows its busiest child's status, so a branch
// reads active while anything under it is
const RANK: Record<ItemStatus, number> = { active: 4, waiting: 3, open: 2, done: 1, dropped: 0 }

// A cleanup task that 0.61 added (cleanup.ts): what is left for later, so it says nothing of how
// the work above it stands
export function is_cleanup(i: Item): boolean {
  return /^(land|pull|rmtree|rmbranch):/.test(i.ref ?? '')
}

// The tasks and decisions under an item; what lies under one of its notes is taken in
function work_under(n: Node): Node[] {
  return n.children.flatMap(c => (c.kind === 'note' ? work_under(c) : [c]))
}

export function tree_of(items: Item[]): Node[] {
  const under = new Map<string | null, Item[]>()
  for (const i of items) {
    const siblings = under.get(i.parent)
    if (siblings === undefined) under.set(i.parent, [i])
    else siblings.push(i)
  }
  const of = (parent: string | null): Node[] =>
    (under.get(parent) ?? []).map(i => {
      const children = of(i.id)
      const busiest = work_under({ ...i, children })
        .filter(c => !is_cleanup(c))
        .map(c => c.status)
        .filter(st => !is_closed(st))
        .sort((a, b) => RANK[b] - RANK[a])[0]
      const status = is_closed(i.status) || busiest === undefined ? i.status : busiest

      return { ...i, status, children }
    })

  return of(null)
}

// The branches (items with children) that hold nothing open
export function finished_branches(all: Item[]): Set<string> {
  const items = without_notes(all)
  const by_id = by_id_of(items)
  const parents = new Set(items.map(i => i.parent))
  // an open item holds every branch above it open
  const open = new Set(items.filter(i => !is_closed(i.status)).flatMap(i => lineage(by_id, i.id).map(a => a.id)))
  return new Set(items.filter(i => parents.has(i.id) && !open.has(i.id)).map(i => i.id))
}

// The items that a change closed and that have nothing but notes under them
function closed_over_notes(before: Item[], after: Item[]): string[] {
  const was_closed = new Set(before.filter(i => is_closed(i.status)).map(i => i.id))
  const over_notes = new Set(after.filter(i => i.kind === 'note').map(i => i.parent))
  const over_work = new Set(without_notes(after).map(i => i.parent))
  return after.filter(i => i.kind !== 'note' && is_closed(i.status) && !was_closed.has(i.id) && over_notes.has(i.id) && !over_work.has(i.id)).map(i => i.id)
}

// Returns newly folded ids when auto-close is on
export function auto_fold_ids(beforeItems: Item[], afterItems: Item[], currentFolded: string[], enabled: boolean): string[] {
  if (!enabled) return currentFolded
  const before = finished_branches(beforeItems)
  const after = finished_branches(afterItems)
  const fresh = [...[...after].filter(id => !before.has(id)), ...closed_over_notes(beforeItems, afterItems)]
  return fresh.length > 0 ? [...new Set([...currentFolded, ...fresh])] : currentFolded
}

// Smart expand's other half: a folded branch opens when new work lands under it (an item added
// there, or one reopened or started), so the new row shows. Nothing else changes a fold the person set.
export function auto_unfold_ids(beforeItems: Item[], afterItems: Item[], currentFolded: string[]): string[] {
  if (currentFolded.length === 0) return currentFolded
  const was = new Map(beforeItems.map(i => [i.uid ?? i.id, i]))
  const fresh = afterItems.filter(i => {
    if (is_closed(i.status)) return false
    const old = was.get(i.uid ?? i.id)
    return old === undefined || is_closed(old.status) || (i.status === 'active' && old.status !== 'active')
  })
  if (fresh.length === 0) return currentFolded
  const by_id = by_id_of(afterItems)
  const open = new Set(fresh.flatMap(i => lineage(by_id, i.parent).map(a => a.id)))
  return open.size === 0 ? currentFolded : currentFolded.filter(id => !open.has(id))
}

// Default auto-compact depth: 2 watches both Level-1 sections and Level-2 atomic tasks
export const DEFAULT_COMPACT_DEPTH = 2

// 1 for a top-level item, 2 for its child, and so on
export function depth_of(items: Item[], item: Item): number {
  return 1 + lineage(by_id_of(items), item.parent).length
}

// The tasks closed by a change at or above the depth auto-compact watches
export function closed_at(before: Item[], after: Item[], depth: number): Item[] {
  const was = new Set(before.filter(i => is_closed(i.status)).map(i => i.id))
  return after.filter(
    i => i.kind === 'task' && is_closed(i.status) && !was.has(i.id) && (depth === 0 || depth_of(after, i) <= depth),
  )
}

// The deepest task being worked on now, which a subagent's work belongs under
export function working_item(items: Item[]): Item | undefined {
  return items.filter(i => i.kind === 'task' && i.status === 'active').sort((a, b) => depth_of(items, b) - depth_of(items, a))[0]
}

// Where an agent's note goes: the deepest task being worked on, or the nearest one above it that a note still fits under
export function note_home(items: Item[], maxDepth: number = MAX_DEPTH): Item | undefined {
  return lineage(by_id_of(items), working_item(items)?.id).find(i => too_deep(items, i.id, 1, maxDepth) === undefined)
}

export function by_ref(items: Item[], ref: string): Item | undefined {
  return [...items].reverse().find(i => i.ref === ref)
}

// A branch with nothing left open
export function is_finished(n: Node): boolean {
  return is_closed(n.status) && work_under(n).every(is_finished)
}

// Counts leaves only: a parent's status is its children's, counted once there
export function count(nodes: Node[], status: ItemStatus): number {
  return nodes.reduce(
    (n, t) => {
      const under = work_under(t)
      return n + (under.length > 0 ? count(under, status) : t.kind !== 'note' && t.status === status ? 1 : 0)
    },
    0,
  )
}

export function branches(nodes: Node[]): Node[] {
  return nodes.flatMap(n => {
    const under = work_under(n)
    return under.length === 0 ? [] : [...(n.kind === 'note' ? [] : [n]), ...branches(under)]
  })
}

// Every item with something under it, notes counted
export function foldable(nodes: Node[]): Node[] {
  return nodes.flatMap(n => (n.children.length === 0 ? [] : [n, ...foldable(n.children)]))
}

// What Expand all, Collapse all and Expand open fold: nothing, all, or what is finished. A note is never unfinished, so
// Expand open leaves the ones under open work as they are to be read: unfolded.
export function folded_by(nodes: Node[], mode: 'expand' | 'collapse' | 'open'): Node[] {
  if (mode === 'expand') return []
  return mode === 'collapse' ? foldable(nodes) : foldable(nodes).filter(n => n.kind !== 'note' && is_finished(n))
}

export function descendants(n: Node): number {
  return n.children.reduce((k, c) => k + 1 + descendants(c), 0)
}

// A parent's status as the pane shows it: the highest-ranking of its own and everything under it, so
// a parent never shows done while work below is open. An open decision ranks first (the person is
// the blocker), then active, waiting, open, done and dropped. The agent's own status stays stored.
export type Rolled = 'decision' | ItemStatus
export const ROLL_RANK: readonly Rolled[] = ['decision', 'active', 'waiting', 'open', 'done', 'dropped']

function own_rolled(n: Item): Rolled {
  return n.kind === 'decision' && !is_closed(n.status) ? 'decision' : n.status
}

export function rolled(n: Node): Rolled {
  let best = own_rolled(n)
  for (const c of work_under(n)) {
    const r = rolled(c)
    if (ROLL_RANK.indexOf(r) < ROLL_RANK.indexOf(best)) best = r
  }
  return best
}

// the status word a rolled-up value reads as
export function rolled_word(r: Rolled): string {
  return r === 'decision' ? 'pending decision' : r
}

// whether what a parent shows comes from below rather than from its own status
export function rolled_from_below(n: Node): boolean {
  return rolled(n) !== own_rolled(n)
}

export function awaits_decision(n: Node): boolean {
  return (n.kind === 'decision' && n.status === 'waiting') || n.children.some(awaits_decision)
}

// An item's comment thread as the outline shows it: each comment's author and text, oldest first,
// one level under the item, a multi-line comment's later lines indented to line up with its text
export function thread(n: Item, depth: number): string[] {
  const indent = '  '.repeat(depth + 1)
  return (n.comments ?? []).map(c => {
    const head = `${indent}> ${c.by}: `
    const pad = `${indent}  ${' '.repeat(c.by.length + 2)}`
    return head + c.text.trim().split(/\r?\n/).join(`\n${pad}`)
  })
}

// Which items show in full: 'all' for every note and settled decision, or the ids of the items asked for
export type Bodies = 'all' | ReadonlySet<string>

function shows_body(n: Item, bodies: Bodies): boolean {
  return bodies === 'all' ? n.kind === 'note' || (n.kind === 'decision' && is_closed(n.status)) : bodies.has(n.id)
}

function body_lines(text: string, depth: number): string[] {
  const indent = '  '.repeat(depth + 1)
  return text.trim() === '' ? [] : text.trim().split(/\r?\n/).map(line => (line === '' ? '' : indent + line))
}

function note_lines(n: Item, depth: number, bodies: Bodies): string[] {
  const head = `${'  '.repeat(depth)}${n.id} [note ${n.uid}] `
  if (!shows_body(n, bodies)) return [head + item_title(n)]
  if (n.title !== '') return [head + n.title, ...body_lines(n.description, depth)]
  const [first = '', ...rest] = n.description.trim().split(/\r?\n/)
  return [head + first, ...body_lines(rest.join('\n'), depth)]
}

function work_lines(n: Node, depth: number, bodies: Bodies): string[] {
  const marks = [
    ...(rolled_from_below(n) ? [`shows ${rolled_word(rolled(n))} from below`] : []),
    ...(n.late === true ? ['added later'] : []),
  ]
  const head = `${'  '.repeat(depth)}${n.id} [${n.kind === 'decision' ? 'decision, ' : ''}${[n.status, ...marks].join('; ')}] ${n.title}${n.note === '' ? '' : ` (${n.note})`}`
  const full = shows_body(n, bodies)
  return [head, ...(full ? [...body_lines(n.description, depth), ...body_lines(n.explanation ?? '', depth)] : []), ...thread(n, depth)]
}

// Options for projecting the pane into LLM context without shrinking what the UI stores
export type PaneTextOptions = {
  // Collapse closed ([done]/[dropped]) subtrees and older closed sibling runs to compact summaries
  foldDone?: boolean
  // How many most-recent finished sibling tasks stay visible as 1-line summaries when foldDone is on
  keepRecentDone?: number
}

function is_requested(n: Node, bodies: Bodies): boolean {
  return bodies !== 'all' && (bodies.has(n.id) || n.children.some(c => is_requested(c, bodies)))
}

function is_foldable_done(n: Node, bodies: Bodies): boolean {
  return n.kind === 'task' && is_finished(n) && !is_requested(n, bodies)
}

function folded_work_line(n: Node, depth: number): string {
  const head = work_lines(n, depth, new Set<string>())[0]!
  const childCount = descendants(n)
  return childCount > 0 ? `${head} [+${childCount} folded]` : head
}

export function outline(nodes: Node[], depth = 0, bodies: Bodies = new Set<string>(), options?: PaneTextOptions): string[] {
  if (options?.foldDone !== true) {
    return nodes.flatMap(n => [...(n.kind === 'note' ? note_lines(n, depth, bodies) : work_lines(n, depth, bodies)), ...outline(n.children, depth + 1, bodies)])
  }

  const keep = Math.max(0, options.keepRecentDone ?? 2)
  const doneIndices = nodes.map((n, index) => (is_foldable_done(n, bodies) ? index : -1)).filter(index => index >= 0)
  const hiddenCount = doneIndices.length >= keep + 2 ? doneIndices.length - keep : 0
  const hiddenSet = new Set(doneIndices.slice(0, hiddenCount))
  const firstHidden = hiddenCount > 0 ? doneIndices[0]! : -1
  const hiddenNodes = hiddenCount > 0 ? doneIndices.slice(0, hiddenCount).map(index => nodes[index]!) : []

  const lines: string[] = []
  for (const [index, n] of nodes.entries()) {
    if (hiddenSet.has(index)) {
      if (index === firstHidden) {
        const first = hiddenNodes[0]!
        const last = hiddenNodes[hiddenNodes.length - 1]!
        const totalItems = hiddenNodes.reduce((sum, item) => sum + 1 + descendants(item), 0)
        lines.push(`${'  '.repeat(depth)}… ${hiddenNodes.length} earlier finished tasks (${first.id}–${last.id}, ${totalItems} items; includeDone: true or read: [id] to expand)`)
      }
      continue
    }
    if (is_foldable_done(n, bodies)) {
      lines.push(folded_work_line(n, depth))
      continue
    }
    lines.push(...(n.kind === 'note' ? note_lines(n, depth, bodies) : work_lines(n, depth, bodies)), ...outline(n.children, depth + 1, bodies, options))
  }
  return lines
}

// The pane as the model reads it: the tree, then what awaits the person
export function pane_text(state: Tasks, bodies: Bodies = 'all', options?: PaneTextOptions): string[] {
  const { items } = to_tree(state).state
  const has_titles = bodies !== 'all' && items.some(i => i.kind === 'note' && !bodies.has(i.id))
  const staged = state.pendingDelete ?? []
  const offer = state.pendingIssues

  return [
    ...outline(tree_of(items), 0, bodies, options),
    ...(has_titles ? ['', 'Notes show by title; read: [ids] shows a body.'] : []),
    ...(staged.length > 0 ? ['', `Awaiting the person's confirmation to delete: ${staged.join(', ')}`] : []),
    ...(offer === undefined ? [] : ['', `Awaiting the person's pick of items to file as issues on ${offer.repo}`]),
  ]
}
