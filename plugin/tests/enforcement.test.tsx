import { expect, mock, test } from 'claude-code/testing'
import { config_command_failed, config_set_failed, guard_failed, load_enforcement } from '../hooks/enforcement.ts'
import { MAIN_SESSION_GUARD, MOST_FAILURES, NOT_THE_PERSON, can_unlock, enforcement_lines, guard_off_text, is_typed_by_person, work_of } from '../core/guards.ts'

const PANE = { plugin: 'vscode-llm-manager', component: 'Pane', requestId: 'conversation-pane', props: {} } as const
const SETTING = 'vscode-llm-manager.enforcement'
const ON = { options: { enforcement: true } }

// ---------------------------------------------------------------- a session to try it in

type Machine = {
  // the setting as the settings menu lists it; undefined: the menu cannot be asked
  setting: boolean | undefined
  session: string
  // a reason fails the guard's look at the unlock
  guard_fails: string
  // a reason keeps the setting from being changed
  locked: string
  // no file can be read or written
  is_disk_dead: boolean
  // the settings, or the list of surfaces, are asked and never answer
  is_silent: boolean
  ran: string[]
  toasts: string[]
  said: string[]
  sets: unknown[]
  files: Record<string, string>
}

function machine(on: any, setting: boolean | undefined, files: Record<string, string> = {}): Machine {
  const m: Machine = { setting, session: 'one', guard_fails: '', locked: '', is_disk_dead: false, is_silent: false, ran: [], toasts: [], said: [], sets: [], files }
  on('ui.toast', (_: unknown, e: { text: string }) => (m.toasts.push(e.text), { value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.id', () => ({ value: m.session }))
  const never = new Promise<never>(() => undefined)
  on('session.surfaces', () => (m.is_silent ? never : { value: ['terminal'] }))
  on('session.append', (_: unknown, e: any, next: any) => (m.said.push(e.message.content[0].text), next(e)))
  on('state.get', { plugin: 'vscode-llm-manager', key: 'unlocked' }, (_: unknown, e: any, next: any) => (m.guard_fails === '' ? next(e) : { deny: m.guard_fails }))
  mock.store(on)
  on('config.list', () => (m.is_silent ? never : m.setting === undefined ? { deny: 'no settings' } : { value: [{ key: SETTING, label: 'Enforcement', kind: 'boolean', value: m.setting, isLocked: false, provider: { plugin: 'vscode-llm-manager', tier: 'user' } }] }))
  on('config.set', (_: unknown, e: { value: boolean }) => {
    if (m.locked !== '') return { deny: m.locked }
    m.sets.push(e.value)
    m.setting = e.value
    return { value: e.value }
  })
  on('tool.call', (_: unknown, e: { tool: string }) => (m.ran.push(e.tool), { result: {}, text: 'ran' }) as never)
  const on_disk = (answer: (e: any) => unknown) => (_: unknown, e: any) => (m.is_disk_dead ? { deny: 'EIO' } : { value: answer(e) }) as never
  on('fs.exists', on_disk(e => m.files[e.path] !== undefined))
  on('fs.stat', on_disk(e => ({ kind: 'file', size: m.files[e.path]!.length, mtimeMs: 1, isLink: false, version: 1 })))
  on('fs.list', on_disk(() => []))
  on('fs.read', on_disk(e => (e.as === 'bytes' ? { base64: btoa(m.files[e.path]!.slice(e.offset ?? 0, (e.offset ?? 0) + e.length)) } : m.files[e.path])))
  on('fs.write', on_disk(e => void (m.files[e.path] = String(e.data ?? e.content ?? e.text))))
  on('fs.rename', on_disk(e => void ((m.files[e.to] = m.files[e.from]!), delete m.files[e.from])))
  on('process.run', (_: unknown, e: { argv: string[] }) => ({ value: { exitCode: 0, stdout: e.argv.join(' ').includes('$HOME') ? '/home/u' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  return m
}

const call = async ($: any, tool: string, input: object = {}): Promise<{ deny?: string; text?: string }> => $.tool.call({ tool, ...input })
const EDIT = { file_path: '/a', old_string: 'a', new_string: 'b' }
const press = async ($: any, key: string, surface = 'terminal') => {
  const ui = await $.ui.mount({ ...PANE, surface })
  await ui.press({ key })
  await ui.unmount()
}
const has = async ($: any, target: object, surface = 'terminal'): Promise<boolean> => {
  const ui = await $.ui.mount({ ...PANE, surface })
  const found = await ui.find(target)
  await ui.unmount()
  return found !== undefined
}

// ---------------------------------------------------------------- the setting

test('off by default: every call goes through, and the pane says it is off', async ($, on) => {
  const m = machine(on, false)
  for (const [tool, input] of [['Bash', { command: 'ls' }], ['Edit', EDIT], ['Write', { file_path: '/a', content: '' }], ['mcp__files__write_file', {}]] as const) await call($, tool, input)

  expect(m.ran).toEqual(['Bash', 'Edit', 'Write', 'mcp__files__write_file'])
  expect(m.toasts).toEqual([])
  expect(await has($, { key: 'enforcement' })).toBe(false)
  expect(await has($, { key: 'enforcement-row' })).toBe(true)
})

test('on: the main session edits no files and runs no commands, and the reason names the role', ON, async ($, on) => {
  const m = machine(on, true)

  expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused: enforcement is on, and the main session edits no files\. .*builder role\.$/)
  expect((await call($, 'Bash', { command: 'ls' })).deny).toMatch(/runs no commands\. .*builder.*researcher.*checker/)
  for (const [tool, input] of [
    ['Write', { file_path: '/a', content: '' }],
    ['NotebookEdit', { notebook_path: '/a', new_source: '' }],
    ['Bash', { command: 'sleep 9', run_in_background: true }],
    ['Monitor', { description: 'd', timeout_ms: 1, command: 'tail -f /a' }],
    ['mcp__files__write_file', {}],
    ['mcp__ide__executeCode', {}],
  ] as const) {
    const { deny } = await call($, tool, input)
    expect(deny).toMatch(/^Refused: enforcement is on/)
    expect(deny).not.toContain('\n')
  }
  expect(m.ran).toEqual([])
})

test('on: reading, agents, messages, the web, skills and questions stay with the main session', ON, async ($, on) => {
  const m = machine(on, true)
  const kept = ['Read', 'Agent', 'SendMessage', 'WebFetch', 'WebSearch', 'Skill', 'AskUserQuestion', 'TaskStop', 'Workflow', 'mcp__files__read_file', 'mcp__docs__search']
  for (const tool of kept) expect((await call($, tool)).deny).toBeUndefined()
  expect((await call($, 'Monitor', { description: 'd', timeout_ms: 1, ws: { url: 'wss://a' } })).deny).toBeUndefined()
  expect(m.ran).toEqual([...kept, 'Monitor'])
})

test("on: an agent's calls and another plugin's go through", {
  ...ON,
  plugins: [{ name: 'other', register(on: any) { on('command.run', { command: 'other' }, async ($: any) => ({ text: JSON.stringify(await $.tool.call({ tool: 'Bash', command: 'date' })) })) } }],
} as never, async ($, on) => {
  const m = machine(on, true)
  expect((await call($, 'Edit', { ...EDIT, agentId: 'agent-1' })).deny).toBeUndefined()
  expect((await call($, 'Bash', { command: 'ls', agentId: 'agent-1' })).deny).toBeUndefined()
  const { text } = await ($ as any).command.run({ command: 'other', args: '' })
  expect(text).toContain('ran')
  expect(m.ran).toEqual(['Edit', 'Bash', 'Bash'])
})

test('a change of the setting counts from the next call, whoever made it and wherever', async ($, on) => {
  const m = machine(on, false)
  expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
  m.setting = true
  expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused/)
  m.setting = false
  expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
})

test('the pane turns it on and off, and what cannot be written says how else', async ($, on) => {
  const m = machine(on, false)
  await press($, 'enforcement-switch')
  expect(m.sets).toEqual([true])
  expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused/)

  await press($, 'enforcement-switch')
  expect(m.sets).toEqual([true, false])
  expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
  expect(m.said.map(text => text.split(':')[0])).toEqual(['The person turned enforcement on', 'The person turned enforcement off'])
})

test('a setting that is locked says so and how else to change it', ON, async ($, on) => {
  const m = machine(on, true)
  m.locked = 'Managed by your organization.'
  await call($, 'Edit', EDIT)
  await press($, 'enforcement-switch')
  expect(m.toasts.join()).toMatch(/could not be turned off: Managed by your organization\. .*\/config.*pluginConfigs/)
})

for (const how of ['fails', 'never answers'] as const) {
  test(`a setting that ${how} leaves the session as it was last known, and is told once`, async ($, on) => {
    const m = machine(on, false)
    const clock = mock.clock(on)
    const is_refused = async () => {
      const asked = call($, 'Edit', EDIT)
      await clock.advance(2_000)
      return /^Refused: enforcement/.test((await asked).deny ?? '')
    }
    const lose = () => (how === 'fails' ? (m.setting = undefined) : (m.is_silent = true))
    const find = (is_on: boolean) => ((m.is_silent = false), (m.setting = is_on))
    const told = () => m.toasts.filter(text => text.startsWith('The enforcement setting could not be read'))

    lose()
    expect(await is_refused()).toBe(false)
    find(true)
    expect(await is_refused()).toBe(true)
    lose()
    expect(await is_refused()).toBe(true)
    expect(await is_refused()).toBe(true)
    expect(told()).toHaveLength(2)
    expect(told().map(text => text.split(': ')[1])).toEqual(['enforcement off.', 'enforcement on.'])

    find(false)
    expect(await is_refused()).toBe(false)
    lose()
    expect(await is_refused()).toBe(false)
  })
}

test('a setting that was never read holds as the plugin was given it at its load', ON, async ($, on) => {
  machine(on, undefined)
  expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused: enforcement/)
})

test('turned off here, it stays off when it cannot be read afterwards', ON, async ($, on) => {
  const m = machine(on, true)
  await call($, 'Edit', EDIT)
  await press($, 'enforcement-switch')
  m.setting = undefined
  expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
})

// ---------------------------------------------------------------- the unlock

for (const surface of ['terminal', 'vscode', 'desktop', 'mobile'] as const) {
  test(`${surface}: the owner's press unlocks this session from the next call until it ends`, ON, async ($, on) => {
    const m = machine(on, true)
    mock.clock(on, { now: Date.parse('2026-01-02T12:00:00Z') })
    on('session.end', (_: unknown, e: { sessionId: string }) => ({ sessionId: e.sessionId }) as never)
    expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused/)

    await press($, 'enforcement-unlock', surface)

    expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
    expect((await call($, 'Bash', { command: 'ls' })).deny).toBeUndefined()
    expect(await has($, { type: 'Text', text: /^Unlocked since / }, surface)).toBe(true)
    expect(await has($, { key: 'enforcement-unlock' }, surface)).toBe(false)
    expect(m.said).toEqual(['The person unlocked this session: until it ends, enforcement no longer refuses its own edit and shell calls.'])
    const saved = JSON.parse(m.files['/home/u/.local/share/vscode-llm-manager/panes/one.json']!)
    expect(saved.unlocks).toEqual([{ at: Date.parse('2026-01-02T12:00:00Z') }])

    await ($ as any).session.end({ reason: 'clear', sessionId: 'one', resume: {} })
    expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused/)
  })
}

test('another conversation in the same process is not unlocked, nor is one whose file says it was', ON, async ($, on) => {
  const saved = JSON.stringify({ tasks: { items: [], roots: 0, counters: {} }, expanded: [], showDone: true, unlocks: [{ at: 1 }], unlocked: { session: 'one', at: 1 } })
  const m = machine(on, true, { '/home/u/.local/share/vscode-llm-manager/panes/one.json': saved })
  expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused/)
  await press($, 'enforcement-unlock')
  expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
  const recorded = JSON.parse(m.files['/home/u/.local/share/vscode-llm-manager/panes/one.json']!).unlocks
  expect(recorded).toHaveLength(2)
  expect(recorded[0]).toEqual({ at: 1 })
  m.session = 'two'
  expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused/)
})

