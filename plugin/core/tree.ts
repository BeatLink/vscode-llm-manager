import type { CommentAuthor, Item, ItemStatus, Node, Note, Op, Tasks } from './types.ts'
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

export function short(title: string, max = TITLE_MAX): string {
  return title.length > max ? `${title.slice(0, max - 1).trimEnd()}…` : title
}

// Ids follow position: T.1 for the first top-level task, T.3.6.5 for the fifth child of the sixth child
// of the third; a decision takes D in place of T (D.2.2 is the decision at the second child of the second
// item); notes are N.1, N.2. Siblings are ordered as the items array holds them; renumber()
// gives every item the id of its place, and rewrites the ids that pane texts mention to match
export const PATH_ID = /^[TD]\.\d+(?:\.\d+)*$/
export const NOTE_ID = /^N\.\d+(?:\.\d+)*$/
// ids as texts mention them: today's (T.3.6.5, D.2.2, N.2), and the earlier T-3.6.5, t3.6.5, n2 and letter
// forms a saved pane may hold
const MENTION = /(?<![\w.-])([TD][.-]\d+(?:\.\d+)*|N[.-]\d+|t\d+(?:\.\d+)*|[a-z]{1,2}\d+)(?![\w]|\.\d)/g

// An id as it may be written (t3.6.5, T-3.6.5, T3.6.5, d2.2, n2) in today's form (T.3.6.5, D.2.2, N.2);
// anything else as given
export function normal_id(id: string): string {
  const s = id.trim()
  const task = /^([tTdD])[.-]?(\d+(?:\.\d+)*)$/.exec(s)
  if (task !== null) return `${task[1]!.toUpperCase()}.${task[2]}`
  const note = /^[nN][.-]?(\d+(?:\.\d+)*)$/.exec(s)
  if (note !== null) return `N.${note[1]}`
  return s
}

// the next free number among a note's children
function next_child(notes: Note[], parent: string): number {
  let max = 0
  for (const n of notes) {
    const m = new RegExp(`^${parent.replace(/\./g, '\\.')}\\.(\\d+)$`).exec(n.id)
    if (m !== null) max = Math.max(max, Number(m[1]))
  }
  return max + 1
}

export function rewrite_refs(text: string, renames: ReadonlyMap<string, string>): string {
  return renames.size === 0 ? text : text.replace(MENTION, m => renames.get(m) ?? m)
}

// The ids a text names, in today's form
export function mentions(text: string): string[] {
  return [...text.matchAll(MENTION)].map(m => normal_id(m[1]!))
}

export function renumber(state: Tasks): { state: Tasks; renames: Map<string, string> } {
  let uid = state.counters.uid ?? 0
  const items = state.items.map(i => (i.uid === undefined ? { ...i, uid: ++uid } : i))
  const known = new Set(items.map(i => i.id))
  const renames = new Map<string, string>()

  const walk = (parent: string | null, path: string): void => {
    let k = 0
    for (const i of items) {
      const top = i.parent === null || !known.has(i.parent)
      if (parent === null ? !top : i.parent !== parent) continue
      k += 1
      const at = path === '' ? `${k}` : `${path}.${k}`
      const id = `${i.kind === 'decision' ? 'D' : 'T'}.${at}`
      if (id !== i.id) renames.set(i.id, id)
      walk(i.id, at)
    }
  }
  walk(null, '')

  // notes saved as n1 or N-1 become N.1
  for (const n of state.notes ?? []) {
    const id = normal_id(n.id)
    if (id !== n.id) renames.set(n.id, id)
  }

  const to = (id: string) => renames.get(id) ?? id
  const roots = items.filter(i => i.parent === null || !known.has(i.parent)).length
  const counters = { ...state.counters, uid }
  if (renames.size === 0) return { state: { ...state, items, roots, counters }, renames }

  const text = (t: string) => rewrite_refs(t, renames)
  return {
    state: {
      ...state,
      roots,
      counters,
      items: items.map(i => ({
        ...i,
        id: to(i.id),
        parent: i.parent === null || !known.has(i.parent) ? null : to(i.parent),
        title: text(i.title),
        description: text(i.description),
        note: text(i.note),
        ...(i.explanation === undefined ? {} : { explanation: text(i.explanation) }),
        ...(i.comments === undefined ? {} : { comments: i.comments.map(c => ({ ...c, text: text(c.text) })) }),
      })),
      ...(state.notes === undefined ? {} : { notes: state.notes.map(n => ({ ...n, id: to(n.id), text: text(n.text) })) }),
      ...(state.pendingDelete === undefined ? {} : { pendingDelete: state.pendingDelete.map(to) }),
    },
    renames,
  }
}

