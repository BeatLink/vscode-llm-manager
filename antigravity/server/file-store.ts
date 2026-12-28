import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { PaneFolder, Store } from '../../plugin/core/index.ts'
import { disk_files } from './disk-files.ts'

export type ActiveSessionMeta = {
  sessionId: string
  updatedAt: number
  workspace?: string
}

export const ACTIVE_SESSION_KEY = 'active:session'
export const PENDING_PREFIX = 'pending:'

// What the pane needs kept: the folder of the saved panes, which conversation is in front, and the
// updates the person made in the pane that the agent hasn't read yet. An earlier version kept the
// panes in here too, so its keys can be read as such.
export interface PaneStore extends Store {
  readonly panes: PaneFolder
  keys(): Promise<string[]>
  setActiveSession(sessionId: string, workspace?: string): Promise<void>
  getActiveSession(): Promise<ActiveSessionMeta | undefined>
  clearActiveSessionIf(sessionId: string): Promise<void>
  pushPending(sessionId: string, text: string): Promise<void>
  drainPending(sessionId: string): Promise<string[]>
  clearPending(sessionId: string): Promise<void>
}

export class FileStore implements PaneStore {
  readonly filePath: string
  readonly panes: PaneFolder

  constructor(dataDir: string, fileName = 'store.json') {
    this.filePath = join(dataDir, fileName)
    this.panes = { files: disk_files, root: dataDir }
  }

  private readAll(): Record<string, unknown> {
    let raw: string
    try {
      raw = readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
    try {
      const parsed = JSON.parse(raw) as unknown
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>
    } catch {
      // damaged: set aside below, since it can hold panes of an earlier version
    }
    const kept = `${this.filePath}.damaged-${Date.now()}`
    renameSync(this.filePath, kept)
    console.error(`vscode-llm-manager: the store is damaged; it is kept as ${kept}`)
    return {}
  }

  private writeAll(data: Record<string, unknown>): void {
    const dir = dirname(this.filePath)
    mkdirSync(dir, { recursive: true })
    const tmp = `${this.filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, this.filePath)
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    const data = this.readAll()
    return data[key] as T | undefined
  }

  async set(key: string, value: unknown): Promise<void> {
    const data = this.readAll()
    data[key] = value
    this.writeAll(data)
  }

  async delete(key: string): Promise<void> {
    const data = this.readAll()
    delete data[key]
    this.writeAll(data)
  }

  async keys(): Promise<string[]> {
    return Object.keys(this.readAll())
  }

  async setActiveSession(sessionId: string, workspace?: string): Promise<void> {
    const meta: ActiveSessionMeta = {
      sessionId,
      updatedAt: Date.now(),
      ...(workspace ? { workspace } : {}),
    }
    await this.set(ACTIVE_SESSION_KEY, meta)
  }

  async getActiveSession(): Promise<ActiveSessionMeta | undefined> {
    return this.get<ActiveSessionMeta>(ACTIVE_SESSION_KEY)
  }

  async clearActiveSessionIf(sessionId: string): Promise<void> {
    const active = await this.getActiveSession()
    if (active?.sessionId === sessionId) {
      await this.delete(ACTIVE_SESSION_KEY)
    }
  }

  async pushPending(sessionId: string, text: string): Promise<void> {
    const key = `${PENDING_PREFIX}${sessionId}`
    const existing = (await this.get<string[]>(key)) ?? []
    await this.set(key, [...existing, text])
  }

  async drainPending(sessionId: string): Promise<string[]> {
    const key = `${PENDING_PREFIX}${sessionId}`
    const existing = (await this.get<string[]>(key)) ?? []
    if (existing.length > 0) {
      await this.delete(key)
    }
    return existing
  }

  async clearPending(sessionId: string): Promise<void> {
    await this.delete(`${PENDING_PREFIX}${sessionId}`)
  }
}
