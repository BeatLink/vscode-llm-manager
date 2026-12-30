import { expect, mock, test } from 'claude-code/testing'
import { emptySaved } from '../core/index.ts'
import type { Saved } from '../core/index.ts'
import { FILE_TIMEOUT_MS } from '../hooks/pane-files.ts'

const START = { cwd: '/', surface: 'vscode', isInteractive: true } as never
const TOOL = 'mcp__vscode-llm-manager__tasks'
const HOME = '/home/u'
const PANES = `${HOME}/.local/share/vscode-llm-manager`
const pane_file = (id: string) => `${PANES}/panes/${id}.json`

type Memory = Record<string, { value: unknown; version: number }>

interface TestDisk {
  files: Record<string, string>
  times: Record<string, number>
  onRead?: (path: string) => Promise<void> | void
  onWrite?: (path: string, text: string) => Promise<void> | void
}

function make_disk(files: Record<string, string> = {}): TestDisk {
  const now = Date.now()
  const times = Object.fromEntries(Object.keys(files).map((path, index) => [path, now + index + 1]))
  return { files, times }
}

function pane_with(title: string): Saved {
  const saved = emptySaved()
  saved.tasks.items = [{ id: 'T.1', uid: 1, parent: null, kind: 'task', title, description: '', status: 'open', note: '', options: [] }]
  saved.tasks.roots = 1
  saved.tasks.counters = { next_uid: 2, layout: 1 }
  return saved
}

const titles_in = (text: string | undefined): string[] =>
  text === undefined ? [] : (JSON.parse(text).tasks.items as Array<{ title: string }>).map(item => item.title)

const run = async ($: any, ops: unknown[]): Promise<string> =>
  ((await $.tool.run({ tool: TOOL, ops } as never)) as { text?: string }).text ?? ''

