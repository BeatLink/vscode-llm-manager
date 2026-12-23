// A click in a pane, done the same way on every host. The Claude Code plugin and the Antigravity
// adapter both hand each view Action to pane_act with the saved pane; it answers the new pane and
// the effects the host carries out (a prompt to send, a note to the agent, a compact). Pure: no
// engine, Node or DOM imports.

import type { HostProfile } from './capabilities.ts'
import type { Action } from './protocol.ts'
import { ASK_AT, COMPACT_DEPTHS } from './protocol.ts'
import { clear_offer, issue_draft, names_issue, offered, tick_issue } from './issues.ts'
import type { Draft } from './issues.ts'
import { HANDOFF_PROMPT, PROCEED_PROMPT, SUMMARIZE_PROMPT, SYNC_PROMPT, finalize_rules } from './rules.ts'
import { NOTE_ID, PATH_ID, apply, auto_fold_ids, auto_unfold_ids, branches, cancel_delete, closed_at, confirm_delete, is_closed, is_finished, note_title, renumber, tree_of } from './tree.ts'
import type { Item, ItemStatus, NoteKind, Saved, Tasks } from './types.ts'
import { STATUSES } from './types.ts'
import { RESUME_PROMPT, lean_message, pause_prompt } from './usage.ts'

export type Effect =
  // sent as the person's message, so the agent acts on it now
  | { type: 'submit'; text: string }
  // told to the agent without a turn of its own: it reads it with its next one
  | { type: 'tell'; text: string }
  // put into the prompt box (or attached to the next message) for the person to finish
  | { type: 'fill'; text: string }
  | { type: 'compact' }
  | { type: 'deleteConversation' }
  // gh, run by the host: the confirmed issues created, or one read into a task (issues.ts)
  | { type: 'fileIssues'; repo: string; drafts: Draft[] }
  | { type: 'importIssue'; issue: string }

export type Acted = { saved: Saved; effects: Effect[] }

// Ids follow position, so a change can renumber items: what the pane keeps by id (open rows, folds)
// follows each item by its uid
export function renames_between(before: Item[], after: Item[]): Map<string, string> {
  const now = new Map(after.flatMap(i => (i.uid === undefined ? [] : [[i.uid, i.id] as const])))
  return new Map(
    before.flatMap(i => {
      const to = i.uid === undefined ? undefined : now.get(i.uid)
      return to === undefined || to === i.id ? [] : [[i.id, to] as const]
    }),
  )
}

function follow(saved: Saved, renames: ReadonlyMap<string, string>): Saved {
  if (renames.size === 0) return saved
  const to = (list: string[]) => list.map(id => renames.get(id) ?? id)
  return { ...saved, expanded: to(saved.expanded), folded: to(saved.folded ?? []) }
}

// A pane from before today's ids (a, a1, b6; t3.6.5, n2) gets its T-, D- and N- ids
export function migrate_saved(saved: Saved): Saved {
  const state = saved.tasks
  if (state.items.every(i => i.uid !== undefined && PATH_ID.test(i.id)) && (state.notes ?? []).every(n => NOTE_ID.test(n.id))) return saved
  const done = renumber(state)
  return follow({ ...saved, tasks: done.state }, done.renames)
}

// A change to the tree, with what follows it: open rows and folds follow renamed ids, a closed
// branch folds and one that gets new work unfolds when auto-close is on, and auto-compact comes due when a task at its depth closes.
export function with_tasks(saved: Saved, change: (state: Tasks) => Tasks, host: HostProfile): Saved {
  const before = saved.tasks.items
  const tasks = change(saved.tasks)
  const renames = renames_between(before, tasks.items)
  const start = before.map(i => ({ ...i, id: renames.get(i.id) ?? i.id, parent: i.parent === null ? null : (renames.get(i.parent) ?? i.parent) }))
  let next = follow({ ...saved, tasks }, renames)

  const compacts = host.capabilities.autoCompact || host.capabilities.compactReminder
  if (compacts && (next.autoCompact ?? false) && closed_at(start, tasks.items, next.compactDepth ?? 1).length > 0) {
    next = { ...next, compactDue: true }
  }
  if (next.autoClose ?? true) {
    next = { ...next, folded: auto_unfold_ids(start, tasks.items, auto_fold_ids(start, tasks.items, next.folded ?? [], true)) }
  }
  // a decision just put to the person opens, so its question shows without a click
  const asked = (next.autoClose ?? true) ? newly_asked(before, tasks.items) : []
  if (asked.length > 0) next = { ...next, expanded: [...new Set([...next.expanded, ...asked])] }
  return next
}

// the open decisions a change put to the person, which open in the pane on their own
export function newly_asked(before: Item[], after: Item[]): string[] {
  const had = new Set(before.map(i => i.uid ?? i.id))
  return after.filter(i => i.kind === 'decision' && !is_closed(i.status) && !had.has(i.uid ?? i.id)).map(i => i.id)
}

function set_in(list: string[], id: string, on: boolean): string[] {
  return on ? (list.includes(id) ? list : [...list, id]) : list.filter(x => x !== id)
}

