import { expect, mock, test } from 'claude-code/testing'
import { oie_tokens, task_id_from_prompt } from '../core/subagents.ts'

function quiet(on: any, id = 'sub-session') {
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
  on('tool.call', (_: unknown, e: { tool: string }) => ({ result: {}, text: `ran ${e.tool}` }) as never)
  on('agent.report' as never, (_: unknown, e: { text?: string }) => ({ text: e?.text ?? '' }) as never)
}

const run = async ($: any, ops: unknown[]): Promise<string> =>
  ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops } as never)) as { text?: string }).text ?? ''

// ---------------------------------------------------------------- pure core helpers

test('oie_tokens computes exact Opus-input-equivalent weights across models and cache TTLs', () => {
  const opus = oie_tokens('claude-opus-5-6', { input: 100, cacheCreate5m: 100_000, cacheRead: 1_000_000, output: 10_000 })
  expect(opus.raw).toBe(1_110_100)
  // 100 + 125_000 + 100_000 + 50_000 = 275_100
  expect(opus.oie).toBe(275_100)

  const sonnet = oie_tokens('claude-sonnet-5-6', { cacheCreate5m: 100_000, cacheRead: 1_000_000, output: 10_000 })
  expect(sonnet.oie).toBe(Math.round(0.6 * 275_000))

  const haiku = oie_tokens('claude-haiku-5-5', { cacheCreate1h: 10_000, output: 2_000 })
  expect(haiku.oie).toBe(Math.round(0.2 * (20_000 + 10_000)))
})

test('task_id_from_prompt finds the task a prompt names in its first lines', () => {
  expect(task_id_from_prompt('Task: T.1.2\nRepository: /repo')).toBe('T.1.2')
  expect(task_id_from_prompt('[Conversation pane] info\n\nWork on T.3.4 now.')).toBe('T.3.4')
})

// ---------------------------------------------------------------- the run's note

test('an agent leaves a note under its task when it starts, rewritten with its tokens and report when it ends', async ($, on) => {
  quiet(on, 'note-test')
  mock.store(on)
  on('agent.spawn', () => ({ agentId: 'sub-1', model: 'claude-opus-5-6' }) as never)

  await run($, [{ op: 'add', title: 'Fix parser', status: 'active' }])
  await $.agent.spawn({ prompt: 'Task: T.1\nFix the parser.', subagentType: 'researcher' } as never)
  expect(await run($, [])).toMatch(/N\.1\.1 \[note \d+\] researcher · Opus · running/)

  // nothing is refused once it has handed back
  await $.tool.call({ tool: 'SubagentHandback', agentId: 'sub-1', message: 'Done' } as never)
  const sent = (await $.tool.call({ tool: 'SendMessage', to: 'sub-1', message: 'One more thing' } as never)) as { deny?: string }
  expect(sent.deny).toBeUndefined()

  await ($ as any).agent.report({
    agentId: 'sub-1',
    subagentType: 'researcher',
    model: 'claude-opus-5-6',
    status: 'completed',
    text: 'Committed abc1234.',
    usage: { input: 500, cacheCreate5m: 20_000, cacheRead: 200_000, output: 4_000 },
  })
  const after = ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops: [], read: ['N.1.1'] } as never)) as { text?: string }).text ?? ''
  expect(after).toMatch(/N\.1\.1 \[note \d+\] researcher · Opus · completed · 225k \(66k OIE\)/)
  expect(after).toMatch(/Agent: researcher \| Model: claude-opus-5-6 \| Status: completed/)
  expect(after).toMatch(/Committed abc1234\./)
})

test('agent.report falls back to $.agent.list() for model and tokens when the report omits them', async ($, on) => {
  quiet(on, 'list-fallback-test')
  mock.store(on)
  on('agent.spawn', () => ({ agentId: 'sub-sonnet-1', model: '' }) as never)
  on('agent.list' as never, () => ({ value: [{ agentId: 'sub-sonnet-1', model: 'claude-sonnet-5-6', tokens: 42_000 }] }) as never)

  await run($, [{ op: 'add', title: 'Micro fix', status: 'active' }])
  await $.agent.spawn({ prompt: 'Task: T.1\nSmall tweak.', subagentType: 'researcher' } as never)
  await ($ as any).agent.report({ agentId: 'sub-sonnet-1', status: 'completed', text: 'Done.' })

  const after = ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops: [], read: ['N.1.1'] } as never)) as { text?: string }).text ?? ''
  expect(after).toMatch(/N\.1\.1 \[note \d+\] researcher · Sonnet · completed · 42k/)
})
