// The pane for Antigravity: the same saved pane, ops and clicks as the Claude Code plugin, kept in a
// file under the plugin's data folder. Clicks go through core's pane_act, so both hosts answer them
// alike; what Antigravity can't do from here (send a message, fill the prompt) goes back to the page.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  ANTIGRAVITY_HOST,
  apply,
  delete_session,
  emptySaved,
  list_session_ids,
  load_session,
  migrate_saved,
  pane_act,
  pane_text,
  guide_lines,
  shown_notes,
  save_session,
  with_tasks,
} from '../../plugin/core/index.ts'
import type { Effect, Op, Saved } from '../../plugin/core/index.ts'
import type { Action, PaneState } from '../../plugin/core/protocol.ts'
import type { PaneStore } from './file-store.ts'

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

  constructor(store: PaneStore, deleteHostConversation: HostDeleter = delete_antigravity_conversation, home = '') {
    this.store = store
    this.deleteHostConversation = deleteHostConversation
    this.home = home
  }

  async session_id(explicit?: string): Promise<string> {
    if (explicit !== undefined && explicit.trim() !== '') return explicit.trim()
    const active = await this.store.getActiveSession()
    if (active?.sessionId) return active.sessionId
    const ids = await list_session_ids(this.store)
    return ids[ids.length - 1] ?? 'default'
  }

  // the saved pane, with today's ids and every setting filled in
  async load(sessionId: string): Promise<Saved> {
    const found = await load_session(this.store, sessionId)
    if (found === undefined) return { ...emptySaved(), autoCompact: false }
    return migrate_saved({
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
    })
  }

  async sessions(): Promise<SessionSummary[]> {
    const out: SessionSummary[] = []
    for (const id of [...(await list_session_ids(this.store))].reverse()) {
      const saved = await load_session(this.store, id)
      if (saved !== undefined) out.push({ id, label: label_of(saved, id) })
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
    const current = await this.load(sessionId)
    let lines: string[] = []
    const next = with_tasks(
      current,
      s => {
        const applied = apply(s, ops, HOST.defaultAuthor)
        lines = applied.lines
        return applied.state
      },
      HOST,
    )
    if (ops.length > 0 || (await load_session(this.store, sessionId)) !== undefined) {
      await save_session(this.store, sessionId, { ...next, updatedAt: Date.now() })
    }
    const pending = await this.store.drainPending(sessionId)
    if (!this.guidesSeen.has(sessionId)) this.guidesSeen.set(sessionId, new Set())
    const guide = guide_lines(ops, ask.guide, this.guidesSeen.get(sessionId) as Set<string>)
    const shown = shown_notes(ops, lines, ask.read)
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
      await delete_session(this.store, sessionId)
      await this.store.clearPending(sessionId)
      await this.store.clearActiveSessionIf(sessionId)
      const gone = await this.deleteHostConversation(sessionId)
      page.push({ type: 'toast', text: gone ? 'Deleted the conversation.' : 'Removed its pane; delete the conversation in Antigravity.' })
      return { snapshot: await this.snapshot(), effects: page }
    }

    await save_session(this.store, sessionId, { ...saved, updatedAt: Date.now() })
    return { snapshot: await this.snapshot(sessionId), effects: page }
  }

  // After a change made outside a click (a PR's state, a git command), with what follows it.
  async change(sessionId: string, ops: Op[], told: string[] = []): Promise<void> {
    const current = await this.load(sessionId)
    const next = with_tasks(current, s => apply(s, ops, HOST.defaultAuthor).state, HOST)
    await save_session(this.store, sessionId, { ...next, updatedAt: Date.now() })
    for (const t of told) await this.store.pushPending(sessionId, t)
  }
}