function setup(on: any, session: () => string, disk: TestDisk, memory?: Memory) {
  const toasts: string[] = []
  mock.store(on)
  mock.session(on)
  const clock = mock.clock(on)
  if (memory !== undefined) {
    on('state.get', (_: unknown, e: { key: string }) => ({ value: memory[e.key] ?? { value: undefined, version: 0 } }))
    on('state.set', (_: unknown, e: { key: string; value: unknown }) => {
      const version = (memory[e.key]?.version ?? 0) + 1
      memory[e.key] = { value: JSON.parse(JSON.stringify(e.value)), version }
      return { value: { isSet: true, version } }
    })
  }
  on('session.id', () => ({ value: session() }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('ui.toast', (_: unknown, e: any) => (toasts.push(String(e.text ?? e.message ?? JSON.stringify(e))), { value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_: unknown, e: { argv: string[] }) => ({
    value: { exitCode: 0, stdout: e.argv.join(' ').includes('$HOME') ? HOME : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }) as never)
  on('config.list', () => ({ value: [{ key: 'vscode-llm-manager.enforcement', value: false }] }) as never)
  on('fs.exists', (_: unknown, e: { path: string }) => ({
    value: disk.files[e.path] !== undefined || Object.keys(disk.files).some(p => p.startsWith(`${e.path}/`)),
  }))
  on('fs.list', (_: unknown, e: { path: string }) => ({
    value: Object.keys(disk.files)
      .filter(p => p.startsWith(`${e.path}/`) && !p.slice(e.path.length + 1).includes('/'))
      .map(p => ({ name: p.slice(e.path.length + 1), kind: 'file', mtimeMs: disk.times[p] ?? 1 })),
  }))
  on('fs.stat', (_: unknown, e: { path: string }) => {
    const text = disk.files[e.path]
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: { kind: 'file', size: new TextEncoder().encode(text).length, mtimeMs: disk.times[e.path] ?? 1, isLink: false, version: 1 } }
  })
  on('fs.read', async (_: unknown, e: { path: string }) => {
    await disk.onRead?.(e.path)
    const text = disk.files[e.path]
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.write', async (_: unknown, e: { path: string; data?: string; content?: string; text?: string }) => {
    const body = String(e.data ?? e.content ?? e.text ?? '')
    await disk.onWrite?.(e.path, body)
    disk.files[e.path] = body
    disk.times[e.path] = Date.now()
    return { value: undefined }
  })
  on('fs.rename', (_: unknown, e: { from: string; to: string }) => {
    const text = disk.files[e.from]
    if (text === undefined) throw new Error(`ENOENT ${e.from}`)
    disk.files[e.to] = text
    disk.times[e.to] = Date.now()
    delete disk.files[e.from]
    delete disk.times[e.from]
    return { value: undefined }
  })
  on('fs.remove', (_: unknown, e: { path: string }) => {
    delete disk.files[e.path]
    delete disk.times[e.path]
    return { value: undefined }
  })
  return { toasts, clock }
}

test('a hung pane write times out with a message, unblocks later calls, and a late write never replaces a newer save', async ($, on) => {
  const disk = make_disk({ [pane_file('A')]: JSON.stringify(pane_with('Initial')) })
  const { toasts, clock } = setup(on, () => 'A', disk)
  await $.session.start(START)

  // Hang writes until we explicitly unblock the disk
  let releaseHungWrite: (() => void) | undefined
  let hungDraftPath = ''
  let hangWrites = true
  disk.onWrite = path => {
    if (!hangWrites) return
    if (hungDraftPath === '') hungDraftPath = path
    return new Promise<void>(resolve => {
      if (releaseHungWrite === undefined) releaseHungWrite = resolve
    })
  }

  const firstAdd = run($, [{ op: 'add', title: 'Stalled' }])
  // Advance past FILE_TIMEOUT_MS twice (initial save + coalesced saveDue retry) so the hung write times out and unblocks the queue
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 4; i++) await Promise.resolve()
    await clock.advance(FILE_TIMEOUT_MS + 10)
  }
  await firstAdd

  expect(toasts.some(m => m.includes('could not be saved') && m.includes('timed out'))).toBe(true)
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Initial'])

  // Disk recovers: a subsequent tasks call goes on and saves cleanly
  hangWrites = false
  await run($, [{ op: 'add', title: 'Newer' }])
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Initial', 'Stalled', 'Newer'])

  // Now the late hung write finally finishes; it must NOT overwrite the newer save
  releaseHungWrite?.()
  for (let i = 0; i < 6; i++) await Promise.resolve()
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Initial', 'Stalled', 'Newer'])
})

test('a hung pane read during /resume times out with a message and unblocks later calls', async ($, on) => {
  const disk = make_disk({
    [pane_file('A')]: JSON.stringify(pane_with('Of A')),
    [pane_file('B')]: JSON.stringify(pane_with('Of B')),
  })
  let session = 'A'
  const { toasts, clock } = setup(on, () => session, disk)
  on('session.load', (_: unknown, e: { id?: string }) => ((session = e.id ?? 'new'), { skip: 'swapped by the test' }))
  await $.session.start(START)

  let hangRead = true
  disk.onRead = path => {
    if (!hangRead || path !== pane_file('B')) return
    hangRead = false
    return new Promise<void>(() => undefined)
  }

  const loading = $.session.load({ id: 'B' })
  for (let i = 0; i < 4; i++) await Promise.resolve()
  await clock.advance(FILE_TIMEOUT_MS + 10)
  await loading

  expect(toasts.some(m => m.includes('could not be read') && m.includes('timed out'))).toBe(true)

  // Once the disk answers again, the next call loads B cleanly and neither A nor B was corrupted
  const outline = await run($, [])
  expect(outline).toContain('Of B')
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A'])
  expect(titles_in(disk.files[pane_file('B')])).toEqual(['Of B'])
})

const SNAPSHOTS: Memory[] = []

test('capture every memory snapshot during /resume from A to B', async ($, on) => {
  const disk = make_disk({
    [pane_file('A')]: JSON.stringify(pane_with('Of A')),
    [pane_file('B')]: JSON.stringify(pane_with('Of B')),
  })
  let session = 'A'
  const memory: Memory = {}
  setup(on, () => session, disk)
  on('state.get', (_: unknown, e: { key: string }) => ({ value: memory[e.key] ?? { value: undefined, version: 0 } }))
  let recording = false
  on('state.set', (_: unknown, e: { key: string; value: unknown }) => {
    const version = (memory[e.key]?.version ?? 0) + 1
    memory[e.key] = { value: JSON.parse(JSON.stringify(e.value)), version }
    if (recording) SNAPSHOTS.push(JSON.parse(JSON.stringify(memory)))
    return { value: { isSet: true, version } }
  })
  on('session.load', (_: unknown, e: { id?: string }) => ((session = e.id ?? 'new'), { skip: 'swapped by the test' }))
  await $.session.start(START)

  recording = true
  await $.session.load({ id: 'B' })
  recording = false
  expect(SNAPSHOTS.length).toBeGreaterThan(5)
})

const RELOAD_POINTS: Array<{ label: string; pick: (snaps: Memory[]) => Memory }> = [
  { label: 'immediately after loading=true is set', pick: s => s[0]! },
  { label: 'immediately after tasks are written to memory', pick: s => s[1]! },
  { label: 'halfway through show_saved', pick: s => s[Math.floor(s.length / 2)]! },
  { label: 'right before final held update', pick: s => s[s.length - 2]! },
  { label: 'right after final held update', pick: s => s[s.length - 1]! },
]

for (const point of RELOAD_POINTS) {
  test(`a reload during /resume (${point.label}) overwrites neither A nor B`, async ($, on) => {
    expect(SNAPSHOTS.length).toBeGreaterThan(5)
    const disk = make_disk({
      [pane_file('A')]: JSON.stringify(pane_with('Of A')),
      [pane_file('B')]: JSON.stringify(pane_with('Of B')),
    })
    const mem: Memory = JSON.parse(JSON.stringify(point.pick(SNAPSHOTS)))
    const { toasts } = setup(on, () => 'B', disk, mem)
    await $.session.start(START)
    const outline = await run($, [])
    expect(outline).toContain('Of B')
    expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A'])
    expect(titles_in(disk.files[pane_file('B')])).toEqual(['Of B'])
    expect(toasts).toEqual([])
  })
}

test('a session.load with neither id nor messages goes on with the pane in memory', async ($, on) => {
  const disk = make_disk({ [pane_file('A')]: JSON.stringify(pane_with('Of A')) })
  let session = 'A'
  setup(on, () => session, disk)
  on('session.load', () => ((session = 'C4'), { skip: 'swapped by the test' }))
  await $.session.start(START)

  await $.session.load({} as never)
  const outline = await run($, [])
  expect(outline).toContain('Of A')
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A'])
})
