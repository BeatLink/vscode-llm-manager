// The pane for Antigravity: the same saved pane, ops and clicks as the Claude Code plugin, kept in a
// file under the plugin's data folder. Clicks go through core's pane_act, so both hosts answer them
// alike; what Antigravity can't do from here (send a message, fill the prompt) goes back to the page.

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  ANTIGRAVITY_HOST,
  apply,
  delete_session,
  file_issues,
  mark_filed,
  run_file,
  run_import,
  settle_cleanup,
  emptySaved,
  import_sessions,
  list_session_ids,
  load_session,
  to_lists,
  pane_act,
  pane_text,
  guide_lines,
  shown_notes,
  with_ids_now,
  save_session,
  with_tasks,
} from '../../plugin/core/index.ts'
import type { Applied, Effect, ImportOp, Op, RunCommand, Saved, Tasks } from '../../plugin/core/index.ts'
import type { Action, PaneState } from '../../plugin/core/protocol.ts'
import type { PaneStore } from './file-store.ts'
import { open_pane } from './open-pane.ts'

export const HOST = ANTIGRAVITY_HOST

export type SessionSummary = { id: string; label: string }

// What the page draws: the view's own message, as the VS Code extension sends it.
export type Snapshot = {
  sessionId: string
  sessions: SessionSummary[]
  pane: PaneState
  cwd: string
  home: string
}

// What the page carries out after a click: a message to send, or text for the next one.
export type PageEffect = { type: 'submit' | 'fill'; text: string } | { type: 'toast'; text: string }

// Antigravity keeps each conversation in one file named by its id
function transcript_of(home: string, sessionId: string): string {
  const file = join(home, '.gemini', 'antigravity', 'conversations', `${sessionId}.db`)
  return existsSync(file) ? file : ''
}

// runs gh for core/issues.ts
export const run_command: RunCommand = (argv, cwd) =>
  new Promise(done =>
    execFile(argv[0] ?? '', argv.slice(1), { timeout: 30_000, maxBuffer: 8 << 20, ...(cwd === undefined ? {} : { cwd }) }, (err, stdout, stderr) =>
      done({ exitCode: err === null ? 0 : typeof err.code === 'number' ? err.code : 1, stdout, stderr: stderr !== '' ? stderr : (err?.message ?? '') }),
    ),
  )

export type HostDeleter = (sessionId: string) => Promise<boolean>

