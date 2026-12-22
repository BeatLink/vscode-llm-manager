// The plugin's end of the bridge to the companion VS Code extension (docs/companion.md).
//
// It finds the socket of the VS Code window this session runs in, says hello, posts the pane and
// the person's activity, and asks GET /actions for the view's clicks. register.tsx drives it: it
// retries the connection, posts the pane after changes and loops on the actions. With no
// extension, each call is a cheap no-op.

import type { EngineInterface } from 'claude-code'

import {
  POLL_HOLD_MS,
  PROTOCOL,
  info_name,
  is_window_info,
  pick_window,
  run_folder,
  socket_name,
} from '../core/protocol.ts'
import type { Action, ActionsReply, ActivityKind, HelloReply, OpenReply, PaneState, WindowInfo } from '../core/protocol.ts'
import { dbg } from './debug.ts'

type Link = { socket: string; session: string; extensionVersion: string }

let link: Link | undefined
let ancestors: number[] | undefined
let connecting = false
let seq = 0
let after = 0
// how many of the view's clicks (counted as the extension counts them) the plugin has applied
let taken = 0

const URL = 'http://vscode-llm-manager'

// `timeoutMs`: give up after that long (a post the view never answers would hold every later one)
async function send($: EngineInterface, socket: string, method: string, path: string, body?: unknown, timeoutMs?: number): Promise<string | undefined> {
  try {
    const fetched = $.http.fetch(`${URL}${path}`, {
      method,
      socketPath: socket,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const r = timeoutMs === undefined ? await fetched : await Promise.race([fetched, $.clock.sleep(timeoutMs).then(() => undefined)])
    // the search for the window tries every socket it finds: its misses are not worth a line
    const quiet = path === '/hello'
    if (r === undefined) {
      if (!quiet) dbg($, 'link', `${method} ${path}: no answer in ${timeoutMs} ms`)
      return undefined
    }
    if (!r.ok && !quiet) dbg($, 'link', `${method} ${path.split('?')[0]}: HTTP ${r.status}`)
    return r.ok ? r.text : undefined
  } catch (e) {
    if (path !== '/hello') dbg($, 'link', `${method} ${path.split('?')[0]}: ${String(e)}`)
    return undefined
  }
}

function drop(): void {
  link = undefined
  after = 0
  taken = 0
}

// The clicks handed out by the last actions reply have all been applied
export function bridge_took(): void {
  taken = after
}

// What a pane read now has applied: read before the pane, so the pane holds at least these clicks
export function bridge_taken(): number {
  return taken
}

export function bridge_linked(): boolean {
  return link !== undefined
}

export function bridge_extension_version(): string {
  return link?.extensionVersion ?? ''
}

// This claude process and its parents, nearest first: the VS Code window's extension host is one of
// them when Claude Code's extension started the session.
async function ancestors_of($: EngineInterface): Promise<number[]> {
  if (ancestors !== undefined) return ancestors
  const out: number[] = []
  const env = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  let pid = Number(env.CLAUDE_PID ?? '')
  for (let i = 0; i < 12 && Number.isInteger(pid) && pid > 1; i++) {
    out.push(pid)
    const r = await $.process.run(['ps', '-o', 'ppid=', '-p', String(pid)], { timeoutMs: 5_000 }).catch(() => undefined)
    if (r === undefined || r.exitCode !== 0) break
    pid = Number(r.stdout.trim())
  }
  ancestors = out
  return out
}

async function windows_in($: EngineInterface, folder: string): Promise<WindowInfo[]> {
  const entries = await $.fs.list(folder).catch(() => [])
  const found: WindowInfo[] = []
  for (const entry of entries) {
    if (entry.kind !== 'file' || !/^\d+\.json$/.test(entry.name)) continue
    try {
      const info: unknown = JSON.parse(String(await $.fs.read(`${folder}/${entry.name}`)))
      if (is_window_info(info) && info.v === PROTOCOL && entry.name === info_name(info.pid)) found.push(info)
    } catch {
      // a window writing its file, or one gone; the next try reads it
    }
  }
  return found
}

let version: string | undefined
async function version_of($: EngineInterface): Promise<string> {
  if (version !== undefined) return version
  try {
    const manifest = JSON.parse(String(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`))) as { version?: string }
    version = manifest.version ?? ''
  } catch {
    version = ''
  }
  return version
}

// Finds this session's window and says hello; true when newly linked, and the caller then posts
// the pane and starts asking for actions.
export async function bridge_connect($: EngineInterface): Promise<boolean> {
  if (link !== undefined || connecting) return false
  connecting = true
  try {
    const home = (await $.env.get('HOME')) ?? ''
    const folder = run_folder(await $.env.get('XDG_RUNTIME_DIR'), home)
    const windows = await windows_in($, folder)
    if (windows.length === 0) return false

    const cwd = await $.session.cwd().catch(() => '')
    const win = pick_window(windows, await ancestors_of($), cwd)
    if (win === undefined) return false

    const socket = `${folder}/${socket_name(win.pid)}`
    const session = await $.session.id()
    const pluginVersion = await version_of($)
    const reply = await send($, socket, 'POST', '/hello', { v: PROTOCOL, session, pluginVersion, cwd })
    if (reply === undefined) return false
    const hello = JSON.parse(reply) as HelloReply
    if (hello.v !== PROTOCOL) return false

    link = { socket, session, extensionVersion: hello.extensionVersion }
    after = 0
    taken = 0
    $.ui.log(`vscode-llm-manager: connected to VS Code window ${win.pid} (extension ${hello.extensionVersion})`, { to: 'debug' })
    return true
  } catch {
    drop()
    return false
  } finally {
    connecting = false
  }
}

// A /clear keeps the process under a new session id: say goodbye for the old one and hello again.
async function current($: EngineInterface): Promise<Link | undefined> {
  if (link === undefined) return undefined
  const id = await $.session.id()
  if (id === link.session) return link
  await send($, link.socket, 'POST', '/bye', { v: PROTOCOL, session: link.session })
  drop()
  return undefined
}

// `took` is bridge_taken() read before the pane was: the extension keeps showing the view's later
// clicks over this pane until one that has taken them comes.
// Whether the view took it; a post that fails drops the link, which the retry makes again
export async function bridge_post_state($: EngineInterface, pane: PaneState, took: number): Promise<boolean> {
  const l = await current($)
  if (l === undefined) return false
  seq += 1
  const ok = await send($, l.socket, 'POST', '/state', { v: PROTOCOL, session: l.session, seq, pane, taken: took }, POST_TIMEOUT_MS)
  if (ok === undefined) drop()
  return ok !== undefined
}

const POST_TIMEOUT_MS = 10_000

// One long poll: the actions that came since the last answer (none when the hold ran out), or
// undefined once the link is gone.
export async function bridge_actions($: EngineInterface): Promise<Action[] | undefined> {
  const l = link
  if (l === undefined) return undefined
  // the view holds this for POLL_HOLD_MS when it has no clicks; one held far longer is lost
  const reply = await send($, l.socket, 'GET', `/actions?session=${encodeURIComponent(l.session)}&after=${after}`, undefined, POLL_HOLD_MS * 3)
  if (link !== l) return undefined
  if (reply === undefined) {
    drop()
    return undefined
  }
  try {
    const got = JSON.parse(reply) as ActionsReply
    after = got.next
    return got.actions
  } catch {
    drop()
    return undefined
  }
}

export function bridge_activity($: EngineInterface, kind: ActivityKind): void {
  void (async () => {
    const l = await current($)
    if (l === undefined) return
    const at = await $.clock.now()
    const ok = await send($, l.socket, 'POST', '/activity', { v: PROTOCOL, session: l.session, at, kind })
    if (ok === undefined) drop()
  })()
}

// Asks this session's VS Code window to open a new Claude Code tab with the prompt filled in; true
// once it did. False with no link, an extension without /open, or one that could not.
export async function bridge_open($: EngineInterface, prompt: string): Promise<boolean> {
  const l = await current($)
  if (l === undefined) return false
  const reply = await send($, l.socket, 'POST', '/open', { v: PROTOCOL, session: l.session, prompt }, POST_TIMEOUT_MS)
  if (reply === undefined) return false
  try {
    return (JSON.parse(reply) as OpenReply).opened === true
  } catch {
    return false
  }
}

export async function bridge_bye($: EngineInterface, session: string): Promise<void> {
  const l = link
  if (l === undefined || l.session !== session) return
  drop()
  await send($, l.socket, 'POST', '/bye', { v: PROTOCOL, session })
}
