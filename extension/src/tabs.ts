// Claude Code's private list of open conversation tabs: the first layer of choosing the view's
// conversation. Not an API: read only, its shape checked, and any surprise means "no answer" so
// the next layer decides. Each surprise is logged once.

import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'

import { tab_entries } from './select.ts'
import type { TabEntry } from './select.ts'

const KEY = 'Anthropic.claude-code'

type Db = { prepare(sql: string): { get(...args: unknown[]): unknown }; close(): void }
type DbCtor = new (path: string, options: { readOnly: boolean }) => Db

function sqlite(): DbCtor | undefined {
  try {
    // node:sqlite ships with Node 22.13+ (VS Code's extension host since 2025); older hosts skip this layer
    const req = createRequire(__filename)
    return (req('node:sqlite') as { DatabaseSync: DbCtor }).DatabaseSync
  } catch {
    return undefined
  }
}

export class TabList {
  private readonly file: string | undefined
  private readonly log: (line: string) => void
  private cache: { stamp: string; entries: TabEntry[] } | undefined
  private warned = new Set<string>()

  // `file`: the window's workspace state.vscdb (absent in a window with no folder)
  constructor(file: string | undefined, log: (line: string) => void) {
    this.file = file
    this.log = log
  }

  private warn(what: string): void {
    if (this.warned.has(what)) return
    this.warned.add(what)
    this.log(`Claude Code's tab list: ${what}; choosing the conversation by activity instead`)
  }

  entries(): TabEntry[] {
    const file = this.file
    if (file === undefined) return []

    let stamp: string
    try {
      const main = fs.statSync(file)
      const wal = fs.statSync(`${file}-wal`, { throwIfNoEntry: false })
      stamp = `${main.mtimeMs}:${main.size}:${wal?.mtimeMs ?? 0}:${wal?.size ?? 0}`
    } catch {
      this.warn('no workspace state file')
      return []
    }
    if (this.cache?.stamp === stamp) return this.cache.entries

    const Database = sqlite()
    if (Database === undefined) {
      this.warn('this VS Code has no node:sqlite')
      return []
    }

    // VS Code holds the database locked while it runs, so the read is of a private copy (with its
    // write-ahead log, if any), as the delete script does
    let entries: TabEntry[] = []
    let db: Db | undefined
    let copy: string | undefined
    try {
      copy = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-manager-tabs-'))
      const local = path.join(copy, 'state.vscdb')
      fs.copyFileSync(file, local)
      if (fs.existsSync(`${file}-wal`)) fs.copyFileSync(`${file}-wal`, `${local}-wal`)
      // the copy is ours to open as SQLite likes (a write-ahead log needs a writable folder)
      db = new Database(local, { readOnly: false })
      const row = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get(KEY) as { value?: unknown } | undefined
      if (row === undefined) {
        entries = []
      } else {
        const text = typeof row.value === 'string' ? row.value : Buffer.from(row.value as Uint8Array).toString('utf8')
        const got = tab_entries(JSON.parse(text))
        if (got === undefined) this.warn('its shape has changed')
        entries = got ?? []
      }
    } catch (e) {
      this.warn(`could not be read (${(e as Error).message})`)
      entries = []
    } finally {
      try {
        db?.close()
      } catch {
        // closing a read-only handle
      }
      if (copy !== undefined) fs.rmSync(copy, { recursive: true, force: true })
    }

    this.cache = { stamp, entries }
    return entries
  }
}