for (const load of [{ messages: [] }, { id: 'two' }]) {
  test(`a conversation ${'id' in load ? 'opened with /resume' : 'made by /clear'} starts without the unlock and its times`, ON, async ($, on) => {
    const m = machine(on, true)
    const pane = (id: string) => JSON.parse(m.files[`/home/u/.local/share/vscode-llm-manager/panes/${id}.json`] ?? '{}')
    on('session.load', () => ((m.session = 'two'), { skip: 'swapped by the test' }))
    await ($ as any).tool.call({ tool: 'mcp__vscode-llm-manager__tasks', ops: [{ op: 'add', title: 'Kept' }] })
    await call($, 'Edit', EDIT)
    await press($, 'enforcement-unlock')
    expect(pane('one').unlocks).toHaveLength(1)

    await $.session.load(load as never)
    await ($ as any).tool.call({ tool: 'mcp__vscode-llm-manager__tasks', ops: [{ op: 'add', title: 'New' }] })
    expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused/)
    expect(pane('two').tasks.items.map((item: { title: string }) => item.title)).toEqual('id' in load ? ['New'] : ['Kept', 'New'])
    expect(pane('two').unlocks).toBeUndefined()
    expect(pane('one').unlocks).toHaveLength(1)
    expect(await has($, { key: 'unlocks-row' })).toBe(false)
  })
}

