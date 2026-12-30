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
}

// root: the repository's main checkout; base: its default branch; tip: the branch's last commit seen
// with work of its own; landed: the commit GitHub merged it as
export type Work = { root: string; base: string; hasRemote?: boolean; path?: string; branch?: string; tip?: string; landed?: string }

export type NoteKind = 'note' | 'decision'
// A note as it is saved and posted to the view (core/saved.ts). title is absent on notes from before titles; the text's
// first line then stands for it. uid, under, after and at hold its place in the tree: the uid of the item it lies under
// (0 for none), the uid of the item before it, and the id it had when that was written.
export type Note = { id: string; kind: NoteKind; text: string; title?: string; uid?: number; under?: number; after?: number; at?: string }

// one rate-limit window as the session reports it
export type UsageWindow = { kind: string; percentUsed: number; resetsAt?: string }

// the live context window: its size, and its fill once a response reported one
export type ContextFill = { window: number; tokens?: number; percent?: number }

// counters.uid is the last uid given, counters.agents is set once an agent started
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
  // unfinished items offered as GitHub issues, awaiting the person's pick
  pendingIssues?: { repo: string; isPublic: boolean; uids: number[]; ticked: number[] }
}

// an MCP server as the pane lists it (core/mcp.ts)
export type McpServer = {
  name: string
  status: 'on' | 'held' | 'off' | 'disabled' | 'auth' | 'failed' | 'unapproved' | 'policy' | 'unlisted'
  tools?: number
  message?: string
}
export type McpSettings = { offAtStart: boolean; startOn: string[] }

// a watch's last check (core/debug.ts)
export type WatchCheck = { at: number; error?: string }

// when the owner unlocked the main session, in milliseconds
export type Unlock = { at: number }

declare module 'claude-code' {
  interface PluginState {
    'vscode-llm-manager': {
      tasks: Tasks
      expanded: string[]
      folded: string[]
      showDone: boolean
      hiddenStatuses: string[]
      autoClose: boolean
      noteKind: NoteKind
      // which kinds of item the plugin's own pane shows; not saved
      kindFilter: 'everything' | 'notes' | 'open_decisions' | 'decisions'
      usage: UsageWindow[]
      threshold: number
      weeklyThreshold: number
      context: ContextFill
      asked: string[]
      resumeAt: number
      // the agent works leaner while on; resumes on its own after a rate-limit stop while autoResume is on
      leanMode: boolean
      autoResume: boolean
      autoCompact: boolean
      compactDepth: number
      compactDue: boolean
      shutSections: string[]
      askDelete: boolean
      // the companion extension's view: linked for this session, and its version
      companion: { linked: boolean; extensionVersion: string }
      // in VS Code with the view linked, the full pane here too (else a line pointing to the view)
      showHere: boolean
      // offer to install the extension (VS Code, no view after a while, not declined)
      offerExtension: boolean
      // the session's MCP servers, and the person's choices for them (mirrored from the store)
      mcpServers: McpServer[]
      mcpSettings: McpSettings
      watchChecks: Record<string, WatchCheck>
      // enforcement (core/guards.ts): the setting as last read, the unlock in force, every unlock made in this
      // conversation (the only one of these that is saved), and how often each guard failed in a row
      enforced: boolean
      unlocked: { session: string; at: number }
      unlocks: Unlock[]
      guardFailures: Record<string, number>
      // the conversation the pane in memory belongs to, the digests of the file texts it knows, and of the pane as last loaded or saved
      // unread: no conversation's pane was loaded, since the file could not be read, and memory holds only what was added meanwhile
      held: { session: string; known: string[]; memory: string; unread: boolean; loading?: boolean }
      // words the person wrote for an item that was gone when the prompt box could not be filled; kept until copied or put away
      undelivered: Array<{ id: string; text: string; said: string }>
    }
  }
}
