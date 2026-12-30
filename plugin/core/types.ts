export type ItemStatus = 'active' | 'open' | 'waiting' | 'done' | 'dropped'
// One tree holds every kind. A note has its body in description; it has no status of its own and always holds done, so
// that nothing that looks for open work finds it.
export type ItemKind = 'task' | 'decision' | 'note'
export type CommentAuthor = 'person' | 'claude' | 'agent'
export type Comment = { by: CommentAuthor; text: string }

export type Item = {
  id: string
  parent: string | null
  kind: ItemKind
  title: string
  description: string
  status: ItemStatus
  note: string
  options: string[]
  // a decision's full prose for the person: context, what each option means,
  // trade-offs, a recommendation; absent when none was written
  explanation?: string
  // what the plugin tracks it by: worktree:<name>, pr:<repo>#<n>
  ref?: string
  // the thread on the item, oldest first; absent before any comment
  comments?: Comment[]
  // a task added after the first agent started
  late?: true
  // in the saved form only: the uid of the note this item lies under (core/saved.ts)
  under?: number
  // what the item is known by while its id follows its place; absent in panes saved before ids did
  uid?: number
  // on a worktree's or branch's item: what its cleanup tasks are checked against (core/cleanup.ts)
  work?: Work
  // repository path or owner/repo this task operates on (inherited by descendants if omitted)
  repository?: string
  // linked GitHub issue (e.g. "owner/repo#29" or "#29")
  issue?: string
  // rule pack sections to deliver to agents running for this task (e.g. ["code", "tests"])
  ruleSections?: string[]
}

// root: the repository's main checkout; base: its default branch; tip: the branch's last commit seen
// with work of its own; landed: the commit GitHub merged it as
export type Work = { root: string; base: string; hasRemote?: boolean; path?: string; branch?: string; tip?: string; landed?: string }

export type NoteKind = 'note' | 'decision'
// A note as it is saved and posted to the view (core/saved.ts). title is absent on notes from before titles; the text's
// first line then stands for it. uid, under, after and at hold its place in the tree: the uid of the item it lies under
// (0 for none), the uid of the item before it, and the id it had when that was written.
export type Note = { id: string; kind: NoteKind; text: string; title?: string; uid?: number; under?: number; after?: number; at?: string }

// one rate-limit window as the session reports it (Claude Code)
export type UsageWindow = { kind: string; percentUsed: number; resetsAt?: string }

// the live context window: its size, and its fill once a response reported one
export type ContextFill = { window: number; tokens?: number; percent?: number }

// roots counts the top-level items; counters.uid is the last uid given, counters.agents is set once an agent started
export type Tasks = {
  items: Item[]
  roots: number
  counters: Record<string, number>
  // how many levels an item may lie below a top task; absent, MAX_DEPTH
  maxDepth?: number
  // in the saved form only (core/saved.ts), where the notes are a list of their own
  notes?: Note[]
  noteCount?: number
  // items the agent asked to delete, awaiting the person's confirmation in the pane
  pendingDelete?: string[]
  // unfinished items offered as GitHub issues, by uid, awaiting the person's pick (issues.ts)
  pendingIssues?: PendingIssues
}

export type PendingIssues = { repo: string; isPublic: boolean; uids: number[]; ticked: number[] }

export type Node = Item & { children: Node[] }

export type AddOp = {
  op: 'add'
  parent?: string
  kind?: ItemKind
  title: string
  description?: string
  status?: ItemStatus
  note?: string
  options?: string[]
  explanation?: string
  ref?: string
  // something outside for the plugin to watch and report in the item's status (see watch.ts)
  watch?: string
  // repository path or owner/repo for this task and its agents
  repository?: string
  // linked GitHub issue
  issue?: string
  // rule pack sections for agents running on this task
  ruleSections?: string[]
  // its place among its siblings, 1 for first; absent, last
  position?: number
}

export type UpdateOp = {
  op: 'update'
  id: string
  // the note meant by id: a change to a note's title or body needs it (tree.ts, wrong_note)
  uid?: number
  title?: string
  description?: string
  status?: ItemStatus
  note?: string
  options?: string[]
  explanation?: string
  comment?: string
  by?: CommentAuthor
  // something outside for the plugin to watch (see watch.ts); '' stops watching
  watch?: string
  // repository path or owner/repo; '' clears it
  repository?: string
  // linked GitHub issue; '' clears it
  issue?: string
  // rule pack sections for agents; [] clears them
  ruleSections?: string[]
  // move it under this item, or to the top level with ''
  parent?: string
  // its place among its siblings, 1 for first
  position?: number
}

// parent: the item it belongs to; '' for the whole session. kind decision records a decision once made
export type NoteOp = { op: 'note'; text: string; kind?: NoteKind; title?: string; parent?: string; position?: number }
export type RemoveOp = { op: 'remove'; id: string; uid?: number }
// asks the person to delete items, each with its whole subtree
export type DeleteOp = { op: 'delete'; ids?: string[]; id?: string }

// opens a sibling session in its own tab, its first prompt filled in from text, and hands it the tasks
// (each with its subtree) and notes the ids name (core/handoff.ts)
export type HandoffOp = { op: 'handoff'; text: string; ids?: string[] }

// offers unfinished items (absent ids: all of them) to the person as GitHub issues; repo is owner/repo,
// absent for the working directory's (core/issues.ts)
export type FileOp = { op: 'file'; ids?: string[]; repo?: string }
// adds a GitHub issue as a task that follows it: its URL, owner/repo#12, or #12 in this repository
export type ImportOp = { op: 'import'; issue: string; parent?: string }

export type Op = AddOp | UpdateOp | NoteOp | RemoveOp | DeleteOp | HandoffOp | FileOp | ImportOp

// When the owner unlocked the main session (core/guards.ts), in milliseconds
export type Unlock = { at: number }

export type Saved = {
  tasks: Tasks
  expanded: string[]
  folded?: string[]
  showDone: boolean
  // statuses the view's task tree leaves out (absent: done and dropped when showDone is off)
  hidden?: string[]
  autoClose?: boolean
  shutSections?: string[]
  noteKind?: NoteKind
  // capability-gated host fields
  autoCompact?: boolean
  compactDepth?: number
  compactDue?: boolean
  leanMode?: boolean
  threshold?: number
  // the weekly windows' threshold; absent in panes saved before it, which use threshold
  weeklyThreshold?: number
  asked?: string[]
  resumeAt?: number
  // resume on its own when a turn stops at a usage limit (Claude Code); absent: on
  autoResume?: boolean
  // each unlock made in this conversation, a record that unlocks nothing; absent without any
  unlocks?: Unlock[]
  // optional metadata for session browsing (Antigravity global view)
  updatedAt?: number
  workspace?: string
  title?: string
}

export const STATUSES: readonly ItemStatus[] = ['active', 'open', 'waiting', 'done', 'dropped']

// how deep items may nest below a top task, unless the pane sets its own depth
export const MAX_DEPTH = 4

export const EMPTY_TASKS: Tasks = { items: [], roots: 0, counters: {} }

export function emptySaved(): Saved {
  return {
    tasks: { items: [], roots: 0, counters: {} },
    expanded: [],
    folded: [],
    showDone: true,
    autoClose: true,
    shutSections: [],
    noteKind: 'note',
  }
}