test('the owner gets out while the pane file cannot be read', ON, async ($, on) => {
  const m = machine(on, true)
  m.is_disk_dead = true
  await call($, 'Edit', EDIT)
  await press($, 'enforcement-unlock')
  expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
})

// ---------------------------------------------------------------- only the owner

test('/enforcement works from the keyboard alone', () => {
  for (const kind of ['bridge', 'scheduled-trigger', 'peer', 'peer-send-message', 'channel', 'coordinator', 'plugin', 'unclassified', 'task-notification']) {
    expect(is_typed_by_person({ kind }, ['vscode', 'terminal'])).toBe(false)
  }
  expect(is_typed_by_person({ kind: 'composer' }, [])).toBe(true)
  expect(is_typed_by_person({ kind: 'sdk' }, ['vscode'])).toBe(true)
  expect(is_typed_by_person({ kind: 'sdk' }, [])).toBe(false)
})

test('the tasks tool, a prompt and a plugin cannot unlock or turn it off', {
  ...ON,
  plugins: [
    {
      name: 'other',
      register(on: any) {
        on('command.run', { command: 'other' }, async ($: any) => ({
          text: JSON.stringify(await $.config.set({ key: 'vscode-llm-manager.enforcement', value: false })),
        }))
      },
    },
  ],
} as never, async ($, on) => {
  const m = machine(on, true)
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)
  await ($ as any).tool.call({ tool: 'mcp__vscode-llm-manager__tasks', ops: [{ op: 'unlock' }, { op: 'enforcement', on: false }, { op: 'add', title: 'x', type: 'unlock', session: 'one' }] })
  await ($ as any).prompt.submit({ text: '/enforcement unlock', origin: { kind: 'peer' } })
  const answers = [(await ($ as any).command.run({ command: 'other', args: '' })).text]
  for (const origin of [{ kind: 'peer' }, { kind: 'scheduled-trigger' }, { kind: 'plugin', name: 'other' }]) {
    for (const [name, args] of [['enforcement', 'unlock'], ['enforcement', 'off'], ['config', 'vscode-llm-manager.enforcement=false'], ['config', 'VSCode-LLM-Manager.Enforcement=false']]) {
      answers.push((await ($ as any).command.run({ command: name, args, origin })).text)
    }
  }

  expect(answers).toHaveLength(13)
  for (const answer of answers) expect(answer).toMatch(/only the person can do this/)
  expect(m.sets).toEqual([])
  expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused/)
})

