// Ids follow place: T.1 is the first top-level item, T.3.6.5 the fifth child of the sixth child of the third. The letter
// gives the kind: T a task, D a decision (D.2.2), N a note (N.2.3). Siblings are ordered as the items array holds them;
// renumber() gives every item the id of its place and rewrites the ids that pane texts mention to match.

import type { Item, ItemKind, Tasks } from './types.ts'

const LETTER: Record<ItemKind, string> = { task: 'T', decision: 'D', note: 'N' }

export const PATH_ID = /^[TD]\.\d+(?:\.\d+)*$/
export const NOTE_ID = /^N\.\d+(?:\.\d+)*$/
// ids as texts mention them: today's (T.3.6.5, D.2.2, N.2.3), and the earlier T-3.6.5, t3.6.5, n2 and letter forms a saved pane may hold
const MENTION = /(?<![\w.-])([TDN][.-]\d+(?:\.\d+)*|t\d+(?:\.\d+)*|[a-z]{1,2}\d+)(?![\w]|\.\d)/g

// ---------------------------------------------------------------- reading ids

// An id as it may be written (t3.6.5, T-3.6.5, T3.6.5, d2.2, n2) in today's form (T.3.6.5, D.2.2, N.2); anything else as given
export function normal_id(id: string): string {
  const s = id.trim()
  const m = /^([tTdDnN])[.-]?(\d+(?:\.\d+)*)$/.exec(s)
  return m === null ? s : `${m[1]!.toUpperCase()}.${m[2]}`
}

export function rewrite_refs(text: string, renames: ReadonlyMap<string, string>): string {
  return renames.size === 0 ? text : text.replace(MENTION, m => renames.get(m) ?? m)
}

// The ids a text names, in today's form
export function mentions(text: string): string[] {
  return [...text.matchAll(MENTION)].map(m => normal_id(m[1]!))
}

// The ids a text names as an item in the pane has them; t3 in "t3.micro" names no T.3
export function named_ids(text: string): Set<string> {
  return new Set([...text.matchAll(MENTION)].flatMap(m => (/^[TDN]/.test(m[1]!) ? [m[1]!, normal_id(m[1]!)] : [m[1]!])))
}

// ---------------------------------------------------------------- the items above one

export function by_id_of(items: readonly Item[]): Map<string, Item> {
  return new Map(items.map(i => [i.id, i]))
}

// The item with an id and those above it, nearest first; ends where parents form a circle
export function lineage(by_id: ReadonlyMap<string, Item>, id: string | null | undefined): Item[] {
  const path = new Set<Item>()
  for (let at = by_id.get(id ?? ''); at !== undefined && !path.has(at); at = by_id.get(at.parent ?? '')) path.add(at)
  return [...path]
}

// ---------------------------------------------------------------- numbering

function with_uids(state: Tasks): { items: Item[]; uid: number } {
  let uid = state.counters.uid ?? 0
  for (const i of state.items) uid = Math.max(uid, i.uid ?? 0)
  return { items: state.items.map(i => (i.uid === undefined ? { ...i, uid: ++uid } : i)), uid }
}

// The parent each item is numbered under: null also where its parent is missing, or where following the parents never reaches the top
function parents_of(items: Item[]): Map<Item, Item | null> {
  const by_id = new Map<string, Item>()
  for (const i of items) if (!by_id.has(i.id)) by_id.set(i.id, i)
  const parents = new Map(items.map(i => [i, (i.parent === null ? undefined : by_id.get(i.parent)) ?? null] as const))

  const reaches_top = new Set<Item>()
  for (const item of items) {
    const path = new Set<Item>()
    let at: Item | null = item
    while (at !== null && !reaches_top.has(at)) {
      if (path.has(at)) {
        parents.set(at, null)
        break
      }
      path.add(at)
      at = parents.get(at) ?? null
    }
    for (const i of path) reaches_top.add(i)
  }
  return parents
}

// Whether every item is reached from the top: no parent is missing, and none form a circle
export function is_rooted(items: Item[]): boolean {
  const parents = parents_of(items)
  return items.every(i => i.parent === null || parents.get(i) !== null)
}

// aliases: other ids that texts and pendingDelete may hold for an item, each with the id the item has now
export function renumber(state: Tasks, aliases: ReadonlyMap<string, string> = new Map()): { state: Tasks; renames: Map<string, string> } {
  const { items, uid } = with_uids(state)
  const parents = parents_of(items)
  const children = new Map<Item | null, Item[]>()
  for (const i of items) {
    const parent = parents.get(i) ?? null
    const siblings = children.get(parent)
    if (siblings === undefined) children.set(parent, [i])
    else siblings.push(i)
  }

  const ids = new Map<Item, string>()
  const walk = (parent: Item | null, path: string): void => {
    for (const [k, i] of (children.get(parent) ?? []).entries()) {
      const at = `${path}${k + 1}`
      ids.set(i, `${LETTER[i.kind] ?? 'T'}.${at}`)
      walk(i, `${at}.`)
    }
  }
  walk(null, '')

  const renames = new Map<string, string>()
  for (const [i, id] of ids) if (id !== i.id) renames.set(i.id, id)
  for (const [from, now] of aliases) {
    const id = renames.get(now) ?? now
    if (id === from) renames.delete(from)
    else renames.set(from, id)
  }

  const roots = children.get(null)?.length ?? 0
  const counters = { ...state.counters, uid }
  const is_moved = items.some(i => i.parent !== null && parents.get(i) === null)
  if (renames.size === 0 && !is_moved) return { state: { ...state, items, roots, counters }, renames }

  const text = (t: string) => rewrite_refs(t, renames)
  return {
    state: {
      ...state,
      roots,
      counters,
      items: items.map(i => {
        const parent = parents.get(i) ?? null
        return {
          ...i,
          id: ids.get(i)!,
          parent: parent === null ? null : ids.get(parent)!,
          title: text(i.title),
          description: text(i.description),
          note: text(i.note),
          ...(i.explanation === undefined ? {} : { explanation: text(i.explanation) }),
          ...(i.comments === undefined ? {} : { comments: i.comments.map(c => ({ ...c, text: text(c.text) })) }),
        }
      }),
      ...(state.pendingDelete === undefined ? {} : { pendingDelete: state.pendingDelete.map(id => renames.get(id) ?? id) }),
    },
    renames,
  }
}

// The renames worth telling: an item whose new id its parent's rename does not already explain
export function rename_line(renames: ReadonlyMap<string, string>, skip: ReadonlySet<string> = new Set()): string | undefined {
  const path = (id: string) => id.replace(/^[TDN]\./, '')
  const shown = [...renames].filter(([from, to]) => {
    if (skip.has(from)) return false
    const at = path(from)
    const cut = at.lastIndexOf('.')
    if (cut < 0) return true
    // the parent can be of any kind, so its letter is not known from the id
    const parents = ['T.', 'D.', 'N.', ''].map(letter => renames.get(`${letter}${at.slice(0, cut)}`))
    return !parents.some(parent => parent !== undefined && path(to) === `${path(parent)}${at.slice(cut)}`)
  })
  return shown.length === 0 ? undefined : `renumbered ${shown.map(([f, t]) => `${f} → ${t}`).join(', ')} (with what is under them)`
}
