// Handing work to a sibling session: a new, independent session in its own tab that starts with
// tasks and notes from this one (op handoff). The handed items wait in the plugin store, which every
// session shares, under a token; the new session's first prompt carries the token, and when that
// prompt is sent the session that reads it claims the handoff and loads the items into its pane.
// Pure functions; register.tsx stores, opens the tab and claims.

import { normal_id, renumber, rewrite_refs } from './ids.ts'
import { named_task, to_lists, to_tree, top_task } from './saved.ts'
import { is_closed, other_active, pane_text, with_subtrees } from './tree.ts'
import type { Item, Note, Tasks } from './types.ts'

export type Handoff = {
  token: string
  // the session that handed the work over, and its peer name for SendMessage when it has one
  from: string
  fromPeer?: string
  cwd: string
  // the new session's first prompt, in full
  prompt: string
  items: Item[]
  notes: Note[]
  // what each note, and each decision under a note, lies under: a handed id, or '' for none; absent in a handoff from before 0.62
  parents?: Record<string, string>
  at: number
}

export const HANDOFF_PREFIX = 'handoff:'
// an unclaimed handoff is kept this long, then swept
export const HANDOFF_KEEP_MS = 7 * 24 * 60 * 60 * 1000
// the longest prompt put in the new tab's box; a longer one is cut there and arrives whole with the handoff
export const PREFILL_MAX = 4000

export const HANDOFF_MARK = /\[handoff (h-[0-9a-z]{10})\]/

export function handoff_key(token: string): string {
  return `${HANDOFF_PREFIX}${token}`
}

// a token from random bytes (any numbers; each is taken mod 36)
export function handoff_token(random: readonly number[]): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz'
  let out = ''
  for (let i = 0; i < 10; i++) out += alphabet[Math.abs(Math.floor(random[i] ?? 0)) % 36]
  return `h-${out}`
}

export function handoff_token_of(text: string): string | undefined {
  return HANDOFF_MARK.exec(text)?.[1]
}

// What goes in the new tab's prompt box: the prompt (cut when long) and the mark that claims the handoff
export function prefill(prompt: string, token: string, max = PREFILL_MAX): string {
  const p = prompt.trim()
  const body = p.length > max ? `${p.slice(0, max).trimEnd()}… (the rest comes with the handoff)` : p
  return `${body}${body === '' ? '' : '\n\n'}[handoff ${token}]`
}

export type Picked = Required<Pick<Handoff, 'items' | 'notes' | 'parents'>> & { tops: string[]; missing: string[] }

// The items the ids name, each with everything under it, the notes among them as a list; tops are the ids nothing handed
// lies above, and missing those that name nothing
export function pick_handoff(state: Tasks, ids: readonly string[]): Picked {
  const tree = to_tree(state).state
  // T.2.2 written for the decision D.2.2 finds it by its place, as other ops do
  const place = (id: string) => /^[TD]\.(\d+(?:\.\d+)*)$/.exec(id)?.[1]
  const found = ids.map(normal_id).map(id => ({ id, item: tree.items.find(i => i.id === id) ?? tree.items.find(i => place(i.id) !== undefined && place(i.id) === place(id)) }))
  const keep = new Set(with_subtrees(tree.items, found.flatMap(f => (f.item === undefined ? [] : [f.item.id]))))
  const kept = tree.items.filter(i => keep.has(i.id)).map(i => ({ ...i, parent: i.parent !== null && keep.has(i.parent) ? i.parent : null }))

  const { items, notes = [] } = to_lists({ items: kept, roots: 0, counters: tree.counters })
  const above = new Map(kept.map(i => [i.id, i.parent ?? '']))
  const parents = Object.fromEntries([...notes.map(n => n.id), ...items.filter(i => i.under !== undefined).map(i => i.id)].map(id => [id, above.get(id) ?? '']))
  return {
    items: items.map(({ uid: _uid, under: _under, ...item }) => item),
    // the places in this pane mean nothing in another
    notes: notes.map(({ uid: _uid, under: _under, after: _after, at: _at, ...note }) => note),
    parents,
    tops: kept.filter(i => i.parent === null).map(i => i.id),
    missing: found.filter(f => f.item === undefined).map(f => f.id),
  }
}

// This session's side once the tab opened: the handed tasks still open are dropped, each saying
// where its work went; closed ones stay as they are
export function mark_handed(state: Tasks, items: readonly Item[], token: string): Tasks {
  const ids = new Set(items.map(i => i.id))
  const note = `handed to a sibling session (${token})`
  return {
    ...state,
    items: state.items.map(i => (!ids.has(i.id) || is_closed(i.status) ? i : { ...i, status: 'dropped', note: i.note === '' ? note : `${i.note}; ${note}` })),
  }
}