// Antigravity's language server deletes a conversation when asked with its CSRF token.
export async function delete_antigravity_conversation(sessionId: string): Promise<boolean> {
  const env = typeof process === 'undefined' ? {} : process.env
  const addr = env.ANTIGRAVITY_LS_ADDRESS
  const csrf = env.ANTIGRAVITY_CSRF_TOKEN
  if (!addr || !csrf || sessionId === '' || sessionId === 'default') return false
  try {
    const res = await fetch(`http://${addr}/product.v1.ConversationService/DeleteConversation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': csrf },
      body: JSON.stringify({ conversationId: sessionId }),
    })
    return res.ok
  } catch {
    return false
  }
}

function label_of(saved: Saved, id: string): string {
  if (saved.title !== undefined && saved.title.trim() !== '') return saved.title
  const first = saved.tasks.items.find(i => i.parent === null)
  return first !== undefined ? first.title : id
}

export class PaneService {
  private readonly store: PaneStore
  private readonly deleteHostConversation: HostDeleter
  private readonly home: string
  private readonly run: RunCommand

  constructor(store: PaneStore, deleteHostConversation: HostDeleter = delete_antigravity_conversation, home = '', run: RunCommand = run_command) {
    this.store = store
    this.deleteHostConversation = deleteHostConversation
    this.home = home
    this.run = run
  }

  async session_id(explicit?: string): Promise<string> {
    if (explicit !== undefined && explicit.trim() !== '') return explicit.trim()
    const active = await this.store.getActiveSession()
    if (active?.sessionId) return active.sessionId
    const ids = await list_session_ids(this.store.panes)
    return ids[ids.length - 1] ?? 'default'
  }

  // What the person is told about a saved pane: at the next click, and to the agent in its next answer
  private notices: string[] = []

  private report_to(sessionId: string): (text: string) => Promise<void> {
    return async text => {
      console.error(`vscode-llm-manager: ${text}`)
      if (this.notices.includes(text)) return
      this.notices.push(text)
      await this.store.pushPending(sessionId, text)
    }
  }

  private take_notices(): PageEffect[] {
    return this.notices.splice(0).map(text => ({ type: 'toast', text }))
  }

  private async found(sessionId: string): Promise<Saved | undefined> {
    return open_pane(this.store, sessionId, this.report_to(sessionId))
  }

  // Copies the panes an earlier version kept in the store into files
  async import_earlier(): Promise<void> {
    const done = await import_sessions(this.store.panes, this.store)
    if (done.refused.length > 0) console.error(`vscode-llm-manager: not panes: ${done.refused.join(', ')}`)
    if (done.failed.length > 0) {
      const text = `${done.failed.length} panes saved by an earlier version could not be copied; they stay in the store. The first: ${done.failed[0]}`
      console.error(`vscode-llm-manager: ${text}`)
      this.notices.push(text)
    }
  }

  // the saved pane, with today's ids and every setting filled in
  async load(sessionId: string): Promise<Saved> {
    const found = await this.found(sessionId)
    if (found === undefined) return { ...emptySaved(), autoCompact: false }
    return {
      ...emptySaved(),
      ...found,
      folded: found.folded ?? [],
      shutSections: found.shutSections ?? [],
      autoClose: found.autoClose ?? true,
      autoCompact: found.autoCompact ?? false,
      compactDepth: found.compactDepth ?? 1,
      compactDue: found.compactDue ?? false,
      leanMode: found.leanMode ?? false,
      resumeAt: found.resumeAt ?? 0,
      noteKind: found.noteKind ?? 'note',
    }
  }

  async sessions(): Promise<SessionSummary[]> {
    const out: SessionSummary[] = []
    for (const id of [...(await list_session_ids(this.store.panes))].reverse()) {
      const saved = await load_session(this.store.panes, id, this.report_to(id)).catch((error: unknown) => void console.error(`vscode-llm-manager: ${String(error)}`))
      if (saved) out.push({ id, label: label_of(saved, id) })
    }
    return out
  }

  async snapshot(explicit?: string): Promise<Snapshot> {
    const sessionId = await this.session_id(explicit)
    const saved = await this.load(sessionId)
    const active = await this.store.getActiveSession()
    const sessions = await this.sessions()
    return {
      sessionId,
      sessions: sessions.some(s => s.id === sessionId) ? sessions : [{ id: sessionId, label: label_of(saved, sessionId) }, ...sessions],
      pane: {
        ...saved,
        // the view draws the notes from a list
        tasks: to_lists(saved.tasks),
        usage: [],
        context: { window: 0 },
        session: { id: sessionId, transcript: transcript_of(this.home, sessionId), peerName: '', peerAddress: '' },
        host: { id: HOST.id, agent: HOST.agentName, capabilities: HOST.capabilities },
      },
      cwd: active?.sessionId === sessionId ? (active.workspace ?? saved.workspace ?? '') : (saved.workspace ?? ''),
      home: this.home,
    }
  }

  // The tasks tool: ops from the agent, answered with what changed, the pane updates the person made
  // since its last call, and the outline.
  // the guide leaves each session has been shown
  private guidesSeen = new Map<string, Set<string>>()

  async tasks(ops: Op[], explicit?: string, ask: { guide?: unknown; read?: unknown } = {}): Promise<{ text: string; snapshot: Snapshot }> {
    const sessionId = await this.session_id(explicit)
    // the issue ops ask GitHub, so they run after the call's other ops
    const rest = ops.filter(o => o.op !== 'file' && o.op !== 'import')
    const current = await this.load(sessionId)
    let applied: Applied | undefined
    let next = with_tasks(
      current,
      s => {
        applied = apply(s, rest, HOST.defaultAuthor)
        return applied.state
      },
      HOST,
    )
    const { lines, written, now } = applied!
    if (ops.length > 0) {
      await save_session(this.store.panes, sessionId, { ...next, updatedAt: Date.now() })
    }
    for (const op of ops) {
      if (op.op === 'import') lines.push(...(await this.import_issue(sessionId, with_ids_now(op, now))))
      if (op.op === 'file') lines.push(...(await run_file(this.run, await this.cwd(sessionId), with_ids_now(op, now), c => this.change_with(sessionId, c))))
    }
    if (rest.length < ops.length) next = await this.load(sessionId)
    const pending = await this.store.drainPending(sessionId)
    if (!this.guidesSeen.has(sessionId)) this.guidesSeen.set(sessionId, new Set())
    const guide = guide_lines(ops, ask.guide, this.guidesSeen.get(sessionId) as Set<string>)
    const shown = shown_notes({ written, now }, ask.read)
    const text = [
      ...lines,
      ...(guide.length > 0 ? ['', ...guide] : []),
      ...(pending.length > 0 ? ['', 'Pane updates since your last call:', ...pending] : []),
      '',
      ...pane_text(next.tasks, shown),
    ].join('\n').trim()
    return { text, snapshot: await this.snapshot(sessionId) }
  }

  // A click in the page.
  async act(action: Action, explicit?: string): Promise<{ snapshot: Snapshot; effects: PageEffect[] }> {
    const sessionId = await this.session_id(explicit)
    const { saved, effects } = pane_act(await this.load(sessionId), action, HOST)
    const page: PageEffect[] = []
    let deleted = false

    for (const effect of effects as Effect[]) {
      switch (effect.type) {
        case 'submit':
        case 'fill':
          page.push({ type: effect.type, text: effect.text })
          break
        case 'tell':
          await this.store.pushPending(sessionId, effect.text)
          break
        case 'compact':
          page.push({ type: 'toast', text: 'Run /compact in the chat to compact this conversation.' })
          break
        case 'deleteConversation':
          deleted = true
          break
      }
    }

    if (deleted) {
      await delete_session(this.store.panes, sessionId)
      await this.store.clearPending(sessionId)
      await this.store.clearActiveSessionIf(sessionId)
      const gone = await this.deleteHostConversation(sessionId)
      page.push({ type: 'toast', text: gone ? 'Deleted the conversation.' : 'Removed its pane; delete the conversation in Antigravity.' })
      return { snapshot: await this.snapshot(), effects: [...page, ...this.take_notices()] }
    }

    await save_session(this.store.panes, sessionId, { ...saved, updatedAt: Date.now() })
    for (const effect of effects) {
      if (effect.type === 'fileIssues') {
        const said = await file_issues(this.run, effect.repo, effect.drafts, async (uid, ref) => {
          await this.change_with(sessionId, s => ({ state: mark_filed(s, uid, ref), lines: [] }))
        })
        page.push({ type: 'submit', text: said })
      } else if (effect.type === 'importIssue') {
        const lines = await this.import_issue(sessionId, { op: 'import', issue: effect.issue, parent: '' })
        const id = lines[0]?.match(/^added (\S+)/)?.[1]
        page.push(
          id === undefined
            ? { type: 'toast', text: lines.join('; ') }
            : { type: 'submit', text: [`${id}: new task imported from a GitHub issue in the conversation pane.`, ...lines.slice(1)].join('\n') },
        )
      }
    }
    return { snapshot: await this.snapshot(sessionId), effects: [...page, ...this.take_notices()] }
  }

  // where the conversation works: its workspace, for gh
  private async cwd(sessionId: string): Promise<string> {
    const active = await this.store.getActiveSession()
    return (active?.sessionId === sessionId ? active.workspace : undefined) ?? (await this.load(sessionId)).workspace ?? ''
  }

  // A change to the saved tree that also answers lines
  private async change_with(sessionId: string, change: (s: Tasks) => { state: Tasks; lines: string[] }): Promise<string[]> {
    let lines: string[] = []
    const next = with_tasks(
      await this.load(sessionId),
      s => {
        const done = change(s)
        lines = done.lines
        return done.state
      },
      HOST,
    )
    await save_session(this.store.panes, sessionId, { ...next, updatedAt: Date.now() })
    return lines
  }

  private async import_issue(sessionId: string, op: ImportOp): Promise<string[]> {
    return run_import(this.run, await this.cwd(sessionId), op, c => this.change_with(sessionId, c), (s, ops) => apply(s, ops, HOST.defaultAuthor))
  }

  // the cleanup tasks that something outside finished: a merge on GitHub, a command in a terminal
  async settle_cleanup(sessionId: string): Promise<void> {
    const told = await settle_cleanup(this.run, (await this.load(sessionId)).tasks.items, c => this.change_with(sessionId, c))
    for (const t of told) await this.store.pushPending(sessionId, t)
  }

  // After a change made outside a click (a PR's state, a git command), with what follows it.
  async change(sessionId: string, ops: Op[], told: string[] = []): Promise<void> {
    const current = await this.load(sessionId)
    const next = with_tasks(current, s => apply(s, ops, HOST.defaultAuthor).state, HOST)
    await save_session(this.store.panes, sessionId, { ...next, updatedAt: Date.now() })
    for (const t of told) await this.store.pushPending(sessionId, t)
  }
}