// The renames worth telling: an item whose new id its parent's rename does not already explain
export function rename_line(renames: ReadonlyMap<string, string>, skip: ReadonlySet<string> = new Set()): string | undefined {
  const shown = [...renames].filter(([from, to]) => {
    if (skip.has(from)) return false
    const cut = from.lastIndexOf('.')
    if (cut < 0) return true
    const parent = renames.get(from.slice(0, cut))
    return parent === undefined || to !== `${parent}${from.slice(cut)}`
  })
  return shown.length === 0 ? undefined : `renumbered ${shown.map(([f, t]) => `${f} → ${t}`).join(', ')} (with what is under them)`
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
  for (let at: string | null | undefined = id; at != null; at = items.find(i => i.id === at)?.parent) {
    if (at === ancestor) return true
  }
  return false
}

export function is_closed(status: ItemStatus): boolean {
  return status === 'done' || status === 'dropped'
}

// Applies ops in order; answers the new state and a line per op
export function apply(
  state: Tasks,
  ops: Op[],
  defaultAuthor: CommentAuthor = 'claude',
): { state: Tasks; lines: string[] } {
  const first = renumber(state)
  let { items, roots, counters } = first.state
  let notes = first.state.notes ?? []
  let noteCount = first.state.noteCount ?? 0
  let staged = first.state.pendingDelete ?? []
  const lines: string[] = []
  const migrated = rename_line(first.renames)
  if (migrated !== undefined) lines.push(migrated)

  // after an op that may have moved items, gives every item the id of its place
  const settle = (skip: ReadonlySet<string> = new Set()): Map<string, string> => {
    const done = renumber({ items, roots, counters, notes, noteCount, ...(staged.length > 0 ? { pendingDelete: staged } : {}) })
    ;({ items, roots, counters } = done.state)
    notes = done.state.notes ?? notes
    staged = done.state.pendingDelete ?? []
    const line = rename_line(done.renames, skip)
    if (line !== undefined) lines.push(line)
    return done.renames
  }

  // ids written the earlier way (t2.1, n3) still find their items
  const given = ops.map(op => {
    const o = { ...op } as Op & { id?: string; parent?: string; ids?: string[] }
    if (typeof o.id === 'string') o.id = normal_id(o.id)
    if (typeof o.parent === 'string' && o.parent !== '') o.parent = normal_id(o.parent)
    if (Array.isArray(o.ids)) o.ids = o.ids.map(normal_id)
    return o as Op
  })

  // T.2.2 written for the decision D.2.2 (or the other way round) finds it by its place
  const place_of = (id: string): string | undefined => /^[TD]\.(\d+(?:\.\d+)*)$/.exec(id)?.[1]
  const found = (id: string): string => {
    if (items.some(i => i.id === id)) return id
    const at = place_of(id)
    return (at === undefined ? undefined : items.find(i => place_of(i.id) === at)?.id) ?? id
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
    } else if (op.op === 'note') {
      const parent = op.parent === undefined || op.parent === '' ? undefined : normal_id(op.parent)
      if (parent !== undefined && !notes.some(n => n.id === parent)) {
        lines.push(`skipped: no note ${parent} to file it under`)
        continue
      }
      let id: string
      if (parent === undefined) {
        noteCount += 1
        id = `N.${noteCount}`
      } else {
        id = `${parent}.${next_child(notes, parent)}`
      }
      const title = op.title?.trim()
      notes = [...notes, { id, kind: op.kind ?? 'note', text: op.text, ...(title === undefined || title === '' ? {} : { title }) }]
      lines.push(`added ${id}`)
    } else if (op.op === 'remove') {
      if (!notes.some(n => n.id === op.id)) {
        lines.push(`skipped: no note ${op.id}; op delete removes tasks, once the person confirms`)
        continue
      }

      // a note goes with the notes filed under it
      notes = notes.filter(n => n.id !== op.id && !n.id.startsWith(`${op.id}.`))
      lines.push(`removed ${op.id}`)
    } else if (op.op === 'update' && notes.some(n => n.id === op.id)) {
      const text = op.note ?? op.description
      notes = notes.map(n => (n.id !== op.id ? n : { ...n, text: text ?? n.text, ...(op.title === undefined ? {} : { title: op.title }) }))
      // a parent moves it, with its subtree, to the end of that note's children ('' for the top level)
      if (op.parent !== undefined) {
        const to = op.parent === '' ? '' : normal_id(op.parent)
        if (to !== '' && (!notes.some(n => n.id === to) || to === op.id || to.startsWith(`${op.id}.`))) {
          lines.push(`updated ${op.id}; not moved: no note ${to} outside it to file it under`)
          continue
        }
        let id: string
        if (to === '') {
          noteCount += 1
          id = `N.${noteCount}`
        } else {
          id = `${to}.${next_child(notes, to)}`
        }
        const from = op.id
        notes = notes.map(n => (n.id === from ? { ...n, id } : n.id.startsWith(`${from}.`) ? { ...n, id: id + n.id.slice(from.length) } : n))
        lines.push(`updated ${from}; moved: it is now ${id}`)
        continue
      }
      lines.push(`updated ${op.id}`)
    } else if (op.op === 'add') {
      if (typeof op.title !== 'string' || op.title.trim() === '') {
        lines.push(`skipped: an add needs a title${op.parent === undefined ? '' : ` (under ${op.parent})`}`)
        continue
      }

      if (op.parent !== undefined && !items.some(i => i.id === op.parent)) {
        lines.push(`skipped "${op.title}": no item ${op.parent}`)
        continue
      }

      const watched = op.watch === undefined ? undefined : parse_watch(op.watch)
      if (op.watch !== undefined && watched === undefined) lines.push(`not watched: ${op.watch} (give pr:owner/repo#12, run:owner/repo/<id>, ci:owner/repo@<sha or tag>, issue:owner/repo#12, or a pull request, run or issue URL)`)
      // an issue is work to do, not something to wait on
      const waits = watched !== undefined && !watched.startsWith('issue:')
      const uid = (counters.uid ?? 0) + 1
      counters = { ...counters, uid }
      const temp = `new:${uid}`
      const kind = op.kind ?? (op.options !== undefined ? 'decision' : 'task')
      const item: Item = {
        id: temp,
        parent: op.parent === undefined || op.parent === '' ? null : op.parent,
        kind,
        title: op.title,
        description: op.description ?? '',
        status: op.status ?? (kind === 'decision' || waits ? 'waiting' : 'open'),
        note: op.note ?? (waits ? 'watching' : ''),
        options: op.options ?? [],
        ...(op.explanation === undefined || op.explanation === '' ? {} : { explanation: op.explanation }),
        ...(watched !== undefined ? { ref: watched } : op.ref === undefined ? {} : { ref: op.ref }),
        uid,
      }
      items = place([...items, item], item, op.position)
      const at = lines.length
      const id = settle(new Set([temp])).get(temp) ?? temp
      lines.splice(at, 0, `added ${id}`)
      continue
    } else {
      const target = items.find(i => i.id === op.id)
      if (target === undefined) {
        lines.push(`skipped: no item ${op.id}`)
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

      const watched = op.watch === undefined || op.watch === '' ? undefined : parse_watch(op.watch)
      if (op.watch !== undefined && op.watch !== '' && watched === undefined) {
        lines.push(`not watched: ${op.watch} (give pr:owner/repo#12, run:owner/repo/<id>, ci:owner/repo@<sha or tag>, issue:owner/repo#12, or a pull request, run or issue URL)`)
      }
      const waits = watched !== undefined && !watched.startsWith('issue:')
      const { ref: _old, ...rest } = target
      const changed: Item = {
        ...(op.watch === '' ? rest : target),
        ...(watched === undefined ? {} : { ref: watched }),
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
      const moves = parent !== target.parent || op.position !== undefined
      items = moves ? place(items, changed, op.position) : items.map(i => (i === target ? changed : i))
      const at = lines.length
      const now = moves ? (settle().get(op.id) ?? op.id) : op.id
      lines.splice(at, 0, now === op.id ? `updated ${op.id}` : `moved ${op.id} → ${now}`)
    }
  }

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
    const n = find(tree, normal_id(op.id))
    if (n === undefined || !rolled_from_below(n) || ['done', 'dropped'].includes(rolled(n))) continue
    const open = n.children.flatMap(function walk(c): Node[] {
      const r = own_rolled(c)
      return [...(r === 'done' || r === 'dropped' ? [] : [c]), ...c.children.flatMap(walk)]
    })
    lines.push(`note: ${n.id} still shows ${rolled_word(rolled(n))}: work under it is open (${open.slice(0, 5).map(c => `${c.id} ${rolled_word(own_rolled(c))}`).join(', ')})`)
  }

  return {
    state: { items, roots, counters, notes, noteCount, ...(staged.length > 0 ? { pendingDelete: staged } : {}), ...(state.pendingIssues === undefined ? {} : { pendingIssues: state.pendingIssues }) },
    lines,
  }
}