// What was handed as one tree; one from before 0.62 gets its notes filed as a saved pane does
function handed_tree(h: Pick<Handoff, 'items' | 'notes' | 'parents'>): Item[] {
  const items = h.items.map(({ uid: _uid, under: _under, late: _late, ...item }): Item => item)
  const notes = h.notes.map(({ uid: _uid, under: _under, after: _after, at: _at, ...note }) => note)
  const { state, renames } = to_tree({ items, roots: 0, counters: {}, notes })
  const { parents } = h
  if (parents === undefined) return state.items

  const now = (id: string) => renames.get(id) ?? id
  const above = new Map(Object.entries(parents).map(([id, parent]) => [now(id), parent === '' ? null : now(parent)]))
  return state.items.map(i => (above.has(i.id) ? { ...i, parent: above.get(i.id) ?? null } : i))
}

// The new session's side: the handed items become top-level branches after its own, renumbered into place, and the ids
// the handed texts mention follow them. A note whose task was not handed goes where such a note goes in a pane.
// Answers the ids they took.
export function import_handoff(state: Tasks, h: Pick<Handoff, 'items' | 'notes' | 'parents'>): { state: Tasks; ids: string[] } {
  const own = to_tree(state).state
  const items = handed_tree(h)
  const temp = (id: string) => `h:${id}`
  const home_of = (i: Item): string | null => {
    const task = named_task(items, `${i.title}\n${i.description}`) ?? top_task(items)
    return task === undefined ? (top_task(own.items)?.id ?? null) : temp(task.id)
  }
  // one task is active at a time, so a handed one waits its turn
  const handed: Item[] = items.map(({ uid: _uid, ...i }) => ({ ...i, id: temp(i.id), parent: i.parent !== null ? temp(i.parent) : i.kind === 'note' ? home_of(i) : null }))
  for (const [k, item] of handed.entries()) {
    if (item.status !== 'active') continue
    // the ones after it wait for this one
    const others = [...own.items, ...handed.map((i, n): Item => (n > k && i.status === 'active' ? { ...i, status: 'open' } : i))]
    if (other_active(others, item) !== undefined) handed[k] = { ...item, status: 'open' }
  }
  const done = renumber({ ...own, items: [...own.items, ...handed] })

  // each handed id as it is now
  const final = (id: string) => done.renames.get(temp(id)) ?? id
  const map = new Map(items.map(i => [i.id, final(i.id)]))
  const text = (t: string) => rewrite_refs(t, map)
  const fresh = new Set(items.map(i => final(i.id)))
  return {
    state: {
      ...done.state,
      items: done.state.items.map(i =>
        !fresh.has(i.id)
          ? i
          : {
              ...i,
              title: text(i.title),
              description: text(i.description),
              note: text(i.note),
              ...(i.explanation === undefined ? {} : { explanation: text(i.explanation) }),
              ...(i.comments === undefined ? {} : { comments: i.comments.map(c => ({ ...c, text: text(c.text) })) }),
            },
      ),
    },
    ids: items.filter(i => i.parent === null).map(i => final(i.id)),
  }
}

// What the new session's model reads beside its first prompt
export function handoff_context(h: Handoff, state: Tasks, ids: readonly string[], cut: boolean): string {
  const back = h.fromPeer !== undefined && h.fromPeer !== '' ? ` To report back, send it a message (SendMessage to "${h.fromPeer}").` : ''
  return [
    '# Handoff from a sibling session',
    `Session ${h.from} opened this session and handed it work: ${ids.length === 0 ? 'nothing but the prompt' : ids.join(', ')}, now in this pane.` +
      ' It has dropped those tasks on its side, so they are yours: keep them current with the tasks tool.' +
      back,
    ...(cut ? ['', 'The prompt in full (the box held only its start):', h.prompt] : []),
    '',
    ...pane_text(state),
  ].join('\n')
}

// The link that opens a new Claude Code session with the prompt filled in, where the companion
// extension cannot: VS Code's tab, else a terminal window in the working directory
export function sibling_url(inEditor: boolean, cwd: string, text: string): string {
  const q = encodeURIComponent(text)
  return inEditor ? `vscode://anthropic.claude-code/open?prompt=${q}` : `claude-cli://open?cwd=${encodeURIComponent(cwd)}&q=${q}`
}

// the handoffs to sweep: unclaimed past HANDOFF_KEEP_MS (and any whose time cannot be read)
export function stale_handoffs(entries: ReadonlyArray<[string, unknown]>, now: number): string[] {
  return entries
    .filter(([key, value]) => {
      if (!key.startsWith(HANDOFF_PREFIX)) return false
      const at = (value as { at?: unknown } | undefined)?.at
      return typeof at !== 'number' || now - at > HANDOFF_KEEP_MS
    })
    .map(([key]) => key)
}