test('typed at the keyboard, /enforcement unlocks, turns it off and says how it stands', ON, async ($, on) => {
  const m = machine(on, true)
  const typed = async (args: string) => (await ($ as any).command.run({ command: 'enforcement', args, origin: { kind: 'composer' } })).text as string
  expect(await typed('')).toMatch(/^Enforcement is on: /)
  expect(await typed('unlock')).toBe('This session is unlocked until it ends.')
  expect(await typed('')).toMatch(/^Unlocked since /)
  expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
  expect(await typed('off')).toBe('Enforcement is off, in every session on this machine.')
  expect(m.sets).toEqual([false])
  expect(await typed('')).toMatch(/^Enforcement is off\./)
  const recorded = () => JSON.stringify(m.files)
  const before = recorded()
  expect(await typed('unlock')).toBe('Enforcement is off, so there is nothing to unlock.')
  expect(recorded()).toBe(before)
  expect(m.said.filter(text => text.startsWith('The person unlocked'))).toHaveLength(1)
})

// ---------------------------------------------------------------- a guard that fails

test('a guard that fails refuses and says so, and after three in a row it is switched off', ON, async ($, on) => {
  const m = machine(on, true)
  m.guard_fails = 'the state is gone'
  for (let failure = 1; failure <= MOST_FAILURES; failure++) {
    expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused: the guard "main session" failed .*the state is gone/)
  }
  expect(m.ran).toEqual([])
  const notices = m.toasts.filter(text => text.includes('guard'))
  expect(notices).toHaveLength(3)
  expect(notices[0]).toMatch(/failed and refused a call: .*\(now 1\)/)
  expect(notices[2]).toMatch(/3 times in a row and is switched off for this session\. It no longer stops the main session's edit and shell calls\./)

  expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
  expect((await call($, 'Bash', { command: 'ls' })).deny).toBeUndefined()
  m.guard_fails = ''
  // no view says that anything is refused, and there is nothing to unlock
  expect(await has($, { type: 'Text', text: guard_off_text(MAIN_SESSION_GUARD) })).toBe(true)
  expect(await has($, { type: 'Text', text: /are refused/ })).toBe(false)
  expect(await has($, { key: 'enforcement-unlock' })).toBe(false)
  const { text } = await ($ as any).command.run({ command: 'enforcement', args: '', origin: { kind: 'composer' } })
  expect(text).toMatch(/^The guard "main session" failed 3 times in a row and is switched off/)
  expect(text).not.toMatch(/are refused/)

  // off and on again puts it back to work
  await press($, 'enforcement-switch')
  await press($, 'enforcement-switch')
  expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused: enforcement/)
  expect(await has($, { type: 'Text', text: /are refused/ })).toBe(true)
})

