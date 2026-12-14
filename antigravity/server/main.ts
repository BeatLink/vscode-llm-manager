// The Antigravity half: an MCP server whose `tasks` tool the agent keeps the tree with, and whose
// page (an MCP App, in Antigravity's side pane and global view) is the same view the VS Code
// extension shows. The page reads the pane with pane_state and sends each click to pane_act.

import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from '@modelcontextprotocol/ext-apps/server'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import { POLL_MS, TOOL_DESCRIPTION, build_tool_schema, is_closed, load_session, pr_status } from '../../plugin/core/index.ts'
import type { Op, PrView } from '../../plugin/core/index.ts'
import type { Action } from '../../plugin/core/protocol.ts'
import { FileStore } from './file-store.ts'
import type { PaneStore } from './file-store.ts'
import { HOST, PaneService } from './pane.ts'
import { zod_shape } from './schema.ts'

const run = promisify(execFile)
const APP_URI = 'ui://vscode-llm-manager/app.html'
const VERSION = '__VERSION__'

function args(argv: string[]): { dataDir: string; appHtml: string } {
  const here = dirname(fileURLToPath(import.meta.url))
  let dataDir = process.env.PLUGIN_DATA || join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'vscode-llm-manager')
  let appHtml = process.env.LLM_MANAGER_APP_HTML || resolve(here, 'app.html')
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (a === '--data-dir' && argv[i + 1] !== undefined) dataDir = argv[++i] ?? dataDir
    else if (a.startsWith('--data-dir=')) dataDir = a.slice('--data-dir='.length)
    else if (a === '--app-html' && argv[i + 1] !== undefined) appHtml = argv[++i] ?? appHtml
    else if (a.startsWith('--app-html=')) appHtml = a.slice('--app-html='.length)
  }
  return { dataDir, appHtml }
}

// The panes the older Conversation plugin kept come along, once, when this one has none yet.
function carry_over(dataDir: string): void {
  const mine = join(dataDir, 'store.json')
  const old = join(dirname(dataDir), 'conversation', 'store.json')
  if (existsSync(mine) || !existsSync(old)) return
  mkdirSync(dataDir, { recursive: true })
  copyFileSync(old, mine)
}

async function poll_prs(store: PaneStore, service: PaneService): Promise<void> {
  const active = await store.getActiveSession()
  if (!active?.sessionId) return
  const saved = await load_session(store, active.sessionId)
  if (saved === undefined) return
  for (const item of saved.tasks.items.filter(i => i.ref?.startsWith('pr:') === true && !is_closed(i.status))) {
    const [, repo, n] = item.ref?.match(/^pr:(.+)#(\d+)$/) ?? []
    if (repo === undefined || n === undefined) continue
    try {
      const { stdout } = await run('gh', ['pr', 'view', n, '--repo', repo, '--json', 'state,reviewDecision,statusCheckRollup'])
      const next = pr_status(JSON.parse(stdout) as PrView)
      if (next.status !== item.status || next.note !== item.note) {
        await service.change(active.sessionId, [{ op: 'update', id: item.id, ...next }], [`${item.id} (${item.title}) is now ${next.status}: ${next.note}.`])
      }
    } catch {
      // gh missing or the PR out of reach: the next round tries again
    }
  }
}

const ActionSchema = z.object({ type: z.string() }).passthrough()

async function main(): Promise<void> {
  const { dataDir, appHtml } = args(process.argv.slice(2))
  carry_over(dataDir)
  const store = new FileStore(dataDir)
  const service = new PaneService(store, undefined, homedir())
  const server = new McpServer({ name: 'vscode-llm-manager', version: VERSION })

  registerAppResource(server, 'LLM Manager', APP_URI, { description: 'The task tree, decisions, notes and session controls of this conversation.' }, async () => ({
    contents: [{ uri: APP_URI, mimeType: RESOURCE_MIME_TYPE, text: readFileSync(appHtml, 'utf8'), _meta: { ui: { prefersBorder: false } } }],
  }))

  registerAppTool(
    server,
    'tasks',
    {
      title: 'LLM Manager',
      description: TOOL_DESCRIPTION,
      inputSchema: zod_shape(build_tool_schema({ opsRequired: false, includeSessionId: true, author: HOST.defaultAuthor })),
      _meta: {
        ui: { resourceUri: APP_URI, visibility: ['model', 'app'] },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'LLM Manager' },
            { type: 'global', title: 'LLM Manager' },
          ],
        },
      },
    },
    async input => {
      const { text, snapshot } = await service.tasks((input.ops ?? []) as Op[], input.sessionId as string | undefined)
      return { content: [{ type: 'text', text: text || '(empty pane)' }], structuredContent: snapshot as unknown as Record<string, unknown> }
    },
  )

  registerAppTool(
    server,
    'pane_state',
    {
      title: 'Read the pane',
      description: "The page's read of the pane and the conversations it can show.",
      inputSchema: { sessionId: z.string().optional() },
      _meta: { ui: { visibility: ['app'] } },
    },
    async input => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: (await service.snapshot(input.sessionId)) as unknown as Record<string, unknown> }),
  )

  registerAppTool(
    server,
    'pane_act',
    {
      title: 'Act on the pane',
      description: 'A click in the page: a fold, a setting, an answer, a button.',
      inputSchema: { sessionId: z.string().optional(), action: ActionSchema },
      _meta: { ui: { visibility: ['app'] } },
    },
    async input => {
      const result = await service.act(input.action as unknown as Action, input.sessionId)
      return { content: [{ type: 'text', text: 'ok' }], structuredContent: result as unknown as Record<string, unknown> }
    },
  )

  if (HOST.capabilities.prPolling) {
    setInterval(() => void poll_prs(store, service), POLL_MS).unref()
  }

  await server.connect(new StdioServerTransport())
}

void main().catch(err => {
  process.stderr.write(`vscode-llm-manager server: ${err instanceof Error ? err.stack : String(err)}\n`)
  process.exit(1)
})
