// The extension's end of the bridge (docs/companion.md): HTTP on a Unix socket in a private
// folder, one per VS Code window, named after the extension host's pid. No VS Code imports, so the
// tests run it under plain Node.

import * as fs from 'node:fs'
import * as http from 'node:http'
import * as path from 'node:path'

import { POLL_HOLD_MS, PROTOCOL, info_name, socket_name } from '../../plugin/core/protocol.ts'
import type { Action, ActivityKind, PaneState, WindowInfo } from '../../plugin/core/protocol.ts'

export type Log = (line: string) => void

export type Session = {
  id: string
  cwd: string
  pluginVersion: string
  seq: number
  pane?: PaneState
  activity?: { at: number; kind: ActivityKind }
  // the actions not yet taken; `base` is how many were taken before them
  actions: Action[]
  base: number
  // actions the plugin has taken but not yet answered with a new pane, and since when: until that
  // pane comes, the view keeps showing the clicks over the older one (else they look undone)
  settling?: { count: number; since: number }
  // how many actions (counted from the first ever) have been sent to the plugin
  sent?: number
  waiters: Set<() => void>
  // when the plugin last asked for actions or said hello: a session that was killed says no bye, it only stops asking
  asked?: number
}

const BODY_LIMIT = 16 * 1024 * 1024
export const SETTLE_MS = 3000
// A session that has not asked for this long is taken for gone (a held ask is answered within 25 s)
export const GONE_MS = 90_000

// The clicks the view should still show over the pane it has: those not yet taken, and those taken
// but not yet answered by a new pane
export function unsettled(s: Session, now = Date.now()): number {
  const settling = s.settling !== undefined && now - s.settling.since < SETTLE_MS ? s.settling.count : 0
  return unsent(s) + settling
}

