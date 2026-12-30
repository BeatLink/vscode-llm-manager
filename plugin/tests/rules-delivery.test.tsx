import { expect, mock, test } from 'claude-code/testing'
import {
  DELIVERED_RULES_HEADER,
  first_line_task_id,
  format_delivered_rules,
  parse_start_work_output,
  task_repository,
  task_rule_sections,
  worktree_slug,
} from '../core/index.ts'

const START = { cwd: '/repo', surface: 'vscode', isInteractive: true } as never
const TOOL = 'mcp__vscode-llm-manager__tasks'
const run = async ($: any, ops: unknown[]): Promise<string> =>
  ((await $.tool.run({ tool: TOOL, ops } as never)) as { text?: string }).text ?? ''

test('pure helpers parse first-line task ids, start-work output, inherited repo/sections, and slugs', () => {
  expect(first_line_task_id('Task: T.2.1\nDo work')).toBe('T.2.1')
  expect(first_line_task_id('\nT.3: Fix bug\nDetails')).toBe('T.3')
  expect(first_line_task_id('No task id here\nTask: T.1')).toBeUndefined()

  expect(parse_start_work_output('WORKTREE=/repo/.claude/worktrees/t-1-fix\nBRANCH=worktree-t-1-fix\nSTATUS=created\n')).toEqual({
    worktree: '/repo/.claude/worktrees/t-1-fix',
    branch: 'worktree-t-1-fix',
    status: 'created',
  })

  const items = [
    { id: 'T.1', parent: null, repository: '/Storage/ProjA', ruleSections: ['code', 'tests'] },
    { id: 'T.1.1', parent: 'T.1' },
    { id: 'T.1.2', parent: 'T.1', repository: '/Storage/ProjB', ruleSections: ['docs'] },
  ]
  expect(task_repository(items, 'T.1.1')).toBe('/Storage/ProjA')
  expect(task_repository(items, 'T.1.2')).toBe('/Storage/ProjB')
  expect(task_rule_sections(items, 'T.1.1')).toEqual(['code', 'tests'])
  expect(task_rule_sections(items, 'T.1.2')).toEqual(['docs'])
  expect(worktree_slug('T.2.1', 'Fix Parser & Edge Cases!')).toBe('t-2-1-fix-parser-edge-cases')
  expect(format_delivered_rules('Rule 1')).toBe(`${DELIVERED_RULES_HEADER}\n\nRule 1`)
})

test('tasks carry repository/issue/ruleSections, deliver coordinator pack on repo change, and deliver agent rules + start-work worktree + rules-delivered mark', async ($, on) => {
  mock.store(on)
  mock.session(on)
  mock.clock(on)
  const writtenFiles: Record<string, string> = {}
  const spawnedPrompts: string[] = []
  const resolverCalls: string[][] = []
  let nextId = 0

  on('session.id', () => ({ value: 'rules-sess' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('config.list', () => ({ value: [{ key: 'vscode-llm-manager.enforcement', value: true }] }) as never)
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('fs.exists', (_: unknown, e: { path: string }) => ({
    value:
      e.path.endsWith('/.claude/agents/lander.md') ||
      e.path.endsWith('/.claude/scripts/land.py') ||
      e.path.endsWith('/.claude/scripts/agent_rules.py') ||
      e.path.endsWith('/.claude/scripts/start-work.py'),
  }))
  on('fs.list', () => ({ value: [] }))
  on('fs.write', (_: unknown, e: { path: string; data?: string; content?: string; text?: string }) => {
    writtenFiles[e.path] = String(e.data ?? e.content ?? e.text ?? '')
    return { value: undefined }
  })
  on('fs.rename', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 0, mtimeMs: 1, isLink: false, version: 1 } }))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const joined = e.argv.join(' ')
    if (joined.includes('$HOME')) return { value: { exitCode: 0, stdout: '/home/u', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
    if (joined.includes('agent_rules.py')) {
      resolverCalls.push(e.argv.slice(3))
      const [role, repo, ...sections] = e.argv.slice(3)
      return {
        value: {
          exitCode: 0,
          stdout: `Rules for ${role} on ${repo} [${sections.join(',')}]`,
          stderr: '',
          isStdoutTruncated: false,
          isStderrTruncated: false,
        },
      } as never
    }
    if (joined.includes('start-work.py')) {
      const [repo, slug] = e.argv.slice(3)
      return {
        value: {
          exitCode: 0,
          stdout: `WORKTREE=${repo}/.claude/worktrees/${slug}\nBRANCH=worktree-${slug}\nSTATUS=created\n`,
          stderr: '',
          isStdoutTruncated: false,
          isStderrTruncated: false,
        },
      } as never
    }
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  on('agent.spawn', (_: unknown, e: { prompt: string }) => {
    spawnedPrompts.push(e.prompt)
    return { agentId: `agent-${++nextId}`, model: 'claude-opus-5-6' } as never
  })

  await $.session.start(START)

  // Adding a top task with repository delivers the coordinator pack once
  const firstReply = await run($, [
    { op: 'add', title: 'Build feature', repository: '/Storage/App', issue: 'owner/app#29', ruleSections: ['code', 'tests'] },
    { op: 'add', parent: 'T.1', title: 'Implement parser' },
  ])
  expect(firstReply).toContain(DELIVERED_RULES_HEADER)
  expect(firstReply).toContain('Rules for coordinator on /Storage/App []')

  // Subsequent call on the same repository does NOT repeat the coordinator pack
  const secondReply = await run($, [{ op: 'update', id: 'T.1.1', status: 'active' }])
  expect(secondReply).not.toContain(DELIVERED_RULES_HEADER)

  // Enforcement on + role files present: spawn without first-line task id is refused
  const noId = (await $.agent.spawn({ subagentType: 'builder', prompt: 'Just fix it' } as never)) as { deny?: string }
  expect(noId.deny).toMatch(/first line/)

  // Builder spawn with first-line task id runs start-work.py, resolves inherited repo & sections, appends rules block, and writes rules-delivered mark
  const ok = (await $.agent.spawn({ subagentType: 'builder', prompt: 'Task: T.1.1\nImplement the parser cleanly.' } as never)) as { agentId?: string }
  expect(ok.agentId).toBe('agent-1')
  expect(resolverCalls).toContainEqual(['builder', '/Storage/App', 'code', 'tests'])
  expect(spawnedPrompts[0]).toContain('Worktree: /Storage/App/.claude/worktrees/t-1-1-implement-parser')
  expect(spawnedPrompts[0]).toContain(DELIVERED_RULES_HEADER)
  expect(spawnedPrompts[0]).toContain('Rules for builder on /Storage/App [code,tests]')
  expect(writtenFiles['/home/u/.claude/state/rules-delivered/rules-sess']).toBe('1\n')
})
