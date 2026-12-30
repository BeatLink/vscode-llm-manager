import { expect, mock, test } from 'claude-code/testing'
import { short } from '../core/index.ts'

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as never
const PANE = { plugin: 'vscode-llm-manager', component: 'Pane', props: {}, requestId: 'conversation-pane' } as const
const TOOL = 'mcp__vscode-llm-manager__tasks'

const run = async ($: any, ops: unknown[]): Promise<string> =>
  ((await $.tool.run({ tool: TOOL, ops } as never)) as { text?: string }).text ?? ''

function quiet(on: any, id = 'narrow-pane', onWrite?: () => Promise<void> | void) {
  const toasts: string[] = []
  mock.store(on)
  mock.session(on)
  const clock = mock.clock(on, { now: 10_000 })
  on('session.id', () => ({ value: id }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('config.list', () => ({ value: [{ key: 'vscode-llm-manager.enforcement', value: false }] }) as never)
  on('ui.toast', (_: unknown, e: any) => (toasts.push(String(e.text ?? e.message ?? JSON.stringify(e))), { value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)
  on('process.run', (_: unknown, e: { argv: string[] }) => ({
    value: { exitCode: 0, stdout: e.argv.join(' ').includes('$HOME') ? '/home/u' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }) as never)
  on('fs.exists', () => ({ value: false }))
  on('fs.list', () => ({ value: [] }))
  on('fs.write', async () => {
    await onWrite?.()
    return { value: undefined }
  })
  on('fs.rename', () => ({ value: undefined }))
  on('fs.remove', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 0, mtimeMs: 1, isLink: false, version: 1 } }))
  return { toasts, clock }
}

test('short cuts on grapheme boundaries without splitting surrogate pairs or multi-codepoint emoji', () => {
  const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

  const simple = short('a'.repeat(62) + '😀' + 'bc', 64)
  expect(simple).toBe('a'.repeat(62) + '😀…')
  expect(loneSurrogate.test(simple)).toBe(false)

  const zwj = short('a'.repeat(62) + '👨‍👩‍👧‍👦' + 'bc', 64)
  expect(zwj).toBe('a'.repeat(62) + '👨‍👩‍👧‍👦…')
  expect(loneSurrogate.test(zwj)).toBe(false)

  const flag = short('a'.repeat(62) + '🇺🇸' + 'bc', 64)
  expect(flag).toBe('a'.repeat(62) + '🇺🇸…')
  expect(loneSurrogate.test(flag)).toBe(false)
})

test('deep tasks in a narrow terminal pane (44 and 40 cols) keep a visible, pressable title', async ($, on) => {
  quiet(on, 'narrow-cols')
  await $.session.start(START)
  await run($, [
    { op: 'add', title: 'Level one' },
    { op: 'add', parent: 'T.1', title: 'Level two' },
    { op: 'add', parent: 'T.1.1', title: 'Level three' },
    { op: 'add', parent: 'T.1.1.1', title: 'Level four task' },
    { op: 'add', parent: 'T.1.1.1.1', title: 'Deepest fifth task' },
  ])

  for (const columns of [44, 40]) {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal', columns } as never)
    const btn5 = await ui.find({ key: 'details-T.1.1.1.1.1' })
    const btn4 = await ui.find({ key: 'details-T.1.1.1.1' })
    expect(btn4).toBeDefined()
    expect(btn5).toBeDefined()
    expect(String(btn5?.props?.label ?? btn5?.text ?? '')).toMatch(/^Deep/)
    // Pressing the title opens the task's details
    await ui.press({ key: 'details-T.1.1.1.1.1' })
    expect(await ui.find({ key: 'detail-T.1.1.1.1.1' })).toBeDefined()
    await ui.press({ key: 'details-T.1.1.1.1.1' })
    await ui.unmount()
  }
})

test('a quick answer to a second decision at another place counts, while a double press onto a moved row is refused with a toast', async ($, on) => {
  const { toasts, clock } = quiet(on, 'quick-answers')
  await $.session.start(START)
  await run($, [
    { op: 'add', title: 'Parent one' },
    { op: 'add', parent: 'T.1', kind: 'decision', title: 'First choice', options: ['Alpha', 'Beta'] },
    { op: 'add', title: 'Parent two' },
    { op: 'add', parent: 'T.2', kind: 'decision', title: 'Second choice', options: ['Gamma', 'Delta'] },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', columns: 80 } as never)
  // Both decisions stay in the tree at different places (showDone is true)
  await ui.press({ key: 'pick-2-0' })
  await clock.advance(100)
  await ui.press({ key: 'pick-4-0' })

  const afterTwo = await run($, [{ op: 'update', id: 'T.1', note: 'check' }])
  expect(afterTwo).toContain('Alpha')
  expect(afterTwo).toContain('Gamma')
  expect(toasts.some(t => t.includes('Ignored a quick second press'))).toBe(false)
  await ui.unmount()

  // Now hide done items so answering Q1 removes its row and Q2 moves into Q1's exact place
  await run($, [
    { op: 'add', kind: 'decision', title: 'Top Q1', options: ['Yes1', 'No1'] },
    { op: 'add', kind: 'decision', title: 'Top Q2', options: ['Yes2', 'No2'] },
  ])
  const ui2 = await $.ui.mount({ ...PANE, surface: 'terminal', columns: 80 } as never)
  // Filter to open_decisions so answering Q1 removes its row and Q2 moves into Q1's exact place
  await ui2.select({ key: 'kind-filter', value: 'open_decisions' })
  await clock.advance(1000)
  await ui2.press({ key: 'pick-5-0' })
  await clock.advance(100)
  await ui2.press({ key: 'pick-6-0' })

  expect(toasts.some(t => t.includes('Ignored a quick second press'))).toBe(true)
  const outline = await run($, [])
  expect(outline).toMatch(/D\.4 \[decision, waiting\] Top Q2/)
  await ui2.unmount()
})

test('undelivered text for a deleted item stays in the pane beyond 60s when prompt.fill cannot fill, until put away', async ($, on) => {
  let holdWrite: Promise<void> | undefined
  let releaseWrite: (() => void) | undefined
  const { clock } = quiet(on, 'undelivered-pane', () => holdWrite)
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('prompt.fill', () => ({ isFilled: false, text: '', cursor: 0 }) as never)
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Vanishing task' }, { op: 'delete', ids: ['T.1'] }])

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', columns: 80 } as never)
  await ui.press({ key: 'details-T.1' })

  // Hold the turn queue with a slow save so delete-tasks-yes queues ahead of input-1 while input-1 is still mounted
  const let_run = () => new Promise<void>(resolve => setTimeout(resolve, 20))
  holdWrite = new Promise<void>(resolve => {
    releaseWrite = resolve
  })
  const slow = run($, [{ op: 'note', title: 'slow', text: 'holds turn' }])
  await let_run()
  const deleting = ui.press({ key: 'delete-tasks-yes' })
  await let_run()
  const commenting = ui.input({ key: 'input-1', text: 'Important unsent note' })
  await let_run()
  holdWrite = undefined
  releaseWrite?.()
  await Promise.all([slow, deleting, commenting])

  // Still present in the pane well past 60 seconds
  await clock.advance(120_000)
  const kept = await ui.find({ key: 'undelivered-list' })
  expect(kept, 'undelivered-list should render').toBeDefined()
  const textNode = await ui.find({ type: 'Text', text: 'Important unsent note' })
  expect(textNode, 'unsent text should render').toBeDefined()

  // Putting it away removes it
  const dismiss = await ui.find({ key: 'undelivered-dismiss-1' })
  expect(dismiss, 'dismiss button should render').toBeDefined()
  await ui.press({ key: 'undelivered-dismiss-1' })
  expect(await ui.find({ key: 'undelivered-list' })).toBeUndefined()
  await ui.unmount()
})
