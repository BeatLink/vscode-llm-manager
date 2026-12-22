// Handing work to a sibling session: a new, independent session in its own tab that starts with
// tasks and notes from this one (op handoff). The handed items wait in the plugin store, which every
// session shares, under a token; the new session's first prompt carries the token, and when that
// prompt is sent the session that reads it claims the handoff and loads the items into its pane.
// Pure functions; register.tsx stores, opens the tab and claims.

import { pane_text, renumber, rewrite_refs, with_subtrees, is_closed, normal_id } from './tree.ts'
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

// The tasks (each with everything under it) and the notes (each with the notes filed under it) the
// ids name, and the ids that name nothing
export function pick_handoff(state: Tasks, ids: readonly string[]): { items: Item[]; notes: Note[]; missing: string[] } {
  const wanted = ids.map(normal_id)
  const notes = state.notes ?? []
  const missing: string[] = []
  const taskIds: string[] = []
  const noteIds = new Set<string>()
  // T.2.2 written for the decision D.2.2 finds it by its place, as other ops do
  const place = (id: string) => /^[TD]\.(\d+(?:\.\d+)*)$/.exec(id)?.[1]
  for (const id of wanted) {
    const item = state.items.find(i => i.id === id) ?? state.items.find(i => place(i.id) !== undefined && place(i.id) === place(id))
    if (item !== undefined) {
      taskIds.push(item.id)
      continue
    }
    const hit = notes.filter(n => n.id === id || n.id.startsWith(`${id}.`))
    if (hit.length > 0) {
      for (const n of hit) noteIds.add(n.id)
      continue
    }
    missing.push(id)
  }
  const keep = new Set(with_subtrees(state.items, taskIds))
  const items = state.items
    .filter(i => keep.has(i.id))
    .map(i => {
      const { uid: _uid, ...rest } = i
      return { ...rest, parent: i.parent !== null && keep.has(i.parent) ? i.parent : null }
    })
  return { items, notes: notes.filter(n => noteIds.has(n.id)), missing }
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

// The new session's side: the handed tasks become top-level branches after its own, the notes
// top-level notes after its own, each renumbered into place, and the ids the handed texts mention
// follow them. Answers the ids they took.
export function import_handoff(state: Tasks, h: Pick<Handoff, 'items' | 'notes'>): { state: Tasks; ids: string[] } {
  const temp = (id: string) => `h:${id}`
  const handed: Item[] = h.items.map(i => {
    const { uid: _uid, ...rest } = i
    return { ...rest, id: temp(i.id), parent: i.parent === null ? null : temp(i.parent) }
  })
  const done = renumber({ ...state, items: [...state.items, ...handed] })

  // the handed ids as they are now: tasks by their new place, notes by theirs
  const map = new Map<string, string>()
  for (const i of h.items) {
    const now = done.renames.get(temp(i.id))
    if (now !== undefined) map.set(i.id, now)
  }

  let noteCount = done.state.noteCount ?? 0
  const handedNotes = h.notes
  const tops = handedNotes.filter(n => {
    const parent = n.id.split('.').slice(0, -1).join('.')
    return !handedNotes.some(o => o.id === parent)
  })
  const noteIds = new Map<string, string>()
  for (const top of tops) {
    noteCount += 1
    const to = `N.${noteCount}`
    for (const n of handedNotes) {
      if (n.id === top.id) noteIds.set(n.id, to)
      else if (n.id.startsWith(`${top.id}.`) && !noteIds.has(n.id)) noteIds.set(n.id, to + n.id.slice(top.id.length))
    }
  }
  for (const [from, to] of noteIds) map.set(from, to)

  const text = (t: string) => rewrite_refs(t, map)
  const fresh = new Set(handed.map(i => done.renames.get(i.id) ?? i.id))
  const items = done.state.items.map(i =>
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
  )
  const notes = [
    ...(done.state.notes ?? []),
    ...handedNotes.filter(n => noteIds.has(n.id)).map(n => ({ ...n, id: noteIds.get(n.id)!, text: text(n.text) })),
  ]
  const ids = [...h.items.filter(i => i.parent === null).map(i => map.get(i.id) ?? i.id), ...tops.map(n => noteIds.get(n.id)!)]
  return { state: { ...done.state, items, notes, noteCount }, ids }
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
