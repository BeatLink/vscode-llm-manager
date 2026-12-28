import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  ANTIGRAVITY_HOST,
  agent_started,
  LEAN_MODE_INSTRUCTION,
  settle_cleanup,
  is_push,
  is_release,
  release_repo,
  emptySaved,
  restored_pane_message,
  save_session,
  steps_of,
  subagent_brief,
  track,
  with_tasks,
  removed_worktree,
} from '../../plugin/core/index.ts'
import type { Change, Fact, Step } from '../../plugin/core/index.ts'
import { run_command } from '../server/host.ts'
import { FileStore } from '../server/file-store.ts'
import { open_pane } from '../server/open-pane.ts'

type HookInput = {
  hookEventName?: string
  conversationId?: string
  workspacePaths?: string[]
  cwd?: string
  error?: string
  toolCall?: {
    id?: string
    name?: string
    args?: Record<string, unknown>
  }
}

function getDataDir(): string {
  return process.env.PLUGIN_DATA || join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'vscode-llm-manager')
}

function factsOf(steps: Step[], home: string): Fact[] {
  return steps.map((step): Fact => {
    try {
      if (step.git >= 0 && step.w.includes('worktree') && step.w.includes('remove')) {
        const path = removed_worktree(step, home)
        return path === '' ? {} : { exists: existsSync(`${path}/.git`) }
      }

      // a push or a release: which repository, which commit, and whether CI runs there at all
      if (is_push(step) || is_release(step)) {
        const sh = (cmd: string, args: string[], cwd?: string) =>
          execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], ...(cwd === undefined ? {} : { cwd }), timeout: 15_000 }).trim()
        const repo = (is_release(step) ? release_repo(step) : undefined) ?? sh('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], step.cwd)
        if (repo === '') return {}
        const workflows = Number(sh('gh', ['workflow', 'list', '--repo', repo, '--json', 'id', '-q', 'length'])) > 0
        const sha = is_push(step) ? sh('git', ['-C', step.cwd, 'rev-parse', 'HEAD']) : ''
        return { repo, workflows, ...(sha === '' ? {} : { sha }) }
      }

    } catch {
      // lookup failure leaves step without extra fact
    }
    return {}
  })
}

async function handle(input: HookInput): Promise<Record<string, unknown>> {
  const store = new FileStore(getDataDir())
  const sessionId = input.conversationId
  const workspace = input.workspacePaths?.[0] ?? input.cwd
  const event = input.hookEventName
  const open = (id: string) =>
    open_pane(store, id, async (text, problem) => {
      console.error(`vscode-llm-manager: ${text}`)
      await store.pushNotice(id, text, problem)
    })

  if (sessionId) {
    await store.setActiveSession(sessionId, workspace)
  }

  if (event === 'SessionStart') {
    if (!sessionId) return {}
    const saved = await open(sessionId)
    const parts = [`[LLM Manager] Session ID: ${sessionId}`]
    if (saved && saved.tasks.items.length > 0) {
      parts.push('', restored_pane_message(saved.tasks))
    }
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: parts.join('\n'),
          },
        },
      ],
    }
  }

  if (event === 'PreInvocation') {
    if (!sessionId) return {}
    // opening the pane can add an update of its own
    const saved = await open(sessionId)
    const pending = await store.drainPending(sessionId)
    const parts: string[] = []
    if (pending.length > 0) {
      parts.push(`[LLM Manager] Updates made in the pane:\n${pending.join('\n')}`)
    }
    if (saved?.leanMode) {
      parts.push(`[LLM Manager] Lean mode is ON. ${LEAN_MODE_INSTRUCTION}`)
    }
    if (parts.length === 0) return {}
    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: parts.join('\n\n'),
          },
        },
      ],
    }
  }

  if (event === 'PreToolUse' && input.toolCall?.name === 'invoke_subagent') {
    if (!ANTIGRAVITY_HOST.capabilities.subagentBriefing || !sessionId) {
      return { decision: 'allow' }
    }
    const args = input.toolCall.args ?? {}
    const prompt = typeof args.Prompt === 'string' ? args.Prompt : undefined
    if (!prompt || prompt.includes('[Conversation pane]') || prompt.includes('[LLM Manager]')) {
      return { decision: 'allow' }
    }
    const saved = await open(sessionId)
    const tasks = saved?.tasks ?? emptySaved().tasks
    const started = agent_started(tasks)
    if (saved !== undefined && started !== tasks) await save_session(store.panes, sessionId, { ...saved, tasks: started, updatedAt: Date.now() })
    const brief = subagent_brief(tasks, ANTIGRAVITY_HOST)
    return {
      decision: 'allow',
      overwrite: {
        Prompt: `${brief}\n\n${prompt}`,
      },
    }
  }

  if (event === 'PostToolUse' && input.toolCall?.name === 'run_command') {
    if (!ANTIGRAVITY_HOST.capabilities.gitToolHooks || !sessionId) {
      return {}
    }
    const command = typeof input.toolCall.args?.CommandLine === 'string' ? input.toolCall.args.CommandLine : ''
    if (!/\b(git|gh)\b/.test(command)) {
      return {}
    }

    const cwd = input.cwd || workspace || '/'
    const home = homedir()
    const steps = steps_of(command, cwd, home)
    const facts = factsOf(steps, home)
    const hasFailed = typeof input.error === 'string' && input.error.length > 0
    const found = await open(sessionId)
    const existing = found ?? emptySaved()
    const after = track(existing.tasks, steps, '', facts, hasFailed)

    if (JSON.stringify(after) !== JSON.stringify(existing.tasks)) {
      await save_session(store.panes, sessionId, {
        ...with_tasks(existing, () => after, ANTIGRAVITY_HOST),
        updatedAt: Date.now(),
        ...(workspace ? { workspace } : {}),
      })
    }

    // the cleanup tasks that earlier versions added (plugin/core/cleanup.ts)
    const change: Change = async c => {
      const saved = await open(sessionId)
      const start = saved ?? emptySaved()
      let lines: string[] = []
      const next = with_tasks(start, s => {
        const done = c(s)
        lines = done.lines
        return done.state
      }, ANTIGRAVITY_HOST)
      if (next.tasks !== start.tasks) await save_session(store.panes, sessionId, { ...next, updatedAt: Date.now(), ...(workspace ? { workspace } : {}) })
      return lines
    }
    await settle_cleanup(run_command, (await open(sessionId))?.tasks.items ?? [], change)
    return {}
  }

  return {}
}

async function main(): Promise<void> {
  const raw = readFileSync(0, 'utf8').trim()
  const input = (raw ? JSON.parse(raw) : {}) as HookInput
  const output = await handle(input)
  process.stdout.write(JSON.stringify(output))
}

void main().catch(() => {
  // fail open per Antigravity hooks contract
  process.stdout.write('{}')
})
