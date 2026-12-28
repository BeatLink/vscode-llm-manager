// The bridge between the plugin and the companion VS Code extension (docs/companion.md).
//
// The extension serves HTTP on a Unix socket, one per VS Code window, named after its extension
// host's process id; the plugin connects with $.http.fetch and its socketPath. This file holds the
// messages both halves send and the pure rules both follow. The extension bundles it from here, so
// the installed plugin and the extension build from the same text. No Node or engine imports.

import type { HostCapabilities, HostId } from './capabilities.ts'
import type { McpPane } from './mcp.ts'
import type { WatchCheck } from './debug.ts'
import type { EnforcementPane } from './guards.ts'
import type { ContextFill, NoteKind, Saved, UsageWindow } from './types.ts'

// The bridge's own version. Both halves refuse a message with another one; the plugin then keeps
// its own pane.
export const PROTOCOL = 1

// The folder the sockets live in, under $XDG_RUNTIME_DIR, or under ~/.claude/ without it.
export const RUN_FOLDER = 'vscode-llm-manager'

// How long the extension holds GET /actions open with nothing to send, and how long the plugin
// waits before trying a window again after no answer.
export const POLL_HOLD_MS = 25_000
export const RETRY_MS = 10_000

// the Session card: this conversation's id, its transcript file and scratchpad folder where the host keeps them, and its
// peer name and address where it has them (for session-to-session messages)
export type SessionInfo = { id: string; transcript?: string; scratchpad?: string; peerName: string; peerAddress: string }

// which agent the pane belongs to, so the view names it and shows only the controls its host has
export type HostInfo = { id: HostId; agent: string; capabilities: HostCapabilities }

// mcp: the session's MCP servers, where the host switches them (absent from plugins before 0.54)
// `checks`: each open watch's last check by ref, and `now` the time the pane was read (absent before 0.54.1)
// `enforcement`: the setting, the unlock and the guards that are off (absent before 0.65)
export type PaneState = Saved & { usage: UsageWindow[]; context: ContextFill; session?: SessionInfo; host?: HostInfo; mcp?: McpPane; checks?: Record<string, WatchCheck>; now?: number; enforcement?: EnforcementPane }

// The choices both panes offer for auto-compact's depth and the usage thresholds.
export const COMPACT_DEPTHS = [
  { value: '0', label: 'every task' },
  { value: '1', label: 'top level' },
  { value: '2', label: 'level 2' },
  { value: '3', label: 'level 3' },
]
// how many levels items may nest below a top task
export const MAX_DEPTHS = [2, 3, 4, 5, 6, 8].map(n => ({ value: String(n), label: `${n} levels` }))
export const ASK_AT = [50, 70, 80, 90, 95]

// The settings the view can change, and the value each takes.
export type Setting =
  | { key: 'autoCompact' | 'autoClose' | 'showDone' | 'autoResume'; value: boolean }
  // the item statuses the view's task tree leaves out
  | { key: 'hidden'; value: string[] }
  | { key: 'compactDepth' | 'maxDepth' | 'threshold' | 'weeklyThreshold'; value: number }
  | { key: 'noteKind'; value: NoteKind }

export type Hello = { v: number; session: string; pluginVersion: string; cwd: string }
export type HelloReply = { v: number; extensionVersion: string }

// `taken`: how many of the view's clicks the plugin had applied when it read this pane (counted as
// the actions long poll counts them); absent from plugins before 0.53.2
export type StateMessage = { v: number; session: string; seq: number; pane: PaneState; taken?: number }

export type ActivityKind = 'prompt' | 'turn' | 'press' | 'focus'
export type Activity = { v: number; session: string; at: number; kind: ActivityKind }

export type Bye = { v: number; session: string }

// A sibling session opened in a new Claude Code tab of this window, its prompt box filled in with
// `prompt` (op handoff). `opened` false: Claude Code is missing or refused; the plugin then tries
// the vscode:// link. Extensions before 0.57 answer 404.
export type OpenMessage = { v: number; session: string; prompt: string }
export type OpenReply = { v: number; opened: boolean; error?: string }

export type BarButton = 'sync' | 'summarize' | 'proceed' | 'handoff' | 'finalize' | 'delete'
export type FoldSection = 'tasks' | 'decisions'
export type FoldMode = 'expand' | 'collapse' | 'open'

