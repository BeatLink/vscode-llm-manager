import { expect, mock, test } from 'claude-code/testing'
import {
  DEFAULT_COMPACT_DEPTH,
  PRE_COMPACT_SAVE_TOKENS,
  TASK_BOUNDARY_MIN_TOKENS,
  closed_at,
} from '../core/index.ts'
import type { Item } from '../core/types.ts'

const PANE = { plugin: 'vscode-llm-manager', component: 'Pane', props: {}, requestId: 'conversation-pane' } as const

function quiet(on: any, id = 'compact-session') {
  on('session.id', () => ({ value: id }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.surfaces', () => ({ value: ['vscode'] }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_: unknown, e: { argv: string[] }) => ({
    value: { exitCode: 0, stdout: e.argv.join(' ').includes('$HOME') ? '/home/u' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }) as never)
  on('fs.exists', () => ({ value: false }))
  on('fs.list', () => ({ value: [] }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.rename', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 0, mtimeMs: 1, isLink: false, version: 1 } }))
  on('turn.complete', () => ({ text: 'ok' }) as never)
  on('session.measure', () => ({ changed: ['context'] }) as never)
}

const run = async ($: any, ops: unknown[]): Promise<string> =>
  ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops } as never)) as { text?: string }).text ?? ''

const item = (id: string, parent: string | null, status: Item['status']): Item => ({
  id,
  parent,
  kind: 'task',
  title: id,
  description: '',
  status,
  note: '',
  options: [],
})

test('closed_at matches tasks at or above depth (depth=2 catches Level 1 & Level 2 atomic tasks, ignores Level 3)', () => {
  expect(DEFAULT_COMPACT_DEPTH).toBe(2)
  const before = [item('T.1', null, 'active'), item('T.1.1', 'T.1', 'active'), item('T.1.1.1', 'T.1.1', 'active')]

  const level3Closed = [item('T.1', null, 'active'), item('T.1.1', 'T.1', 'active'), item('T.1.1.1', 'T.1.1', 'done')]
  expect(closed_at(before, level3Closed, 2)).toEqual([])
  expect(closed_at(before, level3Closed, 0).map(i => i.id)).toEqual(['T.1.1.1'])

  const level2Closed = [item('T.1', null, 'active'), item('T.1.1', 'T.1', 'done'), item('T.1.1.1', 'T.1.1', 'done')]
  expect(closed_at(level3Closed, level2Closed, 2).map(i => i.id)).toEqual(['T.1.1'])
  expect(closed_at(level3Closed, level2Closed, 1)).toEqual([])

  const level1Closed = [item('T.1', null, 'done'), item('T.1.1', 'T.1', 'done'), item('T.1.1.1', 'T.1.1', 'done')]
  expect(closed_at(level2Closed, level1Closed, 2).map(i => i.id)).toEqual(['T.1'])
})

test('Task-Boundary /compact runs via $.command.run on Level-2 atomic task close at >=60k and skips below 60k', async ($, on) => {
  quiet(on, 'task-boundary')
  mock.store(on)
  const clock = mock.clock(on)
  const commands: Array<{ command: string; args?: string }> = []
  const legacyCompacts: unknown[] = []
  on('command.run', { command: 'compact' }, (_: unknown, e: { command: string; args?: string }) => (commands.push(e), { text: 'compacted' }) as never)
  on('session.compact', (_: unknown, e: unknown) => (legacyCompacts.push(e), { skip: 'test' }) as never)

  const pane = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await pane.press({ key: 'auto-compact' })
  await pane.unmount()

  await run($, [
    { op: 'add', title: 'Epic', status: 'active' },
    { op: 'add', parent: 'T.1', title: 'Atomic task 1', status: 'active' },
    { op: 'add', parent: 'T.1', title: 'Atomic task 2', status: 'open' },
  ])

  // Context below 60k -> closing Level-2 atomic task T.1.1 skips compaction
  await $.session.measure({ context: { window: 180_000, tokens: TASK_BOUNDARY_MIN_TOKENS - 5_000 }, rateLimits: [], changed: ['context'] } as never)
  await run($, [{ op: 'update', id: 'T.1.1', status: 'done' }])
  await $.turn.complete({ reason: 'answer', answer: 'ok' } as never)
  await clock.advance(1)
  expect(commands).toHaveLength(0)
  expect(legacyCompacts).toHaveLength(0)

  // Context at/above 60k -> closing Level-2 atomic task T.1.2 triggers /compact via $.command.run (not $.session.compact)
  await $.session.measure({ context: { window: 180_000, tokens: TASK_BOUNDARY_MIN_TOKENS + 12_000 }, rateLimits: [], changed: ['context'] } as never)
  await run($, [{ op: 'update', id: 'T.1.2', status: 'done' }])
  await $.turn.complete({ reason: 'answer', answer: 'ok' } as never)
  await clock.advance(1)
  expect(commands).toHaveLength(1)
  expect(commands[0]?.args).toMatch(/A task just finished/)
  expect(legacyCompacts).toHaveLength(0)

  // Compact button also uses $.command.run when available (fixes #22 headless VS Code error)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'compact-now' })
  await ui.unmount()
  expect(commands).toHaveLength(2)
  expect(commands[1]?.args).toMatch(/The person asked to compact/)
  expect(legacyCompacts).toHaveLength(0)
})

test('crossing 150k triggers one pre-compaction pane-save turn, then compacts after the save turn and resets on session.compact', async ($, on) => {
  quiet(on, 'pre-save-150k')
  mock.store(on)
  const clock = mock.clock(on)
  const submitted: string[] = []
  const commands: Array<{ command: string; args?: string }> = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (submitted.push(e.text), { text: e.text }) as never)
  on('command.run', { command: 'compact' }, (_: unknown, e: { command: string; args?: string }) => (commands.push(e), { text: 'compacted' }) as never)
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'hi', toolUses: [] }] }) as never)

  const pane = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await pane.press({ key: 'auto-compact' })
  await pane.unmount()

  await run($, [{ op: 'add', title: 'Long task', status: 'active' }])

  // Turn N hits 150k -> submits save prompt at turn end, does NOT compact yet
  await $.session.measure({ context: { window: 180_000, tokens: PRE_COMPACT_SAVE_TOKENS + 5_000 }, rateLimits: [], changed: ['context'] } as never)
  await $.turn.complete({ reason: 'answer', answer: 'ok' } as never)
  await clock.advance(1)
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toMatch(/approaching the compaction ceiling/i)
  expect(commands).toHaveLength(0)

  // Save turn completes -> runs /compact via $.command.run (and does not submit another save turn)
  await $.turn.complete({ reason: 'answer', answer: 'saved' } as never)
  await clock.advance(1)
  expect(submitted).toHaveLength(1)
  expect(commands).toHaveLength(1)
  expect(commands[0]?.args).toMatch(/approached the compaction ceiling/i)

  // Another turn before compaction completes does not re-trigger save prompt
  await $.turn.complete({ reason: 'answer', answer: 'still waiting' } as never)
  await clock.advance(1)
  expect(submitted).toHaveLength(1)
  expect(commands).toHaveLength(1)

  // Compaction completes -> state resets so a future 150k crossing triggers a fresh cycle
  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never)
  await $.session.measure({ context: { window: 180_000, tokens: PRE_COMPACT_SAVE_TOKENS + 1_000 }, rateLimits: [], changed: ['context'] } as never)
  await $.turn.complete({ reason: 'answer', answer: 'ok' } as never)
  await clock.advance(1)
  expect(submitted).toHaveLength(2)
})