function added_id(lines: string[]): string {
  return lines[0]?.replace('added ', '') ?? ''
}

export function pane_act(saved: Saved, action: Action, host: HostProfile): Acted {
  const items = saved.tasks.items
  const item = (id: string) => items.find(i => i.id === id)
  const write = (change: (s: Tasks) => Tasks, from: Saved = saved) => with_tasks(from, change, host)
  const none = (next: Saved): Acted => ({ saved: next, effects: [] })

  switch (action.type) {
    case 'answer':
    case 'comment': {
      const it = item(action.id)
      const reply = action.text.trim()
      if (it === undefined || reply === '') return none(saved)
      // the same answer again (a click sent twice) changes nothing and tells the agent nothing
      if (action.type === 'answer' && it.kind === 'decision' && is_closed(it.status) && it.note === reply) return none(saved)
      let next = saved
      // an answer settles a decision; a comment on one, settled or not, leaves its answer as it is
      if (it.kind === 'decision' && action.type === 'answer') {
        next = write(s => apply(s, [{ op: 'update', id: it.id, status: 'done', note: reply }], host.defaultAuthor).state, next)
      }
      next = write(s => apply(s, [{ op: 'update', id: it.id, comment: reply, by: 'person' }], host.defaultAuthor).state, next)
      return { saved: next, effects: [{ type: 'submit', text: `${it.id} (${it.title}): ${reply}` }] }
    }
    case 'run': {
      const it = item(action.id)
      if (it === undefined) return none(saved)
      return {
        saved: write(s => apply(s, [{ op: 'update', id: it.id, status: 'active' }], host.defaultAuthor).state),
        effects: [{ type: 'submit', text: `${it.id} (${it.title}): start working on this task now.` }],
      }
    }
    case 'done':
    case 'drop': {
      const it = item(action.id)
      if (it === undefined) return none(saved)
      const status: ItemStatus = action.type === 'done' ? 'done' : 'dropped'
      return {
        saved: write(s => apply(s, [{ op: 'update', id: it.id, status }], host.defaultAuthor).state),
        effects: [{ type: 'tell', text: `The person marked ${it.id} (${it.title}) ${status} in the conversation pane.` }],
      }
    }
    case 'fold':
      return none({ ...saved, folded: set_in(saved.folded ?? [], action.id, action.on) })
    case 'expand':
      return none({ ...saved, expanded: set_in(saved.expanded, action.id, action.on) })
    case 'foldAll': {
      const tree = tree_of(items)
      if (action.section === 'tasks') {
        const all = branches(tree)
        const shut = action.mode === 'expand' ? [] : action.mode === 'collapse' ? all : all.filter(is_finished)
        return none({ ...saved, folded: shut.map(n => n.id) })
      }
      const decisions = items.filter(i => i.kind === 'decision')
      const show = action.mode === 'expand' ? decisions : action.mode === 'collapse' ? [] : decisions.filter(d => !is_closed(d.status))
      const ids = new Set(decisions.map(d => d.id))
      return none({ ...saved, expanded: [...saved.expanded.filter(id => !ids.has(id)), ...show.map(d => d.id)] })
    }
    case 'shut':
      return none({ ...saved, shutSections: set_in(saved.shutSections ?? [], action.section, action.on) })
    case 'addTask': {
      const title = action.text.trim()
      if (title === '') return none(saved)
      if (names_issue(title)) return { saved, effects: [{ type: 'importIssue', issue: title }] }
      let id = ''
      const next = write(s => {
        const applied = apply(s, [{ op: 'add', title }], host.defaultAuthor)
        id = added_id(applied.lines)
        return applied.state
      })
      return { saved: next, effects: [{ type: 'submit', text: `${id} (${title}): new task added in the conversation pane.` }] }
    }
    case 'addNote': {
      const body = action.text.trim()
      const kind: NoteKind = action.kind ?? saved.noteKind ?? 'note'
      const kept = { ...saved, noteKind: kind }
      if (body === '') return none(kept)
      let id = ''
      const next = write(s => {
        // a note typed in the pane: its first line is its title, the rest its body
        const [first = '', ...rest] = body.split('\n')
        const applied = apply(s, [{ op: 'note', title: first.trim(), text: rest.join('\n').trim(), kind }], host.defaultAuthor)
        id = added_id(applied.lines)
        return applied.state
      }, kept)
      return { saved: next, effects: [{ type: 'tell', text: `The person added ${kind} ${id} in the conversation pane: ${body}` }] }
    }
    case 'removeNote':
      return {
        saved: write(s => apply(s, [{ op: 'remove', id: action.id }], host.defaultAuthor).state),
        effects: [{ type: 'tell', text: `The person removed note ${action.id} from the conversation pane.` }],
      }
    case 'ref': {
      const it = item(action.id)
      const note = (saved.tasks.notes ?? []).find(n => n.id === action.id)
      const label = it?.title ?? (note === undefined ? undefined : note_title(note))
      return label === undefined ? none(saved) : { saved, effects: [{ type: 'fill', text: `${action.id} (${label}) ` }] }
    }
    case 'bar':
      switch (action.name) {
        case 'sync':
          return { saved, effects: [{ type: 'submit', text: SYNC_PROMPT }] }
        case 'summarize':
          return { saved, effects: [{ type: 'submit', text: SUMMARIZE_PROMPT }] }
        case 'proceed':
          return { saved, effects: [{ type: 'submit', text: PROCEED_PROMPT }] }
        case 'handoff':
          return host.capabilities.siblingSessions === true ? { saved, effects: [{ type: 'submit', text: HANDOFF_PROMPT }] } : none(saved)
        case 'finalize':
          return {
            saved,
            effects: [
              { type: 'tell', text: finalize_rules(host) },
              { type: 'submit', text: 'Finalize this conversation now.' },
            ],
          }
        case 'delete':
          return { saved, effects: [{ type: 'deleteConversation' }] }
      }
      return none(saved)
    case 'compact':
      return { saved: { ...saved, compactDue: false }, effects: [{ type: 'compact' }] }
    case 'dismissCompact':
      return none({ ...saved, compactDue: false })
    case 'lean':
      return {
        saved: { ...saved, leanMode: action.on },
        effects: [{ type: 'tell', text: lean_message(action.on) }],
      }
    case 'pause': {
      const at = action.at > 0 ? action.at : 0
      return { saved: { ...saved, resumeAt: at }, effects: at > 0 ? [{ type: 'submit', text: pause_prompt(at) }] : [] }
    }
    case 'resume':
      return { saved: { ...saved, resumeAt: 0 }, effects: [{ type: 'submit', text: RESUME_PROMPT }] }
    case 'clearResume':
      return none({ ...saved, resumeAt: 0 })
    case 'setting':
      switch (action.key) {
        case 'autoCompact':
          return none({ ...saved, autoCompact: action.value === true, ...(action.value === true ? {} : { compactDue: false }) })
        case 'autoClose':
          return none({ ...saved, autoClose: action.value === true })
        case 'autoResume':
          return none({ ...saved, autoResume: action.value === true })
        case 'showDone':
          return none({ ...saved, showDone: action.value === true, hidden: action.value === true ? [] : ['done', 'dropped'] })
        case 'hidden': {
          const known: readonly string[] = STATUSES
          const value = Array.isArray(action.value) ? action.value.filter(v => known.includes(v)) : []
          // the plugin pane's Hide done follows the view's filter
          return none({ ...saved, hidden: value, showDone: !value.includes('done') })
        }
        case 'compactDepth':
          return COMPACT_DEPTHS.some(d => Number(d.value) === action.value) ? none({ ...saved, compactDepth: action.value }) : none(saved)
        case 'threshold':
          return ASK_AT.includes(action.value) ? none({ ...saved, threshold: action.value }) : none(saved)
        case 'weeklyThreshold':
          return ASK_AT.includes(action.value) ? none({ ...saved, weeklyThreshold: action.value }) : none(saved)
        case 'noteKind':
          return action.value === 'note' || action.value === 'decision' ? none({ ...saved, noteKind: action.value }) : none(saved)
      }
      return none(saved)
    case 'confirmDelete': {
      const done = confirm_delete(saved.tasks)
      const gone = new Set(done.deleted.map(i => i.id))
      // the deleted ids leave the open rows and folds before the rest renumber into them
      const from = { ...saved, expanded: saved.expanded.filter(id => !gone.has(id)), folded: (saved.folded ?? []).filter(id => !gone.has(id)) }
      return {
        saved: write(() => done.state, from),
        effects: gone.size > 0 ? [{ type: 'tell', text: `The person confirmed deleting ${[...gone].join(', ')} from the conversation pane; they are gone.` }] : [],
      }
    }
    case 'tickIssue':
      return none(write(s => tick_issue(s, action.uid, action.on)))
    case 'fileIssues': {
      const offer = saved.tasks.pendingIssues
      // a click on an offer since replaced by one for another repository files nothing
      if (offer === undefined || offer.repo !== action.repo) return none(saved)
      const drafts = offered(saved.tasks).filter(i => offer.ticked.includes(i.uid as number)).map(i => issue_draft(saved.tasks, i))
      if (drafts.length === 0) return none(saved)
      return { saved: write(clear_offer), effects: [{ type: 'fileIssues', repo: offer.repo, drafts }] }
    }
    case 'keepIssues':
      if (saved.tasks.pendingIssues === undefined) return none(saved)
      return { saved: write(clear_offer), effects: [{ type: 'submit', text: 'The person chose not to file the left-open items as GitHub issues; they stay in the pane only.' }] }
    case 'keepDelete': {
      let kept: string[] = []
      const next = write(s => {
        const done = cancel_delete(s)
        kept = done.kept
        return done.state
      })
      return {
        saved: next,
        effects: kept.length > 0 ? [{ type: 'tell', text: `The person declined deleting ${kept.join(', ')}; they stay in the conversation pane.` }] : [],
      }
    }
  }
  return none(saved)
}
