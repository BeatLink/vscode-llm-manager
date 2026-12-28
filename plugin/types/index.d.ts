export type ItemStatus = 'active' | 'open' | 'waiting' | 'done' | 'dropped'
export type ItemKind = 'task' | 'decision'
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
  // what the item is known by while its id follows its place; absent in panes saved before ids did
  uid?: number
  // on a worktree's or branch's item: what its cleanup tasks are checked against (core/cleanup.ts)
  work?: Work
}

// root: the repository's main checkout; base: its default branch; tip: the branch's last commit seen
// with work of its own; landed: the commit GitHub merged it as
export type Work = { root: string; base: string; hasRemote?: boolean; path?: string; branch?: string; tip?: string; landed?: string }

export type NoteKind = 'note' | 'decision'
export type Note = { id: string; kind: NoteKind; text: string }

// one rate-limit window as the session reports it
export type UsageWindow = { kind: string; percentUsed: number; resetsAt?: string }

// the live context window: its size, and its fill once a response reported one
export type ContextFill = { window: number; tokens?: number; percent?: number }

// notes and noteCount are absent in trees saved before notes existed
export type Tasks = {
  items: Item[]
  roots: number
  counters: Record<string, number>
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
      // the conversation the pane in memory belongs to, the digests of the file texts it knows, and of the pane as last loaded or saved
      // unread: no conversation's pane was loaded, since the file could not be read, and memory holds only what was added meanwhile
      held: { session: string; known: string[]; memory: string; unread: boolean }
    }
  }
}
