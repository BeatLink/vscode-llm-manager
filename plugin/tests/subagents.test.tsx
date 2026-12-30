import { expect, mock, test } from 'claude-code/testing'
import {
  MAX_SUBAGENT_TOOL_CALLS,
  checker_verdict,
  extract_out_of_scope,
  oie_tokens,
  task_id_from_prompt,
} from '../core/subagents.ts'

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

test('task_id_from_prompt, checker_verdict and extract_out_of_scope parse structured reports', () => {
  expect(task_id_from_prompt('Task: T.1.2\nRepository: /repo')).toBe('T.1.2')
  expect(task_id_from_prompt('[Conversation pane] info\n\nWork on T.3.4 now.')).toBe('T.3.4')
  expect(checker_verdict('Verdict: pass. All checks clean.')).toBe('pass')
  expect(checker_verdict('Verdict: fail\n\n**Findings**\n1. Broken null check')).toBe('fail')
  expect(checker_verdict('**Findings**\n1. Missing test coverage on edge case')).toBe('fail')
  expect(checker_verdict('**Findings**\nNone.')).toBe('pass')

  expect(extract_out_of_scope('**Out-of-scope discoveries**:\n- X-App src/a.ts:12 unused helper\n**Next**: done')).toBe('- X-App src/a.ts:12 unused helper')
  expect(extract_out_of_scope('**Out-of-scope discoveries**: none')).toBeUndefined()
})

// ---------------------------------------------------------------- SendMessage seal & resume refusal

test('completed subagents are sealed on SubagentHandback and agent.report: SendMessage and Agent resume are hard-refused', async ($, on) => {
  quiet(on, 'seal-test')
  mock.store(on)
  on('agent.spawn', () => ({ agentId: 'sub-builder-1', model: 'claude-opus-5-6' }) as never)

  await run($, [{ op: 'add', title: 'Fix parser', status: 'active' }])
  await $.agent.spawn({ prompt: 'Task: T.1\nFix the parser.', subagentType: 'builder' } as never)

  // running note created automatically under T.1
  const during = await run($, [])
  expect(during).toMatch(/N\.1\.1 \[note \d+\] builder · Opus · running/)

  // SubagentHandback immediately seals the subagent
  await $.tool.call({ tool: 'SubagentHandback', agentId: 'sub-builder-1', message: 'Done' } as never)

  // SendMessage to the sealed subagent is refused (both flat and nested input shapes, main or subagent)
  const denied = (await $.tool.call({ tool: 'SendMessage', to: 'sub-builder-1', message: 'Now fix round 2' } as never)) as { deny?: string }
  expect(denied.deny).toMatch(/Refused: subagent sub-builder-1 \(builder on T\.1\) already finished and is sealed/)

  const nestedDenied = (await $.tool.call({ tool: 'SendMessage', input: { recipient: 'sub-builder-1' }, agentId: 'other-sub' } as never)) as { deny?: string }
  expect(nestedDenied.deny).toMatch(/already finished and is sealed/)

  // Agent({ resume: sealedId }) is also refused
  const resumeDenied = (await $.agent.spawn({ prompt: 'Continue', subagentType: 'builder', resume: 'sub-builder-1' } as never)) as { deny?: string }
  expect(resumeDenied.deny).toMatch(/already finished and is sealed/)

  // SendMessage to an unrelated / peer target is NOT blocked
  const peer = (await $.tool.call({ tool: 'SendMessage', to: 'other-session-peer', message: 'status?' } as never)) as { deny?: string }
  expect(peer.deny).toBeUndefined()

  // agent.report updates the run note with cumulative raw + OIE tokens and report body
  await ($ as any).agent.report({
    agentId: 'sub-builder-1',
    subagentType: 'builder',
    model: 'claude-opus-5-6',
    status: 'completed',
    text: 'Committed abc1234.',
    usage: { input: 500, cacheCreate5m: 20_000, cacheRead: 200_000, output: 4_000 },
  })
  const after = ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops: [], read: ['N.1.1'] } as never)) as { text?: string }).text ?? ''
  expect(after).toMatch(/N\.1\.1 \[note \d+\] builder · Opus · completed · 225k \(66k OIE\)/)
  expect(after).toMatch(/Committed abc1234\./)
})