// The ids given and every item under them, in tree order
export function with_subtrees(items: Item[], ids: string[]): string[] {
  const keep = new Set<string>()
  const add = (id: string): void => {
    keep.add(id)
    for (const c of items.filter(i => i.parent === id)) add(c.id)
  }
  for (const id of ids) if (items.some(i => i.id === id)) add(id)
  return items.filter(i => keep.has(i.id)).map(i => i.id)
}

// The person confirmed: removes the staged items and anything added under them since
export function confirm_delete(state: Tasks): { state: Tasks; deleted: Item[] } {
  const gone = new Set(with_subtrees(state.items, state.pendingDelete ?? []))
  const { pendingDelete: _staged, ...rest } = state
  return {
    state: renumber({ ...rest, items: state.items.filter(i => !gone.has(i.id)) }).state,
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

// A worktree's or branch's cleanup task (cleanup.ts): what is left for later, so it says nothing of how
// the work above it stands
export function is_cleanup(i: Item): boolean {
  return /^(land|pull|rmtree|rmbranch):/.test(i.ref ?? '')
}

export function tree_of(items: Item[]): Node[] {
  const of = (parent: string | null): Node[] =>
    items
      .filter(i => i.parent === parent)
      .map(i => {
        const children = of(i.id)
        const busiest = children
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
export function finished_branches(items: Item[]): Set<string> {
  const closed = (id: string): boolean => {
    const item = items.find(i => i.id === id)
    return item !== undefined && is_closed(item.status) && items.filter(c => c.parent === id).every(c => closed(c.id))
  }

  return new Set(items.filter(i => items.some(c => c.parent === i.id) && closed(i.id)).map(i => i.id))
}

// Returns newly folded ids when auto-close is on
export function auto_fold_ids(beforeItems: Item[], afterItems: Item[], currentFolded: string[], enabled: boolean): string[] {
  if (!enabled) return currentFolded
  const before = finished_branches(beforeItems)
  const after = finished_branches(afterItems)
  const fresh = [...after].filter(id => !before.has(id))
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
  const by_id = new Map(afterItems.map(i => [i.id, i]))
  const open = new Set<string>()
  for (const item of fresh) {
    for (let at = item.parent == null ? undefined : by_id.get(item.parent); at !== undefined; at = at.parent == null ? undefined : by_id.get(at.parent)) open.add(at.id)
  }
  return open.size === 0 ? currentFolded : currentFolded.filter(id => !open.has(id))
}

// 1 for a top-level item, 2 for its child, and so on
export function depth_of(items: Item[], item: Item): number {
  let depth = 1
  for (let at: string | null | undefined = item.parent; at != null; at = items.find(i => i.id === at)?.parent) depth++
  return depth
}

// The tasks closed by a change at the depth auto-compact watches
export function closed_at(before: Item[], after: Item[], depth: number): Item[] {
  const was = new Set(before.filter(i => is_closed(i.status)).map(i => i.id))
  return after.filter(
    i => i.kind === 'task' && is_closed(i.status) && !was.has(i.id) && (depth === 0 || depth_of(after, i) === depth),
  )
}

// The deepest task being worked on now, which a subagent's work belongs under
export function working_item(items: Item[]): Item | undefined {
  const depth = (item: Item): number => {
    const parent = items.find(i => i.id === item.parent)
    return parent === undefined ? 0 : 1 + depth(parent)
  }
  return items.filter(i => i.kind === 'task' && i.status === 'active').sort((a, b) => depth(b) - depth(a))[0]
}

export function by_ref(items: Item[], ref: string): Item | undefined {
  return [...items].reverse().find(i => i.ref === ref)
}

// A branch with nothing left open
export function is_finished(n: Node): boolean {
  return is_closed(n.status) && n.children.every(is_finished)
}

// Counts leaves only: a parent's status is its children's, counted once there
export function count(nodes: Node[], status: ItemStatus): number {
  return nodes.reduce(
    (n, t) => n + (t.children.length === 0 ? (t.status === status ? 1 : 0) : count(t.children, status)),
    0,
  )
}

export function branches(nodes: Node[]): Node[] {
  return nodes.flatMap(n => (n.children.length > 0 ? [n, ...branches(n.children)] : []))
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
  for (const c of n.children) {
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

export function outline(nodes: Node[], depth = 0): string[] {
  return nodes.flatMap(n => [
    `${'  '.repeat(depth)}${n.id} [${n.kind === 'decision' ? 'decision, ' : ''}${n.status}${rolled_from_below(n) ? `; shows ${rolled_word(rolled(n))} from below` : ''}] ${n.title}${n.note === '' ? '' : ` (${n.note})`}`,
    ...thread(n, depth),
    ...outline(n.children, depth + 1),
  ])
}

// The pane as the model reads it: the outline, the notes, then any deletion awaiting the person
export type NoteNode = { note: Note; children: NoteNode[] }

// The notes as their tree, each level in id order (N.2 before N.10)
export function note_tree(notes: Note[]): NoteNode[] {
  const nodes = new Map(notes.map(n => [n.id, { note: n, children: [] as NoteNode[] }]))
  const roots: NoteNode[] = []
  for (const node of nodes.values()) {
    const parent = node.note.id.split('.').slice(0, -1).join('.')
    const under = parent === 'N' ? undefined : nodes.get(parent)
    ;(under?.children ?? roots).push(node)
  }
  const num = (id: string) => Number(id.split('.').pop())
  const order = (list: NoteNode[]): NoteNode[] => list.sort((a, b) => num(a.note.id) - num(b.note.id)).map(n => ({ ...n, children: order(n.children) }))
  return order(roots)
}

// a note's title, or for a note from before titles the start of its text
export function note_title(n: Note): string {
  if (n.title !== undefined && n.title.trim() !== '') return n.title
  const line = n.text.split('\n').find(l => l.trim() !== '')?.trim() ?? ''
  return line.length > 80 ? `${line.slice(0, 79)}…` : line
}

// bodies: 'all' shows every note in full; a set shows those notes in full and the rest by title
export type NoteBodies = 'all' | ReadonlySet<string>

function note_lines(nodes: NoteNode[], bodies: NoteBodies, depth = 0): string[] {
  return nodes.flatMap(({ note: n, children }) => {
    const full = bodies === 'all' || bodies.has(n.id)
    const head = `${'  '.repeat(depth)}${n.id} [${n.kind}] `
    const line = full ? (n.title === undefined ? n.text : `${n.title}: ${n.text}`) : note_title(n)
    return [head + line, ...note_lines(children, bodies, depth + 1)]
  })
}

export function pane_text(state: Tasks, bodies: NoteBodies = 'all'): string[] {
  const notes = note_lines(note_tree(state.notes ?? []), bodies)
  const staged = state.pendingDelete ?? []
  const offer = state.pendingIssues

  return [
    ...outline(tree_of(state.items)),
    ...(notes.length > 0 ? ['', bodies === 'all' ? 'Notes:' : 'Notes (by title; read: [ids] shows a body):', ...notes] : []),
    ...(staged.length > 0 ? ['', `Awaiting the person's confirmation to delete: ${staged.join(', ')}`] : []),
    ...(offer === undefined ? [] : ['', `Awaiting the person's pick of items to file as issues on ${offer.repo}`]),
  ]
}