// the clicks the plugin has not been sent yet: those waiting on it (it takes them between steps)
export function unsent(s: Session): number {
  return Math.max(0, s.base + s.actions.length - Math.max(s.sent ?? 0, s.base))
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// The run folder is made 0700 and must be a real folder of ours: a symlink or someone else's folder
// is refused rather than used.
export function private_folder(folder: string): void {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const st = fs.lstatSync(folder)
  if (!st.isDirectory()) throw new Error(`${folder} is not a folder`)
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error(`${folder} belongs to another user`)
  if ((st.mode & 0o077) !== 0) fs.chmodSync(folder, 0o700)
}

function write_atomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

function unlink_quiet(file: string): void {
  try {
    fs.unlinkSync(file)
  } catch {
    // already gone
  }
}

export class BridgeServer {
  readonly sessions = new Map<string, Session>()
  onChange: (session: Session) => void = () => {}
  // opens a new Claude Code tab with its prompt box filled in (POST /open); none until the window sets it
  onOpen: ((prompt: string) => Promise<boolean>) | undefined

  private readonly folder: string
  private readonly pid: number
  private readonly version: string
  private readonly log: Log
  private readonly hold: number
  private server: http.Server | undefined
  private folders: string[] = []

  constructor(folder: string, pid: number, version: string, log: Log, hold = POLL_HOLD_MS) {
    this.folder = folder
    this.pid = pid
    this.version = version
    this.log = log
    this.hold = hold
  }

  get socket(): string {
    return path.join(this.folder, socket_name(this.pid))
  }

  private get info(): string {
    return path.join(this.folder, info_name(this.pid))
  }

  async start(folders: string[]): Promise<void> {
    // a Unix socket's path is limited to about 104 bytes (sun_path) on Linux and macOS
    if (Buffer.byteLength(this.socket) > 100) throw new Error(`the socket path is too long for a Unix socket: ${this.socket}`)
    private_folder(this.folder)
    this.sweep()
    unlink_quiet(this.socket)

    const server = http.createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.socket, () => {
        server.off('error', reject)
        resolve()
      })
    })
    fs.chmodSync(this.socket, 0o600)
    this.server = server
    this.setFolders(folders)
    this.log(`listening on ${this.socket}`)
  }

  setFolders(folders: string[]): void {
    this.folders = folders
    const info: WindowInfo = { v: PROTOCOL, pid: this.pid, folders, extensionVersion: this.version }
    write_atomic(this.info, `${JSON.stringify(info)}\n`)
  }

  // Sockets and window files left by windows that are gone.
  private sweep(): void {
    for (const name of fs.readdirSync(this.folder)) {
      const m = /^(\d+)\.(sock|json)$/.exec(name)
      if (m === null) continue
      const pid = Number(m[1])
      if (pid !== this.pid && !alive(pid)) {
        unlink_quiet(path.join(this.folder, name))
        this.log(`removed ${name}, left by a window that is gone`)
      }
    }
  }

  queue(sessionId: string, action: Action): boolean {
    const s = this.sessions.get(sessionId)
    if (s === undefined) return false
    s.actions.push(action)
    this.wake(s)
    this.onChange(s)
    return true
  }

  private wake(s: Session): void {
    for (const w of [...s.waiters]) w()
  }

  async stop(): Promise<void> {
    for (const s of this.sessions.values()) this.wake(s)
    const server = this.server
    this.server = undefined
    if (server !== undefined) {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
    unlink_quiet(this.socket)
    unlink_quiet(this.info)
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const reply = (status: number, body: unknown) => {
      if (res.writableEnded) return
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }

    try {
      const url = new URL(req.url ?? '/', 'http://vscode-llm-manager')
      if (req.method === 'GET' && url.pathname === '/actions') {
        await this.actions(res, url, reply)
        return
      }
      if (req.method !== 'POST') return reply(405, { error: 'method' })

      const body = await read_body(req)
      const msg = JSON.parse(body) as { v?: unknown; session?: unknown }
      if (msg.v !== PROTOCOL) return reply(409, { v: PROTOCOL, error: `protocol ${String(msg.v)}, this extension speaks ${PROTOCOL}` })
      if (typeof msg.session !== 'string' || msg.session === '') return reply(400, { error: 'session' })

      switch (url.pathname) {
        case '/hello':
          return reply(200, this.hello(msg as Record<string, unknown> & { session: string }))
        case '/state':
          return reply(...this.state(msg as Record<string, unknown> & { session: string }))
        case '/activity':
          return reply(...this.activity(msg as Record<string, unknown> & { session: string }))
        case '/bye':
          return reply(200, this.bye(msg.session))
        case '/open':
          return reply(...(await this.open(msg as Record<string, unknown> & { session: string })))
        default:
          return reply(404, { error: 'path' })
      }
    } catch (e) {
      this.log(`bad request ${req.method} ${req.url}: ${(e as Error).message}`)
      reply(400, { error: 'body' })
    }
  }

  private hello(msg: { session: string } & Record<string, unknown>): unknown {
    const old = this.sessions.get(msg.session)
    const s: Session = {
      id: msg.session,
      cwd: typeof msg.cwd === 'string' ? msg.cwd : '',
      pluginVersion: typeof msg.pluginVersion === 'string' ? msg.pluginVersion : '',
      seq: 0,
      actions: old?.actions ?? [],
      base: old?.base ?? 0,
      waiters: old?.waiters ?? new Set(),
      asked: Date.now(),
    }
    this.sessions.set(s.id, s)
    this.log(`hello: session ${s.id} in ${s.cwd} (plugin ${s.pluginVersion}${s.pluginVersion === this.version ? '' : `, extension ${this.version}`})`)
    this.onChange(s)
    return { v: PROTOCOL, extensionVersion: this.version }
  }

  private state(msg: { session: string } & Record<string, unknown>): [number, unknown] {
    const s = this.sessions.get(msg.session)
    if (s === undefined) return [404, { error: 'say hello first' }]
    const seq = typeof msg.seq === 'number' ? msg.seq : 0
    if (seq <= s.seq) return [200, { v: PROTOCOL, kept: false }]
    s.seq = seq
    s.pane = msg.pane as PaneState
    // a pane read before the plugin applied the latest clicks still has them laid over it in the view
    const left = typeof msg.taken === 'number' ? Math.max(0, (s.sent ?? 0) - msg.taken) : 0
    s.settling = left > 0 && s.settling !== undefined ? { count: Math.min(left, s.settling.count), since: s.settling.since } : undefined
    const items = s.pane?.tasks?.items?.length ?? 0
    const notes = s.pane?.tasks?.notes?.length ?? 0
    this.log(`state ${seq}: session ${s.id}, ${items} items, ${notes} notes`)
    this.onChange(s)
    return [200, { v: PROTOCOL, kept: true }]
  }

  private activity(msg: { session: string } & Record<string, unknown>): [number, unknown] {
    const s = this.sessions.get(msg.session)
    if (s === undefined) return [404, { error: 'say hello first' }]
    const at = typeof msg.at === 'number' ? msg.at : Date.now()
    const kind = msg.kind as ActivityKind
    s.activity = { at, kind }
    this.log(`activity: session ${s.id}, ${kind}`)
    this.onChange(s)
    return [200, { v: PROTOCOL }]
  }

  private async open(msg: { session: string } & Record<string, unknown>): Promise<[number, unknown]> {
    if (!this.sessions.has(msg.session)) return [404, { error: 'say hello first' }]
    if (typeof msg.prompt !== 'string') return [400, { error: 'prompt' }]
    if (this.onOpen === undefined) return [200, { v: PROTOCOL, opened: false, error: 'this window cannot open tabs' }]
    try {
      const opened = await this.onOpen(msg.prompt)
      this.log(`open: a sibling tab for session ${msg.session}${opened ? '' : ' could not open'}`)
      return [200, { v: PROTOCOL, opened }]
    } catch (e) {
      this.log(`open: failed for session ${msg.session}: ${(e as Error).message}`)
      return [200, { v: PROTOCOL, opened: false, error: (e as Error).message }]
    }
  }

  private bye(session: string): unknown {
    const s = this.sessions.get(session)
    if (s !== undefined) {
      this.sessions.delete(session)
      this.wake(s)
      this.log(`bye: session ${session}`)
      this.onChange(s)
    }
    return { v: PROTOCOL }
  }

  // A long poll: answers at once when actions after `after` wait, else holds until one comes, the
  // session says bye, or the hold runs out (an empty list; the plugin asks again).
  private async actions(res: http.ServerResponse, url: URL, reply: (status: number, body: unknown) => void): Promise<void> {
    const id = url.searchParams.get('session') ?? ''
    const after = Number(url.searchParams.get('after') ?? '0')
    const s = this.sessions.get(id)
    if (s === undefined) return reply(404, { error: 'say hello first' })
    s.asked = Date.now()

    const take = () => {
      // what the plugin has seen is taken; the rest goes now
      const seen = Math.max(0, Math.min(after - s.base, s.actions.length))
      s.actions.splice(0, seen)
      s.base += seen
      // what goes out now is taken by the plugin; it stays held in the view until a newer pane comes
      const fresh = s.base + s.actions.length - Math.max(s.sent ?? 0, s.base)
      if (fresh > 0) {
        s.sent = s.base + s.actions.length
        s.settling = { count: (s.settling?.count ?? 0) + fresh, since: Date.now() }
        this.onChange(s)
        // a click that changes nothing sends no new pane; it stops counting after a while
        setTimeout(() => this.onChange(s), SETTLE_MS + 50)
      }
      return { v: PROTOCOL, next: s.base + s.actions.length, actions: [...s.actions] }
    }

    if (after - s.base < s.actions.length) return reply(200, take())

    await new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer)
        s.waiters.delete(done)
        s.asked = Date.now()
        resolve()
      }
      const timer = setTimeout(done, this.hold)
      s.waiters.add(done)
      res.once('close', done)
    })
    if (res.destroyed) return
    reply(200, take())
  }
}

function read_body(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > BODY_LIMIT) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