test('agent.report falls back to $.agent.list() for model and tokens when the report omits them', async ($, on) => {
  quiet(on, 'list-fallback-test')
  mock.store(on)
  on('agent.spawn', () => ({ agentId: 'sub-sonnet-1', model: '' }) as never)
  on('agent.list' as never, () => ({ value: [{ agentId: 'sub-sonnet-1', model: 'claude-sonnet-5-6', tokens: 42_000 }] }) as never)

  await run($, [{ op: 'add', title: 'Micro fix', status: 'active' }])
  await $.agent.spawn({ prompt: 'Task: T.1\nSmall tweak.', subagentType: 'builder' } as never)
  await ($ as any).agent.report({ agentId: 'sub-sonnet-1', status: 'completed', text: 'Done.' })

  const after = ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops: [], read: ['N.1.1'] } as never)) as { text?: string }).text ?? ''
  expect(after).toMatch(/N\.1\.1 \[note \d+\] builder · Sonnet · completed · 42k/)
})

// ---------------------------------------------------------------- per-run tool-call budget

test('a subagent exceeding the 45-tool-call budget is refused further calls except SubagentHandback', async ($, on) => {
  quiet(on, 'budget-test')
  mock.store(on)
  on('agent.spawn', () => ({ agentId: 'sub-loop-1', model: 'claude-opus-5-6' }) as never)

  await run($, [{ op: 'add', title: 'Big task', status: 'active' }])
  await $.agent.spawn({ prompt: 'Task: T.1\nDo work.', subagentType: 'builder' } as never)

  for (let i = 0; i < MAX_SUBAGENT_TOOL_CALLS; i++) {
    const ok = (await $.tool.call({ tool: 'Bash', command: 'echo hi', agentId: 'sub-loop-1' } as never)) as { deny?: string }
    expect(ok.deny).toBeUndefined()
  }

  const capped = (await $.tool.call({ tool: 'Bash', command: 'echo one-more', agentId: 'sub-loop-1' } as never)) as { deny?: string }
  expect(capped.deny).toMatch(/reached the 45-tool-call budget/)

  // SubagentHandback is still permitted so the agent can wrap up and report
  const handback = (await $.tool.call({ tool: 'SubagentHandback', agentId: 'sub-loop-1', message: 'Wrapping up' } as never)) as { deny?: string }
  expect(handback.deny).toBeUndefined()
})

// ---------------------------------------------------------------- 2-round build↔check circuit breaker

test('two consecutive checker failures trip a decision item and block a 3rd builder spawn until settled', async ($, on) => {
  quiet(on, 'breaker-test')
  mock.store(on)
  let seq = 0
  on('agent.spawn', () => ({ agentId: `sub-${++seq}`, model: 'claude-opus-5-6' }) as never)

  await run($, [{ op: 'add', title: 'Fix sync bug', status: 'active' }])

  // Round 1: checker fails
  await $.agent.spawn({ prompt: 'Task: T.1\nCheck round 1.', subagentType: 'checker' } as never)
  await ($ as any).agent.report({ agentId: 'sub-1', subagentType: 'checker', status: 'completed', text: 'Verdict: fail\n\nFindings\n1. Race condition on reconnect.' })

  // Builder round 2 is still allowed after 1 failure
  const b2 = (await $.agent.spawn({ prompt: 'Task: T.1\nFix round 1.', subagentType: 'builder' } as never)) as { deny?: string; agentId?: string }
  expect(b2.deny).toBeUndefined()

  // Round 2: checker fails again -> trips circuit breaker decision!
  await $.agent.spawn({ prompt: 'Task: T.1\nCheck round 2.', subagentType: 'checker' } as never)
  await ($ as any).agent.report({ agentId: 'sub-3', subagentType: 'checker', status: 'completed', text: 'Verdict: fail\n\nFindings\n1. Still drops offline edits.' })

  const pane = await run($, [])
  expect(pane).toMatch(/D\.1\.\d+ \[decision, waiting\] Circuit breaker: T\.1 failed 2 check rounds/)

  // Round 3 builder spawn is refused while circuit-breaker decision is waiting
  const b3 = (await $.agent.spawn({ prompt: 'Task: T.1\nTry round 3.', subagentType: 'builder' } as never)) as { deny?: string }
  expect(b3.deny).toMatch(/hit the 2-round build↔check circuit breaker/)

  // Once the owner settles the decision, a granted fix round is allowed again
  const decisionMatch = pane.match(/(D\.1\.\d+) \[decision, waiting\] Circuit breaker/)
  expect(decisionMatch).not.toBeNull()
  await run($, [{ op: 'update', id: decisionMatch![1], status: 'done', note: 'Grant 1 more fix round with guidance' }])
  const b3Granted = (await $.agent.spawn({ prompt: 'Task: T.1\nGranted fix round.', subagentType: 'builder' } as never)) as { deny?: string; agentId?: string }
  expect(b3Granted.deny).toBeUndefined()
  expect(b3Granted.agentId).toBe('sub-4')
})