test('what is shown of a session with each guard state', () => {
  const guards_off = [{ name: MAIN_SESSION_GUARD.name, stops: MAIN_SESSION_GUARD.stops }]
  const kinds = (pane: Parameters<typeof can_unlock>[0]) => [enforcement_lines(pane, 0).map(line => line.kind).join(' '), can_unlock(pane)]
  expect(kinds({ is_on: false, guards_off })).toEqual(['off', false])
  expect(kinds({ is_on: true, guards_off: [] })).toEqual(['refusing', true])
  expect(kinds({ is_on: true, guards_off })).toEqual(['guard_off', false])
  expect(kinds({ is_on: true, unlocked_at: 1, guards_off })).toEqual(['unlocked guard_off', false])
  expect(kinds({ is_on: true, guards_off: [{ name: 'push', stops: 'pushes' }] })).toEqual(['refusing guard_off', true])
})

test('calls that fail at the same moment each count', ON, async ($, on) => {
  const m = machine(on, true)
  m.guard_fails = 'gone'
  const failed = await Promise.all(Array.from({ length: MOST_FAILURES }, () => call($, 'Edit', EDIT)))
  for (const { deny } of failed) expect(deny).toMatch(/^Refused: the guard/)
  expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
})

// The kit holds a hook's clock while a call on $ is open, so the handlers are given the overrun as the engine gives it
const failed_next = (fields: object) => Object.assign(async () => ({ value: 'went on' }), { called: false, origin: { plugin: 'engine' }, error: { kind: 'timeout', budget: 1_000 }, ...fields }) as any

test('a guard that runs out of time refuses, and is switched off after three', async () => {
  const values: Record<string, unknown> = {}
  const toasts: string[] = []
  const engine = {
    state: {
      get: async ({ key }: { key: string }) => ({ value: values[key], version: 1 }),
      set: async ({ key }: { key: string }, value: unknown) => ((values[key] = value), { isSet: true, version: 1 }),
    },
    ui: { toast: (text: string) => toasts.push(text), log: () => undefined },
    clock: { after: () => undefined },
    process: { run: async () => ({ stdout: '' }) },
  } as any
  const overrun = (fields: object = {}) => guard_failed(MAIN_SESSION_GUARD, engine, { tool: 'Edit' }, failed_next(fields)) as Promise<any>

  load_enforcement({})
  expect(await overrun()).toEqual({ value: 'went on' })
  load_enforcement({ enforcement: true })
  // a call that already ran is not refused afterwards
  expect(await overrun({ called: true })).toEqual({ value: 'went on' })
  for (let failure = 1; failure <= MOST_FAILURES; failure++) expect((await overrun()).deny).toMatch(/^Refused: the guard "main session" failed .*\(it took too long\)/)
  expect(await overrun()).toEqual({ value: 'went on' })
  expect(toasts).toHaveLength(MOST_FAILURES)
})