// What a click in the view asks the plugin to do. The plugin is the only writer of state; it
// answers each with a new /state.
// uid: the item the view drew, since another one can have its id by now; absent from extensions before 0.63 (removeNote: 0.62)
export type Action =
  | { type: 'answer'; id: string; uid?: number; text: string }
  | { type: 'comment'; id: string; uid?: number; text: string }
  | { type: 'run' | 'done' | 'drop'; id: string; uid?: number }
  // fold: its children shown or not; expand: its details shown or not; `on` says which way
  | { type: 'fold' | 'expand'; id: string; uid?: number; on: boolean }
  | { type: 'foldAll'; section: FoldSection; mode: FoldMode }
  // a card of the pane shut or open
  | { type: 'shut'; section: string; on: boolean }
  | { type: 'addTask'; text: string }
  | { type: 'addNote'; text: string; kind?: NoteKind }
  | { type: 'removeNote'; id: string; uid?: number }
  // puts "<id> (<title>) " into the prompt box, as pressing an id does in the plugin's pane
  | { type: 'ref'; id: string; uid?: number }
  | { type: 'bar'; name: BarButton }
  | { type: 'compact' }
  | ({ type: 'setting' } & Setting)
  // uids: the items of the request as the view drew it, since more can be staged by now; absent from extensions before 0.62
  | { type: 'confirmDelete'; uids?: number[] }
  | { type: 'keepDelete' }
  // items offered as GitHub issues (Tasks.pendingIssues): one ticked or not, the ticked ones filed on
  // the repository the pane showed, or none
  | { type: 'tickIssue'; uid: number; on: boolean }
  | { type: 'fileIssues'; repo: string }
  | { type: 'keepIssues' }
  // hosts without auto-compact: the reminder banner put away
  | { type: 'dismissCompact' }
  // hosts without usage readings (Antigravity): lean mode, and a pause that resumes at a time
  | { type: 'lean'; on: boolean }
  | { type: 'pause'; at: number }
  | { type: 'resume' | 'clearResume' }
  // MCP servers (hosts with mcpControl): one switched on or off now; all of them off now; the
  // servers held at each session's start, and the ones that start on anyway
  | { type: 'mcp'; server: string; on: boolean }
  | { type: 'mcpAllOff' }
  | { type: 'mcpOffAtStart'; on: boolean }
  | { type: 'mcpStartOn'; server: string; on: boolean }
  // enforcement: the machine's setting; and the main session let through until it ends, for the conversation the view showed
  | { type: 'enforcement'; on: boolean }
  | { type: 'unlock'; session: string }

// GET /actions?session=<id>&after=<n> answers the actions after the n-th, and `next` to ask
// after next time. An empty list means the hold ran out; the plugin asks again.
export type ActionsReply = { v: number; next: number; actions: Action[] }

// <pid>.json beside each socket: which window it is.
export type WindowInfo = { v: number; pid: number; folders: string[]; extensionVersion: string }

// The extension as its marketplace knows it, and its package on the matching GitHub release.
export const EXTENSION_ID = 'beatlink.vscode-llm-manager'
export function vsix_url(version: string): string {
  return `https://github.com/BeatLink/vscode-llm-manager/releases/download/v${version}/vscode-llm-manager-${version}.vsix`
}

// Two versions of the pair belong together when their major and minor numbers match; a patch on
// one half alone is fine.
export function same_release(a: string, b: string): boolean {
  const mm = (v: string) => /^(\d+)\.(\d+)\./.exec(`${v}.`)?.slice(1, 3).join('.') ?? v
  return a === '' || b === '' || mm(a) === mm(b)
}

// Below zero when a is the older version, above when newer, zero when the same.
export function compare_versions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map(n => Number.parseInt(n, 10) || 0)
  const pb = b.split(/[.-]/).map(n => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

export function socket_name(pid: number): string {
  return `${pid}.sock`
}

export function info_name(pid: number): string {
  return `${pid}.json`
}

export function run_folder(runtimeDir: string | undefined, home: string): string {
  return runtimeDir !== undefined && runtimeDir !== '' ? `${runtimeDir}/${RUN_FOLDER}` : `${home}/.claude/${RUN_FOLDER}/run`
}

function inside(folder: string, path: string): boolean {
  const f = folder.endsWith('/') ? folder.slice(0, -1) : folder
  return path === f || path.startsWith(`${f}/`)
}

// The window a session belongs to. First the window whose extension host started this session's
// claude process (its pid among the process's ancestors): exact, even with one folder open in two
// windows. Else the window with the deepest workspace folder holding the session's working
// directory. Else none, and the plugin keeps its own pane.
export function pick_window(windows: readonly WindowInfo[], ancestors: readonly number[], cwd: string): WindowInfo | undefined {
  for (const pid of ancestors) {
    const hit = windows.find(w => w.pid === pid)
    if (hit !== undefined) return hit
  }

  let best: WindowInfo | undefined
  let depth = -1
  for (const w of windows) {
    for (const f of w.folders) {
      if (inside(f, cwd) && f.length > depth) {
        best = w
        depth = f.length
      }
    }
  }
  return best
}

export function is_window_info(x: unknown): x is WindowInfo {
  if (typeof x !== 'object' || x === null) return false
  const w = x as Record<string, unknown>
  return (
    typeof w.v === 'number' &&
    typeof w.pid === 'number' &&
    Array.isArray(w.folders) &&
    w.folders.every(f => typeof f === 'string') &&
    typeof w.extensionVersion === 'string'
  )
}
