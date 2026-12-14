// A stand-in for Antigravity, to see and try the page in a browser: dist/preview.html holds the page
// in an iframe and answers its tool calls with the real PaneService over a store in memory, seeded
// with a sample conversation. ?theme=dark draws it dark; messages the page sends show below it.

import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge'

import type { Action } from '../../../plugin/core/protocol.ts'
import type { Op } from '../../../plugin/core/types.ts'
import type { ActiveSessionMeta, PaneStore } from '../../server/file-store.ts'
import { PaneService } from '../../server/pane.ts'
import sample from './sample.json'

class MemoryStore implements PaneStore {
  private data = new Map<string, unknown>()
  async get<T = unknown>(key: string): Promise<T | undefined> {
    return this.data.get(key) as T | undefined
  }
  async set(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value))
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key)
  }
  async setActiveSession(sessionId: string, workspace?: string): Promise<void> {
    await this.set('active:session', { sessionId, updatedAt: Date.now(), ...(workspace === undefined ? {} : { workspace }) })
  }
  async getActiveSession(): Promise<ActiveSessionMeta | undefined> {
    return this.get<ActiveSessionMeta>('active:session')
  }
  async clearActiveSessionIf(sessionId: string): Promise<void> {
    if ((await this.getActiveSession())?.sessionId === sessionId) await this.delete('active:session')
  }
  async pushPending(sessionId: string, text: string): Promise<void> {
    await this.set(`pending:${sessionId}`, [...((await this.get<string[]>(`pending:${sessionId}`)) ?? []), text])
  }
  async drainPending(sessionId: string): Promise<string[]> {
    const all = (await this.get<string[]>(`pending:${sessionId}`)) ?? []
    await this.delete(`pending:${sessionId}`)
    return all
  }
  async clearPending(sessionId: string): Promise<void> {
    await this.delete(`pending:${sessionId}`)
  }
}

function log(text: string): void {
  const li = document.createElement('li')
  li.textContent = text
  document.getElementById('log')?.prepend(li)
}

async function main(): Promise<void> {
  const params = new URLSearchParams(location.search)
  const dark = params.get('theme') === 'dark'
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'

  const store = new MemoryStore()
  const service = new PaneService(store, async () => true, '/home/you')
  await store.setActiveSession('skycast', '/home/you/skycast')
  const ops = ((sample as { ops?: Op[] }).ops ?? (sample as unknown as Op[])) as Op[]
  await service.tasks(ops, 'skycast')
  for (const id of (params.get('expand') ?? '').split(',').filter(x => x !== '')) {
    await service.act({ type: 'expand', id, on: true }, 'skycast')
  }
  await store.drainPending('skycast')

  const frame = document.getElementById('app') as HTMLIFrameElement
  const bridge = new AppBridge(null, { name: 'Preview host', version: '1' }, { serverTools: {}, message: { text: {} }, updateModelContext: { text: {} }, openLinks: {} })
  bridge.oncalltool = async params => {
    const args = (params.arguments ?? {}) as { sessionId?: string; ops?: Op[]; action?: Action }
    const out =
      params.name === 'pane_state'
        ? await service.snapshot(args.sessionId)
        : params.name === 'pane_act'
          ? await service.act(args.action as Action, args.sessionId)
          : (await service.tasks(args.ops ?? [], args.sessionId)).snapshot
    return { content: [{ type: 'text', text: 'ok' }], structuredContent: out as unknown as Record<string, unknown> }
  }
  bridge.onmessage = async p => {
    log(`message: ${p.content.map(c => (c.type === 'text' ? c.text : c.type)).join(' ')}`)
    return {}
  }
  bridge.onupdatemodelcontext = async p => {
    log(`context: ${(p.content ?? []).map(c => (c.type === 'text' ? c.text : c.type)).join(' ')}`)
    return {}
  }
  bridge.onopenlink = async p => {
    log(`open: ${p.url}`)
    return {}
  }
  bridge.setHostContext({ theme: dark ? 'dark' : 'light' })
  // listening before the page loads, so its first call isn't missed
  const win = frame.contentWindow as Window
  await bridge.connect(new PostMessageTransport(win, win))
  frame.src = 'app.html'
}

void main()