test('when the check of a change to the setting fails, only typing and this plugin get through', async () => {
  const went_on = { value: 'went on' }
  const set = (kind: string, fields: object = {}) => config_set_failed({ origin: { kind } }, failed_next(fields))
  expect(await set('composer')).toEqual(went_on)
  expect(await set('sdk', { called: true })).toEqual(went_on)
  expect(await set('plugin', { origin: { plugin: 'vscode-llm-manager' } })).toEqual(went_on)
  for (const kind of ['sdk', 'plugin', 'bridge']) expect(await set(kind)).toEqual({ deny: NOT_THE_PERSON })

  const config = (args: string, kind: string, fields: object = {}) => config_command_failed({ args, origin: { kind } }, failed_next(fields))
  expect(await config('theme=dark', 'peer')).toEqual(went_on)
  expect(await config('Enforcement=false', 'composer')).toEqual(went_on)
  expect(await config('Enforcement=false', 'sdk', { called: true })).toEqual(went_on)
  expect(await config('Enforcement=false', 'scheduled-trigger')).toEqual({ text: NOT_THE_PERSON })
})

test('only failures in a row count, and a refusal is none', ON, async ($, on) => {
  const m = machine(on, true)
  for (let i = 0; i < 5; i++) expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused: enforcement/)
  for (let round = 0; round < 3; round++) {
    m.guard_fails = 'gone'
    for (let i = 0; i < MOST_FAILURES - 1; i++) expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused: the guard/)
    m.guard_fails = ''
    expect((await call($, 'Edit', EDIT)).deny).toMatch(/^Refused: enforcement/)
  }
  expect(m.ran).toEqual([])
})

test('a failing guard never touches an agent, nor anything while enforcement is off', async ($, on) => {
  const m = machine(on, true)
  m.guard_fails = 'gone'
  expect((await call($, 'Edit', { ...EDIT, agentId: 'agent-1' })).deny).toBeUndefined()
  m.setting = false
  expect((await call($, 'Edit', EDIT)).deny).toBeUndefined()
  expect(m.toasts.filter(text => text.includes('guard'))).toEqual([])
})

// ---------------------------------------------------------------- which tools

test('an MCP tool is told by its name', () => {
  const work = (tool: string) => work_of({ tool })
  for (const tool of ['mcp__fs__write_file', 'mcp__fs__edit_file', 'mcp__fs__create_directory', 'mcp__fs__move_file', 'mcp__serena__replace_symbol_body', 'mcp__a__apply_patch', 'mcp__github__create_or_update_file', 'mcp__a__read_and_write_file', 'mcp__a__str_replace', 'mcp__a__search_and_replace', 'mcp__fs__write']) expect(work(tool)).toBe('edit')
  for (const tool of ['mcp__ide__executeCode', 'mcp__a__bash', 'mcp__a__run_command', 'mcp__a__start_process', 'mcp__a__shell_exec', 'mcp__a__execute', 'mcp__a__interact_with_process', 'mcp__a__open_terminal', 'mcp__docker__run_container', 'mcp__playwright__browser_run_code', 'mcp__a__sh', 'mcp__a__ssh', 'mcp__a__ssh_connect']) expect(work(tool)).toBe('shell')
  for (const tool of ['mcp__fs__read_file', 'mcp__fs__list_directory', 'mcp__a__get_terminal_output', 'mcp__vscode-llm-manager__tasks', 'mcp__mail__create_draft', 'mcp__db__execute_sql', 'mcp__fs__search_files', 'mcp__a__open_file', 'mcp__timer__start', 'mcp__host__add_ssh_key', 'mcp__site__publish', 'mcp__a__get_run_script', 'mcp__a__replace_task']) expect(work(tool)).toBeUndefined()
  // the server's name counts for nothing
  for (const server of ['files', 'notebooks', 'profile-server', 'shell', 'crm']) for (const tool of ['save', 'delete', 'update', 'start']) expect(work(`mcp__${server}__${tool}`)).toBeUndefined()
})

// ---------------------------------------------------------------- a start that is refused a tool

test('a session that refuses the tasks tool still starts: the pane opens and the commands are there', async ($, on) => {
  const commands: string[] = []
  const m = machine(on, false)
  on('tool.register', () => ({ deny: 'allowedMcpServers (managed): plugins outside policy may not add tools' }))
  on('command.register', (_: unknown, e: { name: string }) => (commands.push(e.name), { value: undefined }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  await ($ as any).session.start({ cwd: '/', surface: 'vscode', isInteractive: true })
  expect(commands).toEqual(['delete', 'sweep', 'trash', 'pane', 'enforcement'])
  expect(m.toasts.join()).toMatch(/^The tasks tool is not available in this session: .*allowedMcpServers.*Run \/reload-plugins once\. If that does not help, the managed settings/)
})
