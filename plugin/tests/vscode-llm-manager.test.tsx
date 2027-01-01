import { expect, mock, test } from 'claude-code/testing'
import { file_refs, locate, open_target, parts } from '../core/media.ts'
import { PROTOCOL, compare_versions, is_window_info, pick_window, run_folder, same_release, vsix_url } from '../core/protocol.ts'
import type { WindowInfo } from '../core/protocol.ts'
import { mentions, normal_id, renumber, rewrite_refs } from '../core/ids.ts'
import { LAYOUT, to_lists, to_tree } from '../core/saved.ts'
import { apply, confirm_delete, delete_request, outline, pane_text, rolled, rolled_from_below, tree_of } from '../core/tree.ts'
import { as_drawn, migrate_saved, pane_act, with_tasks } from '../core/act.ts'
import { COMPACT_AFTER_TASK, HANDOFF_PROMPT, SYNC_PROMPT, TOOL_DESCRIPTION, TOOL_SCHEMA, subagent_brief } from '../core/rules.ts'
import { ANTIGRAVITY_HOST, CLAUDE_CODE_HOST } from '../core/capabilities.ts'
import { GUIDES, GUIDE_TOPICS } from '../core/guide.ts'
import { HANDOFF_KEEP_MS, handoff_token, handoff_token_of, import_handoff, mark_handed, pick_handoff, prefill, sibling_url, stale_handoffs } from '../core/handoff.ts'
import { can_file, file_issues, issue_draft, issue_ref, mark_filed, names_issue, no_pings, offer_issues, offered, tick_issue, watch_ops } from '../core/issues.ts'
import { steps_of, track } from '../core/git.ts'
import { CI_GRACE_MS, notification_result, parse_watch, watch_answer } from '../core/watch.ts'
import { segment_of, settings_of, should_hold, tool_segment, with_tools, without_off } from '../core/mcp.ts'
import { ago, check_label, debug_add, debug_line, debug_path, poll_stalled } from '../core/debug.ts'
import { ask_about_copies, delete_session, import_sessions, is_session_id, list_session_ids, load_session, make_room, open_session, remove_dead_drafts, save_session } from '../core/store.ts'
import type { EarlierStore, Files, PaneFolder } from '../core/store.ts'
import { EMPTY_TASKS, emptySaved } from '../core/types.ts'
import type { Op, Saved } from '../core/types.ts'

const PANE = {
  plugin: 'vscode-llm-manager',
  component: 'Pane',
  requestId: 'conversation-pane',
  props: {},
} as const

const TOOL = 'mcp__vscode-llm-manager__tasks'
// the limit of the tests that take more than the kit's 5 s on a very slow runner
const SLOW_RUNNER_MS = 30_000

const EMPTY = { items: [], roots: 0, counters: {} }

// ---------------------------------------------------------------- a disk in memory

const PANES = '/home/u/.local/share/vscode-llm-manager'
const pane_file = (id: string) => `${PANES}/panes/${id}.json`
const imported_file = (id: string) => `${PANES}/imported/${id}.json`
const FOUR_MIB = 4 * 1024 * 1024

type Disk = {
  files: Record<string, string>
  times: Record<string, number>
  // called before each change and read; a throw fails the call
  before: (call: string, path: string) => void
  // awaited by the engine's reads and writes, so a test can hold one up
  wait?: (call: string, path: string) => Promise<void> | undefined
  has_sync: boolean
  // the enforcement setting, as the settings menu lists it
  is_enforced?: boolean
  // answers a git command; without it git is not found
  git?: (command: string) => { stdout: string; exitCode?: number }
}

function new_disk(files: Record<string, string> = {}): Disk {
  const now = Date.now()
  const times = Object.fromEntries(Object.keys(files).map((path, index) => [path, now + index + 1]))
  return { files, times, before: () => undefined, has_sync: true }
}

function put(disk: Disk, path: string, text: string): void {
  disk.files[path] = text
  disk.times[path] = Math.max(Date.now(), ...Object.values(disk.times)) + 1
}

function take(disk: Disk, path: string): string {
  const text = disk.files[path]
  if (text === undefined) throw new Error(`${path} failed: ENOENT`)
  return text
}

function move(disk: Disk, from: string, to: string): void {
  disk.files[to] = take(disk, from)
  disk.times[to] = disk.times[from] ?? 0
  delete disk.files[from]
  delete disk.times[from]
}

function names_in(disk: Disk, folder: string): string[] {
  return Object.keys(disk.files).filter(path => path.startsWith(`${folder}/`) && !path.slice(folder.length + 1).includes('/')).map(path => path.slice(folder.length + 1))
}

// The core's file calls on that disk; a write lands in two halves, as a real one can be seen to.
function files_on(disk: Disk): Files {
  const turn = () => Promise.resolve()
  return {
    list: async folder => names_in(disk, folder).map(name => ({ name, modified_at: disk.times[`${folder}/${name}`] ?? 0 })),
    read: async path => {
      await turn()
      disk.before('read', path)
      return disk.files[path]
    },
    write: async (path, text) => {
      put(disk, path, text.slice(0, text.length / 2))
      await turn()
      disk.before('write', path)
      put(disk, path, text)
      await turn()
    },
    rename: async (from, to) => {
      disk.before('rename', to)
      move(disk, from, to)
      await turn()
    },
    link: async (from, to) => {
      disk.before('link', to)
      if (disk.files[to] !== undefined) return false
      put(disk, to, take(disk, from))
      return true
    },
    remove: async path => {
      disk.before('remove', path)
      take(disk, path)
      delete disk.files[path]
    },
  }
}

const folder_on = (disk: Disk): PaneFolder => ({ files: files_on(disk), root: PANES })

const DISK_RAN = { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }

// A stand-in that throws is skipped, so a call fails by its deny.
function refusal(disk: Disk, call: string, path: string): { deny: string } | undefined {
  try {
    disk.before(call, path)
    return undefined
  } catch (error) {
    return { deny: error instanceof Error ? error.message : String(error) }
  }
}

// The engine's file calls and the few commands the saving runs, on that disk.
function use_disk(on: any, disk: Disk): void {
  const encoder = new TextEncoder()
  const size_of = (text: string) => encoder.encode(text).length
  on('config.list', () => ({ value: [{ key: 'vscode-llm-manager.enforcement', value: disk.is_enforced === true }] }) as never)
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: disk.files[e.path] !== undefined || names_in(disk, e.path).length > 0 }))
  on('fs.stat', (_: unknown, e: { path: string }) => ({
    value: { kind: 'file', size: size_of(take(disk, e.path)), mtimeMs: disk.times[e.path] ?? 0, isLink: false, version: disk.times[e.path] ?? 0 },
  }))
  on('fs.list', (_: unknown, e: { path: string }) => ({
    value: names_in(disk, e.path).map(name => ({ name, kind: 'file', size: 1, mtimeMs: disk.times[`${e.path}/${name}`] ?? 0, isLink: false })),
  }))
  on('fs.read', async (_: unknown, e: { path: string; as?: string; offset?: number; length?: number }) => {
    await disk.wait?.('read', e.path)
    const refused = refusal(disk, 'read', e.path)
    if (refused !== undefined) return refused
    const text = take(disk, e.path)
    if (e.as !== 'bytes') {
      if (size_of(text) > FOUR_MIB) throw new Error('over 4 MiB')
      return { value: text }
    }
    const bytes = encoder.encode(text).slice(e.offset, (e.offset ?? 0) + (e.length ?? 0))
    if (bytes.length > FOUR_MIB) throw new Error('over 4 MiB')
    return { value: { base64: (bytes as unknown as { toBase64(): string }).toBase64() } }
  })
  on('fs.write', async (_: unknown, e: { path: string; data?: string; content?: string; text?: string }) => {
    await disk.wait?.('write', e.path)
    const text = String(e.data ?? e.content ?? e.text)
    if (size_of(text) > FOUR_MIB) throw new Error('over 4 MiB')
    put(disk, e.path, text.slice(0, text.length / 2))
    const refused = refusal(disk, 'write', e.path)
    if (refused !== undefined) return refused
    put(disk, e.path, text)
    return { value: undefined }
  })
  on('fs.rename', (_: unknown, e: { from: string; to: string }) => {
    const refused = refusal(disk, 'rename', e.to)
    if (refused !== undefined) return refused
    move(disk, e.from, e.to)
    return { value: undefined }
  })
  on('fs.remove', (_: unknown, e: { path: string }) => {
    take(disk, e.path)
    delete disk.files[e.path]
    return { value: undefined }
  })
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const [command, ...rest] = e.argv
    if (command === 'sh' && rest[1] === 'printf %s "$HOME"') return { value: { ...DISK_RAN, stdout: '/home/u' } }
    if (command === 'sync') {
      if (!disk.has_sync) return { deny: 'sync: not found' }
      const refused = refusal(disk, 'sync', rest[0] ?? '')
      return { value: refused === undefined ? DISK_RAN : { ...DISK_RAN, exitCode: 1, stderr: refused.deny } }
    }
    if (command === 'sh' && rest[1] === 'command -v "$1"') return { value: { ...DISK_RAN, exitCode: disk.has_sync ? 0 : 1 } }
    if (command === 'sh' && rest[1]?.includes('cat -- "$@" > "$target"')) {
      const [target = '', ...parts] = rest.slice(3)
      put(disk, target, parts.map(part => take(disk, part)).join(''))
      return { value: DISK_RAN }
    }
    if (command === 'git' && disk.git !== undefined) return { value: { ...DISK_RAN, ...disk.git(rest.slice(2).join(' ')) } }
    if (command === 'ln') {
      const [from = '', to = ''] = rest
      if (disk.files[to] !== undefined) return { value: { ...DISK_RAN, exitCode: 1, stderr: 'File exists' } }
      put(disk, to, take(disk, from))
      return { value: DISK_RAN }
    }
    return { value: { ...DISK_RAN, exitCode: 127, stderr: `${command}: not found` } }
  })
}

const pane_with = (title: string) => ({
  tasks: { items: [{ id: 'T.1', parent: null, kind: 'task', title, description: '', status: 'open', note: '', options: [] }], roots: 1, counters: {} },
  expanded: [],
  showDone: true,
}) as any

const title_in = (text: string | undefined): string | undefined => (text === undefined ? undefined : JSON.parse(text).tasks.items[0]?.title)

// A store of an earlier version that fails the test when anything tries to change it.
const earlier_on = (kv: Record<string, unknown>): EarlierStore => ({ get: async key => kv[key], keys: async () => Object.keys(kv) })

// ---------------------------------------------------------------- the pane

function quiet(on: any, session = 'test') {
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.id', () => ({ value: session }))
}

async function run($: any, ops: unknown[]): Promise<string> {
  const ran = await $.tool.call({ tool: TOOL, ops })
  return String(ran.text ?? ran.result ?? ran.deny)
}

test('the pane bar keeps Sync tasks, Summarize, Proceed, Finalize and Delete, and no work-mode command is registered', async ($, on) => {
  quiet(on)
  const commands: string[] = []
  on('command.register', (_: unknown, e: { name: string }) => (commands.push(e.name), { value: undefined }) as never)
  on('tool.register', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  expect(commands).toEqual(['delete', 'sweep', 'trash', 'pane', 'enforcement'])

  for (const surface of ['vscode', 'terminal', 'desktop', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ key: 'phase' })).toBeUndefined()
    expect(await ui.find({ key: 'mode' })).toBeUndefined()
    for (const key of ['sync-tasks', 'summarize', 'proceed', 'hand-off', 'finalize', 'delete']) expect(await ui.find({ key })).toBeDefined()
    await ui.unmount()
  }
})

test('ids follow creation order per top-level branch and nest without limit', async ($, on) => {
  quiet(on)

  const first = await run($, [
    { op: 'add', title: 'First request' },
    { op: 'add', title: 'Second request' },
    { op: 'add', parent: 'T.1', title: 'Step one' },
    { op: 'add', parent: 'T.2', title: 'Other step' },
    { op: 'add', parent: 'T.1.1', title: 'Deeper' },
    { op: 'add', parent: 'T.1.1.1', title: 'Deeper still' },
  ])
  expect(first).toMatch(/added T.1\nadded T.2\nadded T.1\.1 under T.1 \(First request\)\nadded T.2\.1 under T.2 .*\nadded T.1\.1\.1 under T.1\.1 .*\nadded T.1\.1\.1\.1 under T.1\.1\.1 /)
  expect(first).toMatch(/\n      T.1.1.1.1 \[open\] Deeper still/)

  const missing = await run($, [{ op: 'add', parent: 'zz', title: 'Lost' }])
  expect(missing).toMatch(/skipped "Lost": no item zz/)
})

test('ids follow position: a move renumbers, the renames are listed, and texts that name an id follow it', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'One' },
    { op: 'add', title: 'Two' },
    { op: 'add', title: 'Three' },
    { op: 'add', parent: 'T.3', title: 'Child' },
    { op: 'add', parent: 'T.1', title: 'First step' },
  ])
  await run($, [{ op: 'note', text: 'See T.3.1 and T.3; T.2 stays', parent: 'T.1' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'details-T.3.1', link: { href: 'https://act.invalid/details/T.3.1' } })
  await ui.unmount()

  const moved = await run($, [{ op: 'update', id: 'T.3', parent: 'T.1', position: 1 }])
  expect(moved).toMatch(/^moved T.3 → T.1\.1\nrenumbered T.3 → T.1\.1, T.1\.1 → T.1\.2, N.1\.2 → N.1\.3 \(with what is under them\)/)
  expect(without_uids(moved)).toContain('T.1 [open] One\n  T.1.1 [open] Three\n    T.1.1.1 [open] Child\n  T.1.2 [open] First step\n  N.1.3 [note] See T.1.1.1 and T.1.1; T.2 stays\nT.2 [open] Two')

  const ui2 = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui2.find({ key: 'details-T.1.1.1' })).toBeDefined()
  expect(await ui2.find({ type: 'Text', text: 'No description yet.' })).toBeDefined()
  await ui2.unmount()

  expect(await run($, [{ op: 'update', id: 'T.1', parent: 'T.1.1.1' }])).toMatch(/skipped: T.1 cannot move under itself/)
  expect(await run($, [{ op: 'update', id: 'T.1.2', parent: '' }])).toMatch(/moved T.1\.2 → T.3/)
  expect(await run($, [{ op: 'add', title: 'Zero', position: 1 }])).toMatch(/^added T.1\nrenumbered T.1 → T.2, T.2 → T.3, T.3 → T.4/)
})

test('a confirmed delete renumbers the siblings after it', async ($, on) => {
  quiet(on)
  mock.session(on)
  await run($, [
    { op: 'add', title: 'One' },
    { op: 'add', title: 'Two' },
    { op: 'add', title: 'Three' },
    { op: 'add', parent: 'T.3', title: 'Child' },
  ])
  await run($, [{ op: 'delete', ids: ['T.2'] }])
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'delete-tasks-yes' })
  await ui.unmount()

  expect(await run($, [])).toContain('T.1 [open] One\nT.2 [open] Three\n  T.2.1 [open] Child')
})

test('tree lines are drawn as one picture per row, joined row to row; the terminal keeps box characters', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Root' },
    { op: 'add', parent: 'T.1', title: 'Mid' },
    { op: 'add', parent: 'T.1.1', title: 'Leaf' },
    { op: 'add', parent: 'T.1', title: 'Last' },
  ])
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // the top-level row has none; then Mid (a tee), Leaf (Mid's line, then an elbow under Mid's chevron), Last
  const [mid, leaf, last] = (await ui.findAll({ type: 'Svg' })).map((x: any) => String(x.props.source))
  expect(mid).toMatch(/M4\.5 0V22/)
  expect(leaf).toMatch(/M4\.5 0V22.*M28\.5 0V11/)
  expect(last).toMatch(/M4\.5 0V11/)
  await ui.unmount()
})

test('a parent shows its busiest child and the summary counts it once', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Pane', status: 'active' },
    { op: 'add', parent: 'T.1', title: 'Cleanup', status: 'active' },
    { op: 'add', parent: 'T.1', title: 'Later' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ type: 'Text', text: /active$/ }))?.text).toBe('● 1 active')
  await ui.unmount()
})

test('a decision is answered from the pane, by option or in free text', async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)

  await run($, [
    { op: 'add', title: 'Pane' },
    { op: 'add', parent: 'T.1', title: 'Ship it?', options: ['Yes', 'No'] },
    { op: 'add', parent: 'T.1', title: 'Name it?', kind: 'decision' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'pick-2-0' })
  await ui.input({ key: 'input-3', text: 'call it hub' })
  await ui.unmount()

  expect(sent).toEqual(['D.1.1 (Ship it?): Yes', 'D.1.2 (Name it?): call it hub'])
  expect(await run($, [])).toMatch(/D.1.1 \[decision, done\] Ship it\? \(Yes\)/)
})

test('a decision stays in its place in the tree: open ones to answer, settled ones with the answer given', async ($, on) => {
  quiet(on)
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)
  await run($, [
    { op: 'add', title: 'Pane' },
    { op: 'add', parent: 'T.1', title: 'Ship it?', options: ['Yes', 'No'], explanation: 'CI is green.' },
    { op: 'add', parent: 'T.1', title: 'Name it?', kind: 'decision' },
    { op: 'add', parent: 'T.1', title: 'Colour?', options: ['Blue', 'Red'] },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'waiting-on-you' }))?.text).toMatch(/3 decisions wait on you/)
  await ui.press({ key: 'pick-2-0' })
  await ui.input({ key: 'input-3', text: 'call it hub' })
  await run($, [{ op: 'update', id: 'T.1.3', status: 'dropped' }])

  expect(await ui.find({ key: 'waiting-on-you' })).toBeUndefined()
  expect(await ui.find({ key: 'settled-2' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '→ Yes' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '→ call it hub' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '→ dropped' })).toBeDefined()
  // a decision opens when it is asked, and stays open once answered
  expect(await ui.find({ key: 'settled-options-2' })).toBeDefined()
  expect((await ui.find({ key: 'settled-option-2-0' }))?.text).toBe('✓ Yes')
  expect((await ui.find({ key: 'settled-option-2-1' }))?.text).toBe('No')
  expect(await ui.find({ key: 'pick-2-0' })).toBeUndefined()
  expect(await ui.findAll({ type: 'Markdown', text: 'CI is green.' })).not.toHaveLength(0)
  await ui.unmount()
})

test("a decision's explanation shows in full, as one markdown block", async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Pane' },
    { op: 'add', parent: 'T.1', title: 'Ship it?', options: ['Yes', 'No'], explanation: 'CI is green.\n\nShipping now skips the soak.' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // the new decision opens on its own
  expect(await ui.findAll({ type: 'Markdown', text: 'CI is green.\n\nShipping now skips the soak.' })).toHaveLength(1)
  await ui.press({ key: 'details-D.1.1', link: { href: 'https://act.invalid/details/D.1.1' } })
  expect(await ui.findAll({ type: 'Markdown', text: 'CI is green.\n\nShipping now skips the soak.' })).toHaveLength(0)
  await ui.unmount()
})

test("a task's run button marks it active and asks Claude to start on it", async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  await run($, [{ op: 'add', title: 'Pane' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'acts-1', link: { href: 'https://act.invalid/run/1' } })
  await ui.unmount()

  expect(sent).toEqual(['T.1 (Pane): start working on this task now.'])
  expect(await run($, [])).toMatch(/T.1 \[active\] Pane/)
})

test('an id inserts its reference into the prompt and a row expands', async ($, on) => {
  quiet(on)
  const filled: string[] = []
  on('prompt.fill', (_: unknown, e: { text: string }) => (filled.push(e.text), { isFilled: true, text: e.text, cursor: 0 }) as never)

  await run($, [{ op: 'add', title: 'Pane', description: 'The always-open pane' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'ref-T.1', link: { href: 'https://act.invalid/ref/T.1' } })
  expect(await ui.find({ type: 'Markdown', text: 'The always-open pane' })).toBeUndefined()
  await ui.press({ key: 'details-T.1', link: { href: 'https://act.invalid/details/T.1' } })
  expect(await ui.find({ type: 'Markdown', text: 'The always-open pane' })).toBeDefined()
  await ui.unmount()

  expect(filled).toEqual(['T.1 (Pane) '])
})

test('a new decision opens on its own', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Pane' },
    { op: 'add', parent: 'T.1', title: 'Ship it?', options: ['Yes', 'No'] },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'pick-2-0' })).toBeDefined()
  await ui.unmount()
})

test('a pane an earlier version left in the store is restored into an empty pane', async ($, on) => {
  quiet(on, 's1')
  use_disk(on, new_disk())
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  const saved = {
    tasks: {
      items: [
        {
          id: 'T.1',
          parent: null,
          kind: 'task',
          title: 'Kept',
          description: '',
          status: 'open',
          note: '',
          options: [],
          comments: [{ by: 'person', text: 'Keep it short' }],
        },
      ],
      roots: 1,
      counters: {},
    },
    expanded: [],
    showDone: true,
  }
  mock.store(on, { 'session:s1': saved, saved: ['s1'] })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  const rows = mock.session(on)

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  expect(await run($, [])).toMatch(/T.1 \[open\] Kept/)
  expect(JSON.stringify(rows.appended())).toMatch(/Conversation pane, restored after a restart/)
  expect(JSON.stringify(rows.appended())).toMatch(/T.1 \[open\] Kept/)
  expect(JSON.stringify(rows.appended())).toMatch(/T.1 \[open\] Kept\\n  > person: Keep it short/)

  await run($, [{ op: 'add', title: 'New' }])
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'ref-T.2' })).toBeDefined()
  await ui.unmount()
})

test('the newest earlier store with panes (conversation or another install) is carried over once, and its pane restored', async ($, on) => {
  quiet(on, 'old1')
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  const old = {
    saved: ['old1'],
    'session:old1': {
      tasks: { items: [{ id: 'a', parent: null, kind: 'task', title: 'From before', description: '', status: 'open', note: '', options: [] }], roots: 1, counters: {} },
      expanded: [],
      showDone: true,
    },
  }
  // the newest with panes saved wins: the inline store has none, the local one is newer than conversation's
  const stores = '/home/u/.claude/plugins/store'
  const disk = new_disk({
    [`${stores}/conversation_local-abc.json`]: JSON.stringify({ saved: [] }),
    [`${stores}/vscode-llm-manager_local-def.json`]: JSON.stringify({ ...old, 'session:old2': pane_with('Not in the index'), extensionOffer: 'declined' }),
    [`${stores}/vscode-llm-manager_inline-ghi.json`]: '{}',
    [`${stores}/other_local-x.json`]: '{}',
  })
  use_disk(on, disk)
  const kv: Record<string, unknown> = {}
  shared_store(on, kv)
  const clock = mock.clock(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  await clock.advance(1)

  expect(await run($, [])).toMatch(/T.1 \[open\] From before/)
  expect(title_in(disk.files[pane_file('old2')])).toBe('Not in the index')
  // the settings go into the store, the panes do not
  expect(kv).toEqual({ extensionOffer: 'declined', 'imported-conversation': true })
})

test('a usage reading before session.start keeps the saved pane and adds its decision', async ($, on) => {
  quiet(on, 's3')
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  const saved = {
    tasks: {
      items: [
        {
          id: 'a',
          parent: null,
          kind: 'task',
          title: 'Kept',
          description: '',
          status: 'open',
          note: '',
          options: [],
          comments: [{ by: 'person', text: 'Keep it short' }],
        },
      ],
      roots: 1,
      counters: {},
    },
    expanded: [],
    showDone: true,
  }
  const disk = new_disk({ [pane_file('s3')]: JSON.stringify(saved) })
  use_disk(on, disk)
  shared_store(on, {})
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.measure', () => ({ changed: ['rateLimits'] }) as never)
  mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  mock.session(on)
  const windows = [{ kind: 'seven_day', percentUsed: 92, resetsAt: '2026-12-05T00:00:00Z' }]
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: windows } }))

  await $.session.measure({ context: {}, rateLimits: windows, changed: ['rateLimits'] } as never)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  const pane = await run($, [])
  expect(pane).toMatch(/T.1 \[open\] Kept/)
  expect(pane).toMatch(/D.2 \[decision, waiting\] Weekly usage at 92%/)
  expect(title_in(disk.files[pane_file('s3')])).toBe('Kept')
})

// ---------------------------------------------------------------- saved panes, a file each

function starts(on: any, session: string | (() => string), disk: Disk, kv: Record<string, unknown> = {}) {
  const toasts: string[] = []
  on('ui.toast', (_: unknown, e: any) => (toasts.push(String(e.text ?? e.message ?? JSON.stringify(e))), { value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.id', () => ({ value: typeof session === 'string' ? session : session() }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  use_disk(on, disk)
  shared_store(on, kv)
  mock.session(on)
  return { toasts, clock: mock.clock(on) }
}

const START = { cwd: '/', surface: 'vscode', isInteractive: true } as never

test('every change is saved in the file of its session, and no pane goes into the store', async ($, on) => {
  quiet(on, 's2')
  const disk = new_disk()
  use_disk(on, disk)
  const kv: Record<string, unknown> = {}
  shared_store(on, kv)

  await run($, [{ op: 'add', title: 'Remember me' }])

  expect(title_in(disk.files[pane_file('s2')])).toBe('Remember me')
  expect(names_in(disk, `${PANES}/panes`)).toEqual(['s2.json'])
  expect(Object.keys(kv).filter(key => key === 'saved' || key.startsWith('session:'))).toEqual([])
})

test('more than 200 panes all stay, in the order they were saved', async ($, on) => {
  const disk = new_disk()
  const panes = folder_on(disk)
  const ids = Array.from({ length: 450 }, (_, index) => `s${index}`)
  for (const id of ids) await save_session(panes, id, pane_with(id))
  expect(await list_session_ids(panes)).toEqual(ids)

  const { clock } = starts(on, 'new', disk)
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'One more' }])
  await clock.advance(1)
  expect(await list_session_ids(panes)).toEqual([...ids, 'new'])
  for (const id of ids) expect(title_in(disk.files[pane_file(id)])).toBe(id)
})

test('panes of more than 4 MiB together all stay', async () => {
  const disk = new_disk()
  const panes = folder_on(disk)
  const ids = Array.from({ length: 12 }, (_, index) => `s${index}`)
  for (const id of ids) await save_session(panes, id, pane_with(`${id} ${'x'.repeat(1024 * 1024)}`))
  expect(await list_session_ids(panes)).toEqual(ids)
  for (const id of ids) expect(title_in(disk.files[pane_file(id)])?.length).toBe(1024 * 1024 + id.length + 1)
})

// characters of one to four bytes, so that parts and ranges are cut inside some of them
const LARGE = 'aé€😀'.repeat(600_000)

test('one pane over 4 MiB is saved whole', async ($, on) => {
  const disk = new_disk()
  const { toasts } = starts(on, 'big', disk)
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Big', description: LARGE }])
  expect(JSON.parse(disk.files[pane_file('big')] ?? '').tasks.items[0].description === LARGE).toBe(true)
  expect(names_in(disk, `${PANES}/panes`)).toEqual(['big.json'])
  expect(toasts).toEqual([])
})

test('one pane over 4 MiB is loaded whole', { timeoutMs: SLOW_RUNNER_MS }, async ($, on) => {
  const pane = pane_with('Big')
  pane.tasks.items[0].description = LARGE
  const disk = new_disk({ [pane_file('big')]: JSON.stringify(pane) })
  const { toasts } = starts(on, 'big', disk)
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'More' }])
  const items = JSON.parse(disk.files[pane_file('big')] ?? '').tasks.items
  expect(items.map((item: { title: string }) => item.title)).toEqual(['Big', 'More'])
  expect(items[0].description === LARGE).toBe(true)
  expect(toasts).toEqual([])
})

test('a session id that could lead out of the folder is refused', async () => {
  const disk = new_disk()
  const panes = folder_on(disk)
  for (const id of ['', '.', '..', '../x', 'a/b', 'a\\b', '/etc/x', '.hidden', 'a.b', 'a\0b', 'a\n', 'x'.repeat(129)]) {
    expect(is_session_id(id)).toBe(false)
    await expect(save_session(panes, id, pane_with('x'))).rejects.toThrow(/is not a session id/)
    await expect(load_session(panes, id, () => undefined)).rejects.toThrow(/is not a session id/)
    await expect(delete_session(panes, id)).rejects.toThrow(/is not a session id/)
  }
  expect(disk.files).toEqual({})
  expect(is_session_id('7a036e8c-c970-4ba0-be54-431d0245fd3d')).toBe(true)
})

test('saves at the same moment each land whole, and a reader never sees part of one', async () => {
  const disk = new_disk()
  const panes = folder_on(disk)
  await save_session(panes, 'same', pane_with('start'))
  const seen: (string | undefined)[] = []
  let is_saving = true
  const reader = (async () => {
    while (is_saving) seen.push((await load_session(panes, 'same', text => void seen.push(`REPORT ${text}`)))?.tasks.items[0]?.title)
  })()
  const titles = Array.from({ length: 30 }, (_, index) => `save ${index}`)
  await Promise.all([...titles.map(title => save_session(panes, 'same', pane_with(title))), ...titles.map((title, index) => save_session(panes, `other${index}`, pane_with(title)))])
  is_saving = false
  await reader

  expect(seen.length).toBeGreaterThan(1)
  expect(seen.filter(title => title !== 'start' && !titles.includes(title ?? ''))).toEqual([])
  expect(titles).toContain(title_in(disk.files[pane_file('same')]))
  expect((await list_session_ids(panes)).length).toBe(31)
  expect(names_in(disk, `${PANES}/panes`).filter(name => name.endsWith('.tmp'))).toEqual([])
})

test('a save that fails leaves the pane as it was, is shown once, and the next change saves again', async ($, on) => {
  const disk = new_disk()
  const { toasts } = starts(on, 's5', disk)
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Saved' }])
  const before = disk.files[pane_file('s5')]

  disk.before = (call, path) => {
    if (call === 'write' && path.includes('/panes/')) throw new Error('ENOSPC: no space left')
  }
  await run($, [{ op: 'add', title: 'Lost for now' }])
  await run($, [{ op: 'add', title: 'This too' }])
  expect(disk.files[pane_file('s5')]).toBe(before)
  expect(names_in(disk, `${PANES}/panes`)).toEqual(['s5.json'])
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/The pane could not be saved: .*no space left/)

  disk.before = () => undefined
  await run($, [{ op: 'add', title: 'Works again' }])
  expect(JSON.parse(disk.files[pane_file('s5')] ?? '').tasks.items).toHaveLength(4)
})

test('a save that failed is tried once more when the session ends', async ($, on) => {
  const disk = new_disk()
  starts(on, 's5', disk)
  on('session.end', (_: unknown, e: { sessionId: string }) => ({ sessionId: e.sessionId }) as never)
  await $.session.start(START)
  disk.before = call => {
    if (call === 'rename') throw new Error('EIO')
  }
  await run($, [{ op: 'add', title: 'Late' }])
  expect(title_in(disk.files[pane_file('s5')])).toBeUndefined()
  disk.before = () => undefined
  await $.session.end({ sessionId: 's5', reason: 'other' } as never)
  expect(title_in(disk.files[pane_file('s5')])).toBe('Late')
})

for (const [kind, text] of [['half-written', '{"tasks":{"items":[{"id"'], ['empty', ''], ['not a pane', '{"other":1}'], ['null', 'null']] as const) {
  test(`a damaged pane file (${kind}) is reported and kept, never overwritten`, async ($, on) => {
    const disk = new_disk({ [pane_file('s6')]: text })
    const { toasts } = starts(on, 's6', disk)
    await $.session.start(START)
    await run($, [{ op: 'add', title: 'After' }])

    const kept = names_in(disk, `${PANES}/panes`).find(name => name.startsWith('s6.damaged-'))
    expect(kept).toBeDefined()
    expect(disk.files[`${PANES}/panes/${kept}`]).toBe(text)
    expect(toasts.filter(toast => toast.includes('damaged') && toast.includes(String(kept)))).toHaveLength(1)
    expect(title_in(disk.files[pane_file('s6')])).toBe('After')
    expect(await list_session_ids(folder_on(disk))).toEqual(['s6'])
  })
}

test('a pane file that cannot be read is reported, and nothing is saved over it', async ($, on) => {
  const text = JSON.stringify(pane_with('Out of reach'))
  const disk = new_disk({ [pane_file('s7')]: text })
  const { toasts } = starts(on, 's7', disk)
  disk.before = (call, path) => {
    if (call === 'read' && path === pane_file('s7')) throw new Error('EIO')
  }
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Meanwhile' }])
  expect(disk.files[pane_file('s7')]).toBe(text)
  expect(toasts.filter(toast => /The saved pane could not be read: .*EIO/.test(toast))).toHaveLength(1)

  // readable again: both panes are kept
  disk.before = () => undefined
  await run($, [{ op: 'add', title: 'Later' }])
  const kept = names_in(disk, `${PANES}/panes`).find(name => name.startsWith('s7.other-'))
  expect(disk.files[`${PANES}/panes/${kept}`]).toBe(text)
  expect(title_in(disk.files[pane_file('s7')])).toBe('Meanwhile')
  expect(toasts.filter(toast => toast.includes(String(kept)))).toHaveLength(1)
})

test('deleting one conversation removes its pane alone', async () => {
  const disk = new_disk()
  const panes = folder_on(disk)
  for (const id of ['a', 'b', 'ab']) await save_session(panes, id, pane_with(id))
  await delete_session(panes, 'a')
  await delete_session(panes, 'missing')
  expect(await list_session_ids(panes)).toEqual(['b', 'ab'])
})

// ---------------------------------------------------------------- panes from earlier versions

function earlier_kv(count: number): Record<string, unknown> {
  const kv: Record<string, unknown> = { 'usage-answers': { a: 'b' }, saved: Array.from({ length: count - 5 }, (_, index) => `e${index + 5}`) }
  for (let index = 0; index < count; index++) kv[`session:e${index}`] = pane_with(`earlier ${index}`)
  return kv
}

test('every pane in the store is copied to a file, those missing from the index too, and the store is not touched', async ($, on) => {
  const kv = earlier_kv(230)
  const before = JSON.stringify(kv)
  const disk = new_disk()
  const { clock, toasts } = starts(on, 'e7', disk, kv)
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'New here' }])
  await clock.advance(1)

  expect(JSON.stringify(kv)).toBe(before)
  expect((await list_session_ids(folder_on(disk))).length).toBe(230)
  for (let index = 0; index < 230; index++) {
    expect(title_in(disk.files[pane_file(`e${index}`)])).toBe(`earlier ${index}`)
    expect(disk.files[imported_file(`e${index}`)]).toBe(JSON.stringify(kv[`session:e${index}`]))
  }
  expect(JSON.parse(disk.files[pane_file('e7')] ?? '').tasks.items).toHaveLength(2)
  expect(toasts).toEqual([])
})

test('copying again changes nothing: not a pane saved since, not a deleted one', async () => {
  const kv = earlier_kv(10)
  const disk = new_disk()
  const panes = folder_on(disk)
  expect(await import_sessions(panes, earlier_on(kv))).toEqual({ copied: 10, failed: [], refused: [] })
  await save_session(panes, 'e1', pane_with('saved since'))
  await delete_session(panes, 'e2')
  const before = { ...disk.files }

  expect(await import_sessions(panes, earlier_on(kv))).toEqual({ copied: 0, failed: [], refused: [] })
  expect((await open_session(panes, 'e1', earlier_on(kv), text => { throw new Error(text) }))?.saved.tasks.items[0]?.title).toBe('saved since')
  expect(await open_session(panes, 'e2', earlier_on(kv), text => { throw new Error(text) })).toBeUndefined()
  expect(disk.files).toEqual(before)
})

test('a copy that stops at any step is finished by the next one', async () => {
  for (let stop = 1; stop <= 24; stop++) {
    const kv = earlier_kv(6)
    const disk = new_disk()
    const panes = folder_on(disk)
    let calls = 0
    disk.before = () => {
      if (++calls >= stop) throw new Error('stopped')
    }
    const first = await import_sessions(panes, earlier_on(kv))
    expect(first.failed.length).toBeGreaterThan(0)
    for (const [path, text] of Object.entries(disk.files)) {
      if (!path.endsWith('.tmp')) JSON.parse(text)
    }

    disk.before = () => undefined
    expect((await import_sessions(panes, earlier_on(kv))).failed).toEqual([])
    expect((await list_session_ids(panes)).sort()).toEqual(['e0', 'e1', 'e2', 'e3', 'e4', 'e5'])
    for (let index = 0; index < 6; index++) expect(title_in(disk.files[pane_file(`e${index}`)])).toBe(`earlier ${index}`)
  }
})

test('sessions that copy at the same moment do not undo a save', async () => {
  const kv = earlier_kv(8)
  const disk = new_disk()
  const panes = folder_on(disk)
  const saving = (async () => {
    await open_session(panes, 'e3', earlier_on(kv), text => { throw new Error(text) })
    await save_session(panes, 'e3', pane_with('worked on'))
  })()
  const done = await Promise.all([import_sessions(panes, earlier_on(kv)), import_sessions(panes, earlier_on(kv)), saving])
  expect(done[0].failed).toEqual([])
  expect(done[1].failed).toEqual([])
  expect(title_in(disk.files[pane_file('e3')])).toBe('worked on')
  expect((await list_session_ids(panes)).length).toBe(8)
})

test('a store entry that is no pane, or has no usable id, is skipped and named', async () => {
  const disk = new_disk()
  const kv = { 'session:good': pane_with('Good'), 'session:junk': 'text', 'session:../up': pane_with('Up') }
  const done = await import_sessions(folder_on(disk), earlier_on(kv))
  expect(done).toEqual({ copied: 1, failed: [], refused: ['junk', '../up'] })
  expect(names_in(disk, `${PANES}/panes`)).toEqual(['good.json'])
})

test('a store copy saved later by an earlier version is taken over when its conversation opens', async ($, on) => {
  const kv: Record<string, unknown> = { 'session:s8': pane_with('First'), saved: ['s8'] }
  const disk = new_disk()
  await import_sessions(folder_on(disk), earlier_on(kv))
  kv['session:s8'] = pane_with('Went on in the earlier version')

  const { toasts } = starts(on, 's8', disk, kv)
  await $.session.start(START)
  expect(await run($, [])).toMatch(/T.1 \[open\] Went on in the earlier version/)
  expect(title_in(disk.files[pane_file('s8')])).toBe('Went on in the earlier version')
  expect(toasts).toEqual([])
})

// ---------------------------------------------------------------- a pane already in memory

// The plugin's state in memory, which a test can fill and hand to the next one, as a reload of the plugin does.
type Memory = Record<string, { value: unknown; version: number }>

function use_memory(on: any, memory: Memory): void {
  on('state.get', (_: unknown, e: { key: string }) => ({ value: memory[e.key] ?? { value: undefined, version: 0 } }))
  on('state.set', (_: unknown, e: { key: string; value: unknown }) => {
    const version = (memory[e.key]?.version ?? 0) + 1
    memory[e.key] = { value: JSON.parse(JSON.stringify(e.value)), version }
    return { value: { isSet: true, version } }
  })
}

const memory_with = (title: string): Memory => ({ tasks: { value: pane_with(title).tasks, version: 1 } })
const titles_in = (text: string | undefined): string[] => (text === undefined ? [] : JSON.parse(text).tasks.items.map((item: { title: string }) => item.title))
const beside = (disk: Disk, id: string): string[] => names_in(disk, `${PANES}/panes`).filter(name => name.startsWith(`${id}.`) && name !== `${id}.json` && name !== `${id}.before-line-items.json`)
const QUESTION = 'There is another copy of this pane with other tasks or notes'

test('an old window that reloads the plugin keeps the newer edits of another window beside its own pane, and asks', async ($, on) => {
  const newer = JSON.stringify(pane_with('Newer edits'))
  const disk = new_disk({ [pane_file('X')]: newer, [imported_file('X')]: JSON.stringify(pane_with('First')) })
  const { toasts } = starts(on, 'X', disk, { saved: ['X'], 'session:X': pane_with('Old window') })
  use_memory(on, memory_with('Old window'))
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Next' }])

  expect(beside(disk, 'X')).toHaveLength(1)
  const kept = `${PANES}/panes/${beside(disk, 'X')[0]}`
  expect(disk.files[kept]).toBe(newer)
  expect(titles_in(disk.files[pane_file('X')])).toEqual(['Old window', QUESTION, 'Next'])
  expect(title_in(disk.files[imported_file('X')])).toBe('Old window')
  const outline = await run($, [])
  expect(outline).toMatch(/\[decision, waiting\] There is another copy of this pane/)
  expect(toasts.filter(toast => toast.includes(kept))).toHaveLength(1)
})

test('an old window that reloads the plugin replaces a file that is only the copy of its store entry, without a question', async ($, on) => {
  const first = JSON.stringify(pane_with('First'))
  const disk = new_disk({ [pane_file('X')]: first, [imported_file('X')]: first })
  const { toasts } = starts(on, 'X', disk, { saved: ['X'], 'session:X': pane_with('Went on') })
  use_memory(on, memory_with('Went on'))
  await $.session.start(START)
  expect(titles_in(disk.files[pane_file('X')])).toEqual(['Went on'])
  expect(beside(disk, 'X')).toEqual([])
  expect(toasts).toEqual([])
})

const RELOADED: Memory = {}
const RELOAD_DISK = new_disk()

test('before a reload: a change is saved, and the next save fails', async ($, on) => {
  starts(on, 'R', RELOAD_DISK)
  use_memory(on, RELOADED)
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Saved' }])
  RELOAD_DISK.before = call => {
    if (call === 'rename') throw new Error('EIO')
  }
  await run($, [{ op: 'add', title: 'Not saved' }])
  RELOAD_DISK.before = () => undefined
  expect(titles_in(RELOAD_DISK.files[pane_file('R')])).toEqual(['Saved'])
})

test('after the reload: the unsaved change is still there and is saved, with nothing set aside', async ($, on) => {
  const { toasts } = starts(on, 'R', RELOAD_DISK)
  use_memory(on, RELOADED)
  await $.session.start(START)
  expect(titles_in(RELOAD_DISK.files[pane_file('R')])).toEqual(['Saved', 'Not saved'])
  expect(beside(RELOAD_DISK, 'R')).toEqual([])
  expect(toasts).toEqual([])
})

test('after another reload: a file that another window saved meanwhile is kept beside the pane, and asked about', async ($, on) => {
  const other = JSON.stringify(pane_with('Another window'))
  put(RELOAD_DISK, pane_file('R'), other)
  starts(on, 'R', RELOAD_DISK)
  use_memory(on, RELOADED)
  await $.session.start(START)
  expect(titles_in(RELOAD_DISK.files[pane_file('R')])).toEqual(['Saved', 'Not saved', QUESTION])
  expect(beside(RELOAD_DISK, 'R').map(name => RELOAD_DISK.files[`${PANES}/panes/${name}`])).toEqual([other])
})

const UNREAD: Memory = {}
const UNREAD_DISK = new_disk({ [pane_file('U')]: JSON.stringify(pane_with('Out of reach')) })

test('before a reload: the saved pane cannot be read, and a task is added', async ($, on) => {
  starts(on, 'U', UNREAD_DISK)
  use_memory(on, UNREAD)
  UNREAD_DISK.before = (call, path) => {
    if (call === 'read' && path === pane_file('U')) throw new Error('EIO')
  }
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Meanwhile' }])
  UNREAD_DISK.before = () => undefined
  expect(titles_in(UNREAD_DISK.files[pane_file('U')])).toEqual(['Out of reach'])
})

test('after the reload: the file that was never read is kept beside the pane, and asked about', async ($, on) => {
  starts(on, 'U', UNREAD_DISK)
  use_memory(on, UNREAD)
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Later' }])
  expect(titles_in(UNREAD_DISK.files[pane_file('U')])).toEqual(['Meanwhile', QUESTION, 'Later'])
  expect(beside(UNREAD_DISK, 'U').map(name => titles_in(UNREAD_DISK.files[`${PANES}/panes/${name}`]))).toEqual([['Out of reach']])
})

test('when the conversation changes inside the process, each pane is loaded and saved as its own', async ($, on) => {
  const disk = new_disk({ [pane_file('B')]: JSON.stringify(pane_with('Of B')) })
  let session = 'A'
  const { toasts } = starts(on, () => session, disk)
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Of A' }])

  session = 'B'
  expect(await run($, [{ op: 'add', title: 'Added in B' }])).toMatch(/Of B[\s\S]*Added in B/)
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A'])
  expect(titles_in(disk.files[pane_file('B')])).toEqual(['Of B', 'Added in B'])

  session = 'A'
  await run($, [{ op: 'add', title: 'Back in A' }])
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A', 'Back in A'])
  expect(titles_in(disk.files[pane_file('B')])).toEqual(['Of B', 'Added in B'])

  // a new conversation, as after /clear, goes on with the pane and leaves the old file as it is
  session = 'C'
  await run($, [{ op: 'add', title: 'After clear' }])
  expect(titles_in(disk.files[pane_file('C')])).toEqual(['Of A', 'Back in A', 'After clear'])
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A', 'Back in A'])
  expect(toasts).toEqual([])
})

test('a change that could not be saved is saved for its own conversation when another one is opened', async ($, on) => {
  const disk = new_disk({ [pane_file('B')]: JSON.stringify(pane_with('Of B')) })
  let session = 'A'
  starts(on, () => session, disk)
  await $.session.start(START)
  disk.before = call => {
    if (call === 'rename') throw new Error('EIO')
  }
  await run($, [{ op: 'add', title: 'Of A' }])
  expect(disk.files[pane_file('A')]).toBeUndefined()
  disk.before = () => undefined

  session = 'B'
  await run($, [{ op: 'add', title: 'Added in B' }])
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A'])
  expect(titles_in(disk.files[pane_file('B')])).toEqual(['Of B', 'Added in B'])
})

test('what is added while the pane of a conversation cannot be read stays out of the one that was left', async ($, on) => {
  const disk = new_disk({ [pane_file('B')]: JSON.stringify(pane_with('Of B')) })
  let session = 'A'
  starts(on, () => session, disk)
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Of A' }])
  disk.before = (call, path) => {
    if (call === 'read' && path === pane_file('B')) throw new Error('EIO')
  }
  session = 'B'
  await run($, [{ op: 'add', title: 'Meant for B' }])
  disk.before = () => undefined
  await run($, [{ op: 'add', title: 'Later' }])
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A'])
  expect(titles_in(disk.files[pane_file('B')])).toEqual(['Meant for B', QUESTION, 'Later'])
  expect(beside(disk, 'B').map(name => titles_in(disk.files[`${PANES}/panes/${name}`]))).toEqual([['Of B']])
})

// ---------------------------------------------------------------- panes from before notes were items of the tree

const old_item = (id: string, parent: string | null, title: string, more: Record<string, unknown> = {}) =>
  ({ id, parent, kind: 'task', title, description: '', status: 'open', note: '', options: [], ...more }) as any
const old_note = (id: string, text: string, more: Record<string, unknown> = {}) => ({ id, kind: 'note', text, ...more }) as any
const old_tree = (items: any[], notes?: any[]) => ({ items: items.map((i, k) => ({ uid: k + 1, ...i })), roots: 1, counters: { uid: items.length }, ...(notes === undefined ? {} : { notes, noteCount: notes.length }) }) as any
// the outline without the uids of the notes
const without_uids = (text: string) => text.replace(/\[note \d+\]/g, '[note]')
const plain_outline = (items: any[]) => outline(tree_of(items)).map(without_uids)
const tree_lines = (state: any) => plain_outline(to_tree(state).state.items)
const words_in = (value: unknown) => JSON.stringify(value)

// Loads an old state and checks what the design asks of it: items after equal items before plus notes before minus merged notes, and a second load that changes nothing.
function loads(state: any, merged = 0) {
  const before = JSON.stringify(state)
  const { state: after, renames } = to_tree(state)
  expect(JSON.stringify(state)).toBe(before)
  expect(after.items).toHaveLength(state.items.length + (state.notes ?? []).length - merged)
  expect(after.notes).toBeUndefined()
  expect(new Set(after.items.map(i => i.uid)).size).toBe(after.items.length)
  expect(new Set(after.items.map(i => i.id)).size).toBe(after.items.length)
  // every item is reached from the top, so none is hidden
  expect(outline(tree_of(after.items)).filter(line => /^ *[TDN]\.[\d.]+ \[/.test(line))).toHaveLength(after.items.length)
  expect(to_tree(after)).toEqual({ state: after, renames: new Map() })
  const again = to_tree(JSON.parse(JSON.stringify(to_lists(after))))
  expect(again.state).toEqual(after)
  expect(JSON.stringify(again.state)).toBe(JSON.stringify(after))
  expect(again.renames).toEqual(new Map())
  return { after, renames, lines: plain_outline(after.items) }
}

test('the example of the design: plain notes go under the first task, a decision note answers its decision', () => {
  const { after, lines } = loads(
    old_tree(
      [old_item('T.1', null, 'Add export'), old_item('T.1.1', 'T.1', 'Build it'), old_item('D.1.2', 'T.1', 'CSV or JSON?', { kind: 'decision', status: 'waiting', options: ['CSV', 'JSON'] }), old_item('T.2', null, 'Fix the menu')],
      [old_note('N.1', 'Export code lives in core/'), old_note('N.2', 'D.1.2: JSON', { kind: 'decision' }), old_note('N.3', 'The menu reads a stale value')],
    ),
    1,
  )
  expect(lines).toEqual([
    'T.1 [open] Add export',
    '  T.1.1 [open] Build it',
    '  D.1.2 [decision, done] CSV or JSON? (JSON)',
    '  N.1.3 [note] Export code lives in core/',
    '  N.1.4 [note] The menu reads a stale value',
    'T.2 [open] Fix the menu',
  ])
  expect(after.items.find(i => i.id === 'D.1.2')!.description).toBe('D.1.2: JSON')
})

test('a note goes under the one task it names, else under the first one, and keeps its nesting', () => {
  const { after, renames, lines } = loads(
    old_tree(
      [old_item('D.1', null, 'First?', { kind: 'decision', status: 'waiting' }), old_item('T.2', null, 'One', { description: 'see N.2.1.1, N.10 and N.11' }), old_item('T.2.1', 'T.2', 'Step'), old_item('T.3', null, 'Two', { note: 'N.2' })],
      [
        old_note('N.1', 'names none'),
        old_note('N.2', 'about T.3', { title: 'Topic' }),
        old_note('N.2.1', 'about T.2, but nested'),
        old_note('N.2.1.1', 'deep, see N.2.1'),
        old_note('N.10', 'names T.2.1 and T.3'),
        old_note('N.11', 'x', { title: 'Of T.2.1 (T.2.1)' }),
        old_note('N.12', 'names D.1 alone'),
        old_note('N.13.4', 'its topic is gone, T.9 too, and t3.micro is no task'),
      ],
    ),
  )
  expect(lines).toEqual([
    'D.1 [decision, waiting] First?',
    'T.2 [open] One',
    '  T.2.1 [open] Step',
    '    N.2.1.1 [note] Of T.2.1 (T.2.1)',
    '  N.2.2 [note] names none',
    '  N.2.3 [note] names T.2.1 and T.3',
    '  N.2.4 [note] names D.1 alone',
    '  N.2.5 [note] its topic is gone, T.9 too, and t3.micro is no task',
    'T.3 [open] Two (N.3.1)',
    '  N.3.1 [note] Topic',
    '    N.3.1.1 [note] about T.2, but nested',
    '      N.3.1.1.1 [note] deep, see N.3.1.1',
  ])
  expect(after.items.find(i => i.id === 'T.2')!.description).toBe('see N.3.1.1.1, N.2.3 and N.2.1.1')
  expect(renames.get('N.2.1.1')).toBe('N.3.1.1.1')
})

test('a decision note answers a decision only when it names that one alone, unanswered, and no other note names it', () => {
  const decision = (id: string, more: Record<string, unknown> = {}) => old_item(id, 'T.1', `Q ${id}`, { kind: 'decision', status: 'waiting', ...more })
  const state = old_tree(
    [
      old_item('T.1', null, 'One'),
      decision('D.1.1', { description: 'Which?' }),
      decision('D.1.2', { status: 'done', note: 'A' }),
      decision('D.1.3'),
      decision('D.1.4', { status: 'dropped' }),
      decision('D.1.5'),
      old_item('T.2', null, 'Two'),
    ],
    [
      old_note('N.1', 'B, since A is slow.\nMeasured.', { kind: 'decision', title: 'Answer to D.1.1' }),
      old_note('N.1.1', 'the numbers'),
      old_note('N.2', 'D.1.2 stays A', { kind: 'decision' }),
      old_note('N.3', 'D.1.3: yes', { kind: 'decision' }),
      old_note('N.4', 'more on D.1.3'),
      old_note('N.5', 'D.1.4: no longer', { kind: 'decision' }),
      old_note('N.6', 'D.1.5 and T.2 go together', { kind: 'decision' }),
      old_note('N.7', 'Ship weekly', { kind: 'decision', title: 'Rhythm' }),
      old_note('N.8', 'Only T.2 is frozen', { kind: 'decision' }),
      old_note('N.4.1', 'under a note', { kind: 'decision' }),
      old_note('N.9', '', { kind: 'decision', title: 'No text' }),
    ],
  )
  const { after, lines } = loads(state, 2)
  expect(lines).toEqual([
    'T.1 [waiting; shows pending decision from below] One',
    '  D.1.1 [decision, done] Q D.1.1 (Answer to D.1.1)',
    '    N.1.1.1 [note] the numbers',
    '  D.1.2 [decision, done] Q D.1.2 (A)',
    '    D.1.2.1 [decision, done] D.1.2 stays A',
    '  D.1.3 [decision, waiting] Q D.1.3',
    '    D.1.3.1 [decision, done] D.1.3: yes',
    '  D.1.4 [decision, dropped] Q D.1.4 (no longer)',
    '  D.1.5 [decision, waiting] Q D.1.5',
    '  N.1.6 [note] more on D.1.3',
    '    D.1.6.1 [decision, done] under a note',
    '  D.1.7 [decision, done] Rhythm (Ship weekly)',
    '  D.1.8 [decision, done] No text',
    'T.2 [open] Two',
    '  D.2.1 [decision, done] D.1.5 and T.2 go together',
    '  D.2.2 [decision, done] Only T.2 is frozen',
  ])
  // each merged note's text is in its item
  expect(after.items.find(i => i.id === 'D.1.1')!.description).toBe('Which?\n\nAnswer to D.1.1\n\nB, since A is slow.\nMeasured.')
  expect(after.items.find(i => i.id === 'D.1.4')!.description).toBe('D.1.4: no longer')
})

test('panes with no notes, no task, no item or unusual items load whole', () => {
  // the first panes had letter ids and neither uids nor notes
  const letters = loads({ items: [old_item('a', null, 'One', { description: 'see a1' }), old_item('a1', 'a', 'Step'), old_item('b', null, 'Two')], roots: 2, counters: { a: 1 } })
  expect(letters.lines).toEqual(['T.1 [open] One', '  T.1.1 [open] Step', 'T.2 [open] Two'])
  expect(letters.after.items[0]!.description).toBe('see T.1.1')
  // then n1, n2 beside t1.1
  const lower = loads({ items: [old_item('t1', null, 'One', { note: 'n2' }), old_item('t1.1', 't1', 'Step')], roots: 1, counters: {}, notes: [old_note('n1', 'on t1.1'), old_note('n2', 'plain')], noteCount: 2 })
  expect(lower.lines).toEqual(['T.1 [open] One (N.1.2)', '  T.1.1 [open] Step', '    N.1.1.1 [note] on T.1.1', '  N.1.2 [note] plain'])

  expect(loads(old_tree([], [old_note('N.1', 'a'), old_note('N.1.1', 'b'), old_note('N.2', 'c', { kind: 'decision' })])).lines).toEqual(['N.1 [note] a', '  N.1.1 [note] b', 'D.2 [decision, done] c'])
  expect(loads(old_tree([old_item('D.1', null, 'Q', { kind: 'decision', status: 'waiting' })], [old_note('N.1', 'plain')])).lines).toEqual(['D.1 [decision, waiting] Q', 'N.2 [note] plain'])
  expect(loads(old_tree([], [])).lines).toEqual([])

  // a task saved with kind note, an item whose parent is gone, two that lie under each other, and two notes with one id
  const odd = old_tree(
    [old_item('T.1', null, 'Kept as a task', { kind: 'note', status: 'active' }), old_item('T.2', 'T.9', 'Adrift'), old_item('T.3', 'T.4', 'Round'), old_item('T.4', 'T.3', 'About')],
    [old_note('N.1', 'one'), old_note('N.1', 'two'), old_note('N.1.1', 'under one'), { id: 'N.3', kind: 'note' }],
  )
  const { lines } = loads(odd)
  expect(lines).toHaveLength(8)
  expect(lines[0]).toBe('T.1 [active] Kept as a task')
  for (const word of ['Adrift', 'Round', 'About', 'one', 'two', 'under one']) expect(lines.filter(line => line.endsWith(`] ${word}`))).toHaveLength(1)
})

test('a pane with thousands of items and notes loads whole and in time', { timeoutMs: SLOW_RUNNER_MS }, () => {
  const items = Array.from({ length: 2000 }, (_, k) => (k % 10 === 0 ? old_item(`T.${k / 10 + 1}`, null, `Task ${k}`) : old_item(`T.${Math.floor(k / 10) + 1}.${k % 10}`, `T.${Math.floor(k / 10) + 1}`, `Step ${k}`)))
  const notes = Array.from({ length: 3000 }, (_, k) => old_note(k % 3 === 2 ? `N.${k - 1}.1` : `N.${k + 1}`, `Text ${k} on T.${(k % 200) + 1} ${'x'.repeat(200)}`, k % 7 === 0 ? { kind: 'decision' } : { title: `Note ${k}` }))
  const start = Date.now()
  const { after } = loads(old_tree(items, notes))
  expect(Date.now() - start).toBeLessThan(SLOW_RUNNER_MS)
  const text = words_in(after.items)
  for (let k = 0; k < notes.length; k += 97) expect(text).toContain(`Text ${k} on`)
})

test('comments, explanations, answers and settings of an old pane stay, and open rows follow their notes', () => {
  const old = {
    tasks: old_tree([old_item('T.1', null, 'One', { comments: [{ by: 'person', text: 'see N.1' }], explanation: 'why N.1', status: 'done' })], [old_note('N.1', 'a')]),
    expanded: ['T.1', 'N.1'],
    folded: ['N.1'],
    showDone: false,
    noteKind: 'decision' as const,
    asked: ['x'],
  }
  old.tasks.pendingDelete = ['T.1']
  const saved = migrate_saved(old)
  expect(saved).toMatchObject({ expanded: ['T.1', 'N.1.1'], folded: ['N.1.1'], showDone: false, noteKind: 'decision', asked: ['x'] })
  expect(saved.tasks.items[0]).toMatchObject({ comments: [{ by: 'person', text: 'see N.1.1' }], explanation: 'why N.1.1', status: 'done' })
  expect(saved.tasks.pendingDelete).toEqual(['T.1'])
  expect(migrate_saved(saved)).toBe(saved)
})

// What 0.61.2 does with the saved form: it renumbers the items, and spreads every item and note it changes.
const older_window = (saved: any, change: (state: any) => void): any => {
  const state = JSON.parse(JSON.stringify(saved))
  change(state)
  return { items: state.items, roots: state.roots, counters: state.counters, notes: state.notes, noteCount: state.noteCount }
}

test('a window on 0.61.2 sees every note of a pane this version saved, and what it changes is taken over', () => {
  const tree = apply(EMPTY, [
    { op: 'add', title: 'One' },
    { op: 'add', parent: 'T.1', title: 'Step' },
    { op: 'note', parent: 'T.1.1', title: 'On the step', text: 'a' },
    { op: 'note', parent: 'N.1.1.1', text: 'nested' },
    { op: 'note', parent: 'N.1.1.1', kind: 'decision', text: 'made here' },
    { op: 'note', parent: '', title: 'Whole', text: 'c' },
    { op: 'add', parent: 'T.1', title: 'After the note, see N.1.2' },
    { op: 'add', title: 'Two' },
  ]).state
  const saved = to_lists(tree)
  // its cards: tasks and decisions as a tree without gaps in the parents, and each note once
  expect(saved.items.map(i => `${i.id} under ${i.parent}`)).toEqual(['T.1 under null', 'T.1.1 under T.1', 'D.1.1.1.2 under T.1.1', 'T.1.3 under T.1', 'T.2 under null'])
  expect(saved.notes!.map(n => `${n.id} ${n.title ?? ''} ${n.text}`)).toEqual(['N.1.1.1 On the step a', 'N.1.1.1.1  nested', 'N.1.2 Whole c'])
  expect(to_lists(saved)).toBe(saved)
  // the number after noteCount is free, also as the start of another note's id
  expect(saved.noteCount).toBe(1)

  // nothing changed there, apart from the ids it closed up
  const renumbered = older_window(saved, s => {
    s.items.find((i: any) => i.id === 'T.1.3').id = 'T.1.2'
    s.items.find((i: any) => i.id === 'D.1.1.1.2').id = 'D.1.1.1'
  })
  expect(tree_lines(renumbered)).toEqual(plain_outline(tree.items))

  // it adds, moves, removes and rewrites notes, and deletes a task with a note under it
  const changed = older_window(saved, s => {
    s.notes.push({ id: 'N.2', kind: 'note', text: 'new, on T.2' }, { id: 'N.2.1', kind: 'decision', text: 'under the new one' }, { id: 'N.3', kind: 'note', text: 'plain' })
    s.notes.find((n: any) => n.id === 'N.1.2').id = 'N.2.2'
    s.notes.find((n: any) => n.id === 'N.1.1.1').text = 'rewritten'
    s.items = s.items.filter((i: any) => !['T.1.1', 'D.1.1.1.2'].includes(i.id))
    s.noteCount = 3
  })
  expect(tree_lines(changed)).toEqual([
    'T.1 [open] One',
    '  T.1.1 [open] After the note, see N.2.1.2',
    '  N.1.2 [note] On the step',
    '    N.1.2.1 [note] nested',
    '  N.1.3 [note] plain',
    'T.2 [open] Two',
    '  N.2.1 [note] new, on T.2',
    '    D.2.1.1 [decision, done] under the new one',
    '    N.2.1.2 [note] Whole',
  ])
  expect(to_tree(changed).state.items.find(i => i.id === 'N.1.2')!.description).toBe('rewritten')
})

test('the file of the earlier layout is kept beside the pane once, is never taken for a pane, and goes with the conversation', async ($, on) => {
  const old = pane_with('First')
  old.tasks.notes = [old_note('N.1', 'keep me')]
  const text = JSON.stringify(old, null, 1)
  const kept = `${PANES}/panes/old.before-line-items.json`
  const disk = new_disk({ [pane_file('old')]: text })
  const { toasts } = starts(on, 'old', disk)
  await $.session.start(START)
  await run($, [])
  // reading the pane writes nothing
  expect(disk.files[pane_file('old')]).toBe(text)
  expect(disk.files[kept]).toBeUndefined()

  await run($, [{ op: 'add', title: 'More' }])
  expect(disk.files[kept]).toBe(text)
  expect(JSON.parse(disk.files[pane_file('old')]!).tasks).toMatchObject({ counters: { layout: LAYOUT }, notes: [{ id: 'N.1.1', text: 'keep me' }] })
  await run($, [{ op: 'remove', id: 'N.1.1', uid: 2 }])
  expect(disk.files[kept]).toBe(text)
  expect(toasts).toEqual([])

  // a pane an older window saved over it does not replace the copy
  const panes = folder_on(disk)
  put(disk, pane_file('old'), JSON.stringify(pane_with('Older')))
  await save_session(panes, 'old', pane_with('Newest'))
  expect(disk.files[kept]).toBe(text)

  await remove_dead_drafts(panes, Date.now() + 2 * 24 * 60 * 60 * 1000)
  expect(await list_session_ids(panes)).toEqual(['old'])
  expect(disk.files[kept]).toBe(text)
  await delete_session(panes, 'old')
  expect(names_in(disk, `${PANES}/panes`)).toEqual([])
})

test('a pane is not saved in the new layout while the old file cannot be kept', async () => {
  const text = JSON.stringify(pane_with('First'))
  const disk = new_disk({ [pane_file('A')]: text })
  disk.before = (call, path) => {
    if (call === 'link' && path.includes('before-line-items')) throw new Error('ENOSPC')
  }
  await expect(save_session(folder_on(disk), 'A', pane_with('Second'))).rejects.toThrow('ENOSPC')
  expect(disk.files[pane_file('A')]).toBe(text)
  expect(names_in(disk, `${PANES}/panes`)).toEqual(['A.json'])
  // a pane saved in this layout from the start has no copy
  disk.before = () => undefined
  await save_session(folder_on(disk), 'B', pane_with('New'))
  await save_session(folder_on(disk), 'B', pane_with('Newer'))
  expect(beside(disk, 'B')).toEqual([])
  expect(disk.files[`${PANES}/panes/B.before-line-items.json`]).toBeUndefined()
})

test('Claude is told the new note ids when an old pane opens, and nothing of them the next time', async ($, on) => {
  const old = pane_with('First')
  old.tasks.notes = [old_note('N.1', 'keep me')]
  const disk = new_disk({ [pane_file('old')]: JSON.stringify(old) })
  let session = 'old'
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.id', () => ({ value: session }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  use_disk(on, disk)
  shared_store(on, {})
  mock.clock(on)
  const rows = mock.session(on)
  await $.session.start(START)
  expect(words_in(rows.appended())).toMatch(/so their ids changed: N.1 → N.1.1\./)
  await run($, [{ op: 'add', title: 'More' }])
  const told = rows.appended().length
  session = 'other'
  await run($, [])
  session = 'old'
  await run($, [])
  const later = words_in(rows.appended().slice(told))
  expect(later).toMatch(/restored after a restart/)
  expect(later).not.toMatch(/ids changed/)
})

test('a window that reloads the plugin from 0.61 with a pane in memory keeps its notes, files them, and keeps the old file', async ($, on) => {
  const pane = pane_with('First')
  pane.tasks.notes = [old_note('N.1', 'keep me'), old_note('N.2', 'on T.1', { kind: 'decision' })]
  const text = JSON.stringify(pane)
  const disk = new_disk({ [pane_file('X')]: text })
  const { toasts } = starts(on, 'X', disk)
  use_memory(on, { tasks: { value: pane.tasks, version: 1 } })
  await $.session.start(START)
  expect(await run($, [])).toMatch(/T.1 \[open\] First\n  N.1.1 \[note \d+\] keep me\n  D.1.2 \[decision, done\] on T.1/)
  expect(JSON.parse(disk.files[pane_file('X')]!).tasks.notes).toMatchObject([{ id: 'N.1.1', text: 'keep me' }])
  expect(disk.files[`${PANES}/panes/X.before-line-items.json`]).toBe(text)
  expect(beside(disk, 'X')).toEqual([])
  expect(toasts).toEqual([])
})

// ---------------------------------------------------------------- the rules that keep the tree ordered and shallow

test('one task is active at a time, its parents aside, and the answer names the other', () => {
  const start = apply(EMPTY, [
    { op: 'add', title: 'One', status: 'active' },
    { op: 'add', parent: 'T.1', title: 'Step', status: 'active' },
    { op: 'add', title: 'Two', status: 'active' },
  ])
  expect(start.state.items.map(i => i.status)).toEqual(['active', 'active', 'open'])
  expect(start.lines.at(-1)).toBe('T.2 not set active: T.1 (One) is active, and one task is active at a time; set that one done, waiting or open first')
  const refused = apply(start.state, [{ op: 'update', id: 'T.2', status: 'active', note: 'soon' }])
  expect(refused.state.items[2]).toMatchObject({ status: 'open', note: 'soon' })
  // moved under the active one it is a step of it, and a second step is still refused
  const moved = apply(start.state, [{ op: 'update', id: 'T.2', status: 'active', parent: 'T.1' }])
  expect(moved.lines.join('\n')).toMatch(/T.1.2 not set active: T.1.1 \(Step\) is active/)
  const next = apply(start.state, [{ op: 'update', id: 'T.1.1', status: 'done' }, { op: 'update', id: 'T.1', status: 'waiting' }, { op: 'update', id: 'T.2', status: 'active' }])
  expect(next.state.items.map(i => i.status)).toEqual(['waiting', 'done', 'active'])
  // rows the plugin keeps itself, and what an old pane has active already, stand
  const kept = apply(start.state, [{ op: 'add', title: 'Run', status: 'active', ref: 'bg:1' }]).state
  expect(kept.items.at(-1)!.status).toBe('active')
  const clicked = pane_act({ tasks: start.state, expanded: [], showDone: true }, { type: 'run', id: 'T.2' }, CLAUDE_CODE_HOST)
  expect(clicked.saved.tasks.items[2]!.status).toBe('open')
  expect(clicked.effects).toEqual([{ type: 'submit', text: 'T.2 (Two): start working on this task now. T.1 (One) is still active: set it done, waiting or open, then set T.2 active.' }])
})

test('an item too deep is refused with the place where it fits; the depth is a setting', () => {
  const chain = (n: number): any[] => Array.from({ length: n }, (_, k) => ({ op: 'add', title: `L${k + 1}`, ...(k === 0 ? {} : { parent: `T${'.1'.repeat(k)}` }) }))
  const deep = apply(EMPTY, chain(6))
  expect(deep.state.items).toHaveLength(5)
  expect(deep.lines.at(-1)).toBe('skipped "L6": items nest at most 4 levels below a top task; it fits under T.1.1.1.1 (L4)')
  expect(apply(deep.state, [{ op: 'note', parent: 'T.1.1.1.1.1', text: 'x' }]).lines[0]).toMatch(/skipped note "x": .*fits under T.1.1.1.1 /)
  // a note the plugin files is a leaf and exempt
  const filed = apply(apply(deep.state, [{ op: 'update', id: 'T.1.1.1.1.1', status: 'active' }]).state, [{ op: 'note', text: 'filed' }])
  expect(filed.lines).toEqual(['added N.1.1.1.1.1.1 [note 6] under T.1.1.1.1.1 (L5)'])

  const branch = apply(deep.state, [{ op: 'add', title: 'B' }, { op: 'add', parent: 'T.2', title: 'B1' }]).state
  expect(apply(branch, [{ op: 'update', id: 'T.2', parent: 'T.1.1.1.1' }]).lines[0]).toMatch(/skipped: T.2 not moved under T.1.1.1.1: .*it fits under T.1.1.1 /)
  const set = pane_act({ tasks: branch, expanded: [], showDone: true }, { type: 'setting', key: 'maxDepth', value: 2 }, CLAUDE_CODE_HOST).saved
  // what lies deeper already stays, and can be worked on
  expect(set.tasks.items).toHaveLength(7)
  const lower = apply(set.tasks, [{ op: 'update', id: 'T.1.1.1.1', title: 'L4b' }, { op: 'add', parent: 'T.1.1.1', title: 'No' }, { op: 'update', id: 'T.1.1.1.1', parent: 'T.1.1.1', position: 1 }])
  expect(lower.lines).toEqual(['updated T.1.1.1.1', 'skipped "No": items nest at most 2 levels below a top task; it fits under T.1.1 (L2)', 'updated T.1.1.1.1'])
  expect(lower.state.maxDepth).toBe(2)
  expect(to_tree(to_lists(lower.state)).state.maxDepth).toBe(2)
})

test('several ops of one call name notes by the ids from before it, so no other note is removed or rewritten', () => {
  const s = apply(EMPTY, ['a', 'b', 'c', 'd'].map(text => ({ op: 'note', text }) as const)).state
  const done = apply(s, [{ op: 'remove', id: 'N.1', uid: 1 }, { op: 'remove', id: 'N.2', uid: 2 }, { op: 'update', id: 'N.4', uid: 4, note: 'D' }, { op: 'remove', id: 'N.1', uid: 1 }])
  expect(done.state.items.map(i => i.description)).toEqual(['c', 'D'])
  expect(done.lines.at(-1)).toMatch(/skipped: no item N.1 \(removed above\)/)
  // a decision under a removed note moves up
  const under = apply(s, [{ op: 'note', kind: 'decision', parent: 'N.2', text: 'made' }, { op: 'remove', id: 'N.2', uid: 2 }]).state
  expect(under.items.map(i => `${i.id} ${i.kind}`)).toEqual(['N.1 note', 'N.2 note', 'N.3 note', 'D.4 decision'])
  // the view's second click for the same note finds another one there
  const pane = { tasks: s, expanded: [], showDone: true }
  const once = pane_act(pane, { type: 'removeNote', id: 'N.1', uid: 1 }, CLAUDE_CODE_HOST).saved
  expect(pane_act(once, { type: 'removeNote', id: 'N.1', uid: 1 }, CLAUDE_CODE_HOST)).toEqual({ saved: once, effects: [] })
})

// ---------------------------------------------------------------- no note is lost through an id that moved

const ids_of = (state: any) => state.items.map((i: any) => `${i.id} ${i.title}`)
// T.1 with the notes one to four (uids 2 to 5), and T.2 (uid 6)
const four_notes = () => apply(EMPTY, [{ op: 'add', title: 'Work' }, ...['one', 'two', 'three', 'four'].map(title => ({ op: 'note', parent: 'T.1', title, text: `${title} body` }) as const), { op: 'add', parent: '', title: 'Other' }]).state
const saved_as = (tasks: any) => ({ tasks, expanded: [], showDone: true }) as any

test('a confirmed delete removes what the request showed; what came under it since moves up and stays', () => {
  // filed there by this version when it opened the pane
  const old = { ...old_tree([old_item('T.1', null, 'Old work'), old_item('T.2', null, 'Rest')], [old_note('N.1', 'the wishes, for T.1')]), pendingDelete: ['T.1'] }
  const opened = to_tree(old).state
  expect(ids_of(opened)).toEqual(['T.1 Old work', 'T.2 Rest', 'N.1.1 '])
  expect(delete_request(opened)).toBe('T.1 (Old work). What is not part of the request stays: 1 note.')
  const done = confirm_delete(opened)
  expect(done.deleted.map(i => i.id)).toEqual(['T.1'])
  expect(done.state.items.map(i => `${i.id} ${i.title}${i.description}`)).toEqual(['T.1 Rest', 'N.1.1 the wishes, for T.1'])
  // with nothing else in the pane the note stands at the top
  expect(ids_of(confirm_delete(to_tree({ ...old, items: old.items.slice(0, 1) }).state).state)).toEqual(['N.1 '])

  // the answer of a decision that was to go stays a decision of its own
  const asked = { ...old_tree([old_item('T.1', null, 'Work'), old_item('D.1.1', 'T.1', 'Which?', { kind: 'decision', status: 'waiting' })], [old_note('N.1', 'D.1.1: the second, since it is quick', { kind: 'decision' })]), pendingDelete: ['D.1.1'] }
  expect(JSON.stringify(confirm_delete(to_tree(asked).state).state)).toMatch(/the second, since it is quick/)

  // added after the request, under a step of it, with work of its own below
  let s = apply(EMPTY, [{ op: 'add', title: 'Keep' }, { op: 'add', parent: 'T.1', title: 'Go' }, { op: 'add', parent: 'T.1.1', title: 'Step' }, { op: 'note', parent: 'T.1.1', title: 'shown', text: 'x' }, { op: 'delete', ids: ['T.1.1'] }]).state
  expect(delete_request(s)).toBe('T.1.1 (Go), with 1 task and 1 note under it.')
  s = apply(s, [{ op: 'note', parent: 'T.1.1.1', title: 'late', text: 'y' }, { op: 'note', parent: 'N.1.1.1.1', title: 'under late', text: 'z' }, { op: 'add', kind: 'decision', parent: 'N.1.1.2', title: 'late too', options: ['a'] }]).state
  expect(delete_request(to_lists(s))).toBe('T.1.1 (Go), with 1 task and 1 note under it. What is not part of the request stays: 1 decision and 2 notes.')
  const pressed = pane_act(saved_as(s), { type: 'confirmDelete' }, CLAUDE_CODE_HOST)
  expect(ids_of(pressed.saved.tasks)).toEqual(['T.1 Keep', 'N.1.1 late', 'N.1.1.1 under late', 'D.1.2 late too'])
  expect(pressed.effects).toEqual([{ type: 'tell', text: 'The person confirmed deleting T.1.1, T.1.1.1, N.1.1.2 from the conversation pane; they are gone. This renumbered N.1.1.1.1 → N.1.1, D.1.1.2.1 → D.1.2 (with what is under them).' }])
})

test('a step that came under a task after the request takes its place, and the folds still follow', () => {
  const s = apply(EMPTY, [{ op: 'add', title: 'Rest' }, { op: 'add', title: 'Go', status: 'done' }, { op: 'delete', ids: ['T.2'] }, { op: 'add', parent: 'T.2', title: 'Late', status: 'done' }, { op: 'add', parent: 'T.2.1', title: 'Late step', status: 'done' }]).state
  const pressed = pane_act({ ...saved_as(s), folded: ['T.2.1'] }, { type: 'confirmDelete' }, CLAUDE_CODE_HOST).saved
  expect(ids_of(pressed.tasks)).toEqual(['T.1 Rest', 'T.2 Late', 'T.2.1 Late step'])
  expect(pressed.folded).toEqual(['T.2'])
})

test('a click on Delete covers the request as the view drew it, not what was added to it since', () => {
  const drawn = apply(four_notes(), [{ op: 'delete', ids: ['N.1.1'] }]).state
  const now = apply(drawn, [{ op: 'delete', ids: ['N.1.3'] }]).state
  const click = as_drawn({ type: 'confirmDelete' }, to_lists(drawn))
  expect(click).toEqual({ type: 'confirmDelete', uids: [2] })
  const { saved } = pane_act(saved_as(now), click, CLAUDE_CODE_HOST)
  expect(ids_of(saved.tasks)).toEqual(['T.1 Work', 'N.1.1 two', 'N.1.2 three', 'N.1.3 four', 'T.2 Other'])
  expect(saved.tasks.pendingDelete).toEqual(['N.1.2'])
})

test('the ops of one call name items by the ids from before it, after a move and an add in between too', () => {
  const s = four_notes()
  // regrouped and cleaned up in one call
  const moved = apply(s, [{ op: 'update', id: 'N.1.1', parent: 'T.2' }, { op: 'remove', id: 'N.1.3', uid: 4 }, { op: 'update', id: 'N.1.2', uid: 3, note: 'two, rewritten' }])
  expect(moved.state.items.map(i => `${i.id} ${i.title}: ${i.description}`)).toEqual(['T.1 Work: ', 'N.1.1 two: two, rewritten', 'N.1.2 four: four body', 'T.2 Other: ', 'N.2.1 one: one body'])
  // placed first, so the rest moves down
  const placed = apply(s, [{ op: 'note', parent: 'T.1', position: 1, title: 'zero', text: '' }, { op: 'remove', id: 'N.1.1', uid: 2 }, { op: 'update', id: 'N.1.5', title: 'free before, so there is none' }])
  expect(ids_of(placed.state)).toEqual(['T.1 Work', 'N.1.1 zero', 'N.1.2 two', 'N.1.3 three', 'N.1.4 four', 'T.2 Other'])
  // a task or decision as well, by either letter, as id, as parent and in a request to delete
  const tasks = apply(EMPTY, [{ op: 'add', title: 'A' }, { op: 'add', title: 'B' }, { op: 'add', kind: 'decision', title: 'C?', options: ['x'] }]).state
  const all = apply(tasks, [{ op: 'add', title: 'First', position: 1 }, { op: 'update', id: 'T.2', status: 'done' }, { op: 'update', id: 'T.3', note: 'x' }, { op: 'note', parent: 'T.1', title: 'of A', text: '' }, { op: 'delete', ids: ['T.1'] }])
  expect(all.state.items.map(i => `${i.id} ${i.title} ${i.status} ${i.note}`.trim())).toEqual(['T.1 First open', 'T.2 A open', 'T.3 B done', 'D.4 C? waiting x', 'N.2.1 of A done'])
  expect(all.state.pendingDelete).toEqual(['T.2', 'N.2.1'])
  // an id that was free before the call is the item the call added
  expect(ids_of(apply(tasks, [{ op: 'add', title: 'D' }, { op: 'add', parent: 'T.4', title: 'D1' }]).state).at(-1)).toBe('T.4.1 D1')
})

test('an id that the call gave out stays with its item for the rest of the call', () => {
  const old = (n: number) => apply(EMPTY, Array.from({ length: n }, (_, k) => ({ op: 'add', title: `old${k + 1}` }) as const)).state
  // a new section, and the tasks that go into it
  const section = apply(old(4), [{ op: 'add', title: 'SECTION' }, { op: 'update', id: 'T.1', parent: 'T.5' }, { op: 'update', id: 'T.2', parent: 'T.5' }])
  expect(ids_of(section.state)).toEqual(expect.arrayContaining(['T.1 old3', 'T.2 old4', 'T.3 SECTION', 'T.3.1 old1', 'T.3.2 old2']))
  const first = apply(old(2), [{ op: 'add', title: 'NEW' }, { op: 'add', title: 'FIRST', position: 1 }, { op: 'update', id: 'T.3', status: 'done', note: 'x' }])
  expect(first.state.items.map(i => `${i.id} ${i.title} ${i.status} ${i.note}`.trim())).toEqual(['T.1 FIRST open', 'T.2 old1 open', 'T.3 old2 open', 'T.4 NEW done x'])
  // notes, and by the letter of another kind
  const topic = apply(four_notes(), [{ op: 'note', parent: 'T.1', title: 'topic', text: '' }, { op: 'remove', id: 'N.1.1', uid: 2 }, { op: 'note', parent: 'N.1.5', title: 'below', text: '' }])
  expect(topic.lines.at(-1)).toMatch(/^added N.1.4.1 \[note \d+\] under N.1.4 \(topic\)$/)
  const asked = apply(old(1), [{ op: 'add', kind: 'decision', title: 'Q?', options: ['a'] }, { op: 'add', title: 'FIRST', position: 1 }, { op: 'update', id: 'T.2', note: 'answer' }])
  expect(asked.state.items.find(i => i.note === 'answer')!.title).toBe('Q?')
  // a move gives an id out too, and the later of two holds
  const moved = apply(old(3), [{ op: 'update', id: 'T.3', parent: 'T.1' }, { op: 'add', parent: 'T.1', title: 'before it', position: 1 }, { op: 'update', id: 'T.1.1', status: 'done' }])
  expect(moved.state.items.find(i => i.status === 'done')!.title).toBe('before it')
  const kept = apply(old(3), [{ op: 'update', id: 'T.3', parent: 'T.1' }, { op: 'add', title: 'FIRST', position: 1 }, { op: 'update', id: 'T.1.1', status: 'done' }])
  expect(kept.state.items.find(i => i.status === 'done')!.title).toBe('old3')
  const twice = apply(old(2), [{ op: 'add', title: 'A' }, { op: 'add', title: 'B', position: 3 }, { op: 'update', id: 'T.3', status: 'done' }])
  expect(twice.state.items.find(i => i.status === 'done')!.title).toBe('B')
  // an item put first has an id that was taken, which the answer shows by the parent
  expect(apply(old(2), [{ op: 'add', title: 'FIRST', position: 1 }, { op: 'add', parent: 'T.1', title: 'child' }]).lines.at(-1)).toBe('added T.2.1 under T.2 (old1)')
  expect(TOOL_DESCRIPTION).toMatch(/All ops of a call name items by the ids from before it/)
})

test('a request to delete follows its notes over a window on 0.61.2', () => {
  const staged = (id: string) => to_lists(apply(four_notes(), [{ op: 'delete', ids: [id] }]).state)
  const removed = older_window(staged('N.1.1'), s => (s.notes = s.notes.filter((n: any) => n.id !== 'N.1.1')))
  const request = (saved: any, pendingDelete: string[]) => to_tree({ ...saved, pendingDelete }).state
  expect(request(removed, ['N.1.1']).pendingDelete).toBeUndefined()
  // the last one removed, and a new one that got its id
  const taken = older_window(staged('N.1.4'), s => {
    s.notes = [...s.notes.filter((n: any) => n.id !== 'N.1.4'), { id: 'N.1.4', kind: 'note', text: 'new' }]
  })
  expect(request(taken, ['N.1.4']).pendingDelete).toBeUndefined()
  // moved, and among others that shift
  const moved = request(older_window(staged('N.1.3'), s => {
    s.notes.find((n: any) => n.id === 'N.1.3').id = 'N.2'
    s.notes = s.notes.filter((n: any) => n.id !== 'N.1.1')
  }), ['N.1.3'])
  expect(moved.items.filter(i => moved.pendingDelete?.includes(i.id)).map(i => i.title)).toEqual(['three'])
  expect(to_tree(staged('N.1.3')).state.pendingDelete).toEqual(['N.1.3'])
})

test('a pane whose items lie under each other in a circle opens with all of them, and no function of the tree loops on it', () => {
  const circle = old_tree([old_item('T.1', 'T.2', 'a', { status: 'done' }), old_item('T.2', 'T.1', 'b', { status: 'active' }), old_item('T.3', 'T.1', 'c', { status: 'done' }), old_item('T.4', 'T.4', 'd', { status: 'done' })])
  const { state } = to_tree({ ...circle, pendingDelete: ['T.1', 'T.2'] })
  expect(outline(tree_of(state.items)).map(line => line.replace(/^ *\S+ .*\] /, '')).sort()).toEqual(['a', 'b', 'c', 'd'])
  expect(confirm_delete(state).state.items.map(i => i.title).sort()).toEqual(['c', 'd'])
  // as it came
  confirm_delete({ ...circle, pendingDelete: ['T.1', 'T.2'] })
  confirm_delete({ ...circle, pendingDelete: ['T.1'] })
  delete_request({ ...circle, pendingDelete: ['T.1', 'T.2'] })
  subagent_brief({ ...circle, maxDepth: 0 })
  with_tasks(saved_as(circle), s => apply(s, [{ op: 'update', id: 'T.1', status: 'done' }]).state, CLAUDE_CODE_HOST)
  apply(circle, [{ op: 'update', id: 'T.3', parent: '' }])
  pick_handoff(circle, ['T.1'])
  issue_draft(circle, circle.items[0])
})

test('a confirmed delete keeps the folds of the items that take the ids over', async ($, on) => {
  const pane = pane_with('Clutter')
  pane.tasks.items.push(old_item('T.2', null, 'Current', { uid: 8 }), old_item('T.2.1', 'T.2', 'Step', { uid: 9 }))
  Object.assign(pane, { expanded: ['T.1', 'T.2'], folded: ['T.2'] })
  pane.tasks.pendingDelete = ['T.1']
  const disk = new_disk({ [pane_file('X')]: JSON.stringify(pane) })
  starts(on, 'X', disk)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'delete-tasks-yes' })
  await ui.unmount()
  await run($, [{ op: 'update', id: 'T.1', note: 'x' }])
  expect(JSON.parse(disk.files[pane_file('X')]!)).toMatchObject({ expanded: ['T.1'], folded: ['T.1'] })
})

test('a handoff names items by the ids from before its call too', async ($, on) => {
  quiet(on, 'src')
  mock.store(on)
  mock.clock(on, { now: 1000 })
  on('session.cwd', () => ({ value: '/r' }))
  on('session.surfaces', () => ({ value: ['vscode'] }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  await run($, [{ op: 'add', title: 'Work' }, { op: 'note', parent: 'T.1', title: 'one', text: '' }, { op: 'note', parent: 'T.1', title: 'two', text: '' }, { op: 'note', parent: 'T.1', title: 'three', text: '' }])
  const said = await run($, [{ op: 'remove', id: 'N.1.1', uid: 2 }, { op: 'handoff', text: 'Go', ids: ['N.1.3'] }])
  expect(said).toMatch(/N.1.2 load into its pane then/)
})

test('Claude is told the ids that a click of the person moved', async ($, on) => {
  const note = pane_act(saved_as(four_notes()), { type: 'removeNote', id: 'N.1.2', uid: 3 }, CLAUDE_CODE_HOST)
  expect(note.effects).toEqual([{ type: 'tell', text: 'The person removed note N.1.2 from the conversation pane. This renumbered N.1.3 → N.1.2, N.1.4 → N.1.3 (with what is under them).' }])
  expect(pane_act(saved_as(four_notes()), { type: 'removeNote', id: 'N.1.4', uid: 5 }, CLAUDE_CODE_HOST).effects).toEqual([{ type: 'tell', text: 'The person removed note N.1.4 from the conversation pane.' }])
  // the clicks that move nothing
  for (const action of [{ type: 'addTask', text: 'New' }, { type: 'addNote', text: 'New' }, { type: 'done', id: 'T.1' }, { type: 'drop', id: 'T.1' }, { type: 'run', id: 'T.1' }, { type: 'comment', id: 'T.1', text: 'x' }, { type: 'keepDelete' }] as const) {
    const before = four_notes()
    expect(ids_of(pane_act(saved_as(before), action, CLAUDE_CODE_HOST).saved.tasks).slice(0, 5)).toEqual(ids_of(before).slice(0, 5))
  }

  // the plugin's own pane; two presses before it is drawn again remove the two notes that were pressed
  quiet(on)
  const rows = mock.session(on)
  await run($, [{ op: 'add', title: 'Work' }, ...['one', 'two', 'three'].map(title => ({ op: 'note', parent: 'T.1', title, text: '' })), { op: 'add', parent: '', title: 'Clutter' }, { op: 'add', title: 'Last' }, { op: 'delete', ids: ['T.2'] }])
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await Promise.all([ui.press({ key: 'acts-2', ...link_to('unnote/2') }), ui.press({ key: 'acts-3', ...link_to('unnote/3') })])
  expect(await run($, [])).toMatch(/T.1 \[open\] Work\n  N.1.1 \[note 4\] three\nT.2/)
  await ui.press({ key: 'delete-tasks-yes' })
  await ui.unmount()
  const told = JSON.stringify(rows.appended())
  expect(told).toMatch(/removed note N.1.1 from the conversation pane. This renumbered N.1.2 → N.1.1, N.1.3 → N.1.2/)
  expect(told).toMatch(/confirmed deleting T.2 from the conversation pane; they are gone. This renumbered T.3 → T.2/)
})

test('two quick clicks on the view remove the two notes that were drawn', () => {
  const s = four_notes()
  const once = pane_act(saved_as(s), { type: 'removeNote', id: 'N.1.1', uid: 2 }, CLAUDE_CODE_HOST).saved
  const twice = pane_act(once, as_drawn({ type: 'removeNote', id: 'N.1.2' }, to_lists(s)), CLAUDE_CODE_HOST)
  expect(ids_of(twice.saved.tasks)).toEqual(['T.1 Work', 'N.1.1 three', 'N.1.2 four', 'T.2 Other'])
  expect(twice.effects[0]).toMatchObject({ text: expect.stringMatching(/removed note N.1.1 /) })
})

test('an id from before a renumbering changes and removes no other note', () => {
  // N.1.3 was "three" (uid 4) until another agent removed "one"
  const s = apply(four_notes(), [{ op: 'remove', id: 'N.1.1', uid: 2 }]).state
  const refused = (op: any): string => {
    const done = apply(s, [op])
    expect(done.state).toEqual(s)
    expect(done.lines).toHaveLength(1)
    return done.lines[0]!
  }
  expect(refused({ op: 'update', id: 'N.1.3', uid: 4, note: 'three, more' })).toBe('skipped: N.1.3 is unchanged. It is now "four" (uid 5), and uid 4 is N.1.2 "three"')
  expect(refused({ op: 'remove', id: 'N.1.3', uid: 4 })).toMatch(/uid 4 is N.1.2 "three"/)
  expect(refused({ op: 'update', id: 'N.1.3', uid: 4, note: 'x', parent: 'T.2' })).toMatch(/unchanged/)
  expect(refused({ op: 'update', id: 'N.1.4', uid: 5, title: 'x' })).toBe('skipped: no item N.1.4; uid 5 is N.1.3 "four"')
  expect(refused({ op: 'remove', id: 'N.1.1', uid: 2 })).toMatch(/It is now "two" \(uid 3\), and no item has uid 2 any more/)
  // without a uid the answer says which note it is, and how to go on
  const ask = 'skipped: N.1.3 is unchanged. Ids move, so rewriting or removing a note takes its uid too: N.1.3 is now "four"; give uid 5 if that is the one you mean'
  for (const op of [{ op: 'update', note: 'x' }, { op: 'update', description: 'x' }, { op: 'update', title: 'x' }, { op: 'remove' }]) expect(refused({ ...op, id: 'N.1.3' })).toBe(ask)

  // with it, a note is rewritten, retitled and removed; a move, or a title sent along unchanged, needs none
  const done = apply(s, [{ op: 'update', id: 'N.1.3', uid: 5, note: 'four, more' }, { op: 'update', id: 'N.1.2', uid: 4, title: 'Three' }, { op: 'remove', id: 'N.1.1', uid: 3 }, { op: 'update', id: 'N.1.2', title: 'Three', parent: 'T.2' }])
  expect(done.state.items.map(i => `${i.id} ${i.title}: ${i.description}`)).toEqual(['T.1 Work: ', 'N.1.1 four: four, more', 'T.2 Other: ', 'N.2.1 Three: three body'])
  // the uid holds through a window on 0.61.2 and a reload
  expect(to_tree(older_window(to_lists(s), () => undefined)).state.items.find(i => i.title === 'three')!.uid).toBe(4)
})

test('the uid that a rewrite takes is shown with each note, in the tool, its guide and the brief', () => {
  const made = apply(EMPTY, [{ op: 'add', title: 'Work' }, { op: 'note', title: 'Cause', text: 'x' }])
  expect(made.lines[1]).toBe('added N.1.1 [note 2] under T.1 (Work)')
  expect(pane_text(made.state)[1]).toBe('  N.1.1 [note 2] Cause')
  expect(JSON.stringify(TOOL_SCHEMA)).toMatch(/"uid":\{"type":"number","description":"the number in \[note 17\]/)
  expect(GUIDES.notes).toMatch(/A rewrite and op remove take the uid too \(uid: 17 for the line N.2.3 \[note 17\]\)/)
  expect(subagent_brief(made.state)).toMatch(/giving its id and its uid/)
})

test('an agent is sent to a place that takes its note', () => {
  const levels = (n: number): any[] => Array.from({ length: n }, (_, k) => ({ op: 'add', title: `L${k + 1}`, status: 'active', ...(k === 0 ? {} : { parent: `T${'.1'.repeat(k)}` }) }))
  const { items } = apply(EMPTY, levels(5)).state
  for (const [n, maxDepth] of [[1, 4], [4, 4], [5, 4], [5, 2], [5, 8], [3, 1]] as const) {
    const state = { ...apply(EMPTY, levels(n)).state, maxDepth }
    const place = /under item (\S+) \("/.exec(subagent_brief(state))?.[1]
    expect(apply(state, [{ op: 'note', parent: place, title: 'x', text: 'y' }]).lines[0]).toMatch(new RegExp(`^added \\S+ \\[note \\d+\\] under ${place} `))
  }
  expect(subagent_brief({ items, roots: 1, counters: {} })).toMatch(/under item T.1.1.1.1 \("L4"\)/)
  expect(subagent_brief(EMPTY)).toMatch(/under the item your brief names/)
})

test('a pane that lacks a field opens with its default, and keeps the old file', async ($, on) => {
  const bare = { items: [{ id: 'T.1', title: 'First', status: 'open' }, null, { id: 'D.2', kind: 'decision', title: 'Which?', status: 'waiting' }], roots: 2, notes: [{ id: 'N.1', text: 'keep me' }, null, { id: 'N.2', title: 5 }] } as any
  const { state } = to_tree(bare)
  expect(plain_outline(state.items)).toEqual(['T.1 [open] First', '  N.1.1 [note] keep me', '  N.1.2 [note] 5', 'D.2 [decision, waiting] Which?'])
  expect(to_tree({ ...bare, notes: null }).state.items).toHaveLength(2)

  const text = JSON.stringify({ tasks: bare, expanded: [], showDone: true })
  const disk = new_disk({ [pane_file('X')]: text })
  starts(on, 'X', disk)
  await $.session.start(START)
  expect(await run($, [{ op: 'add', title: 'More' }])).toMatch(/N.1.1 \[note \d+\] keep me/)
  expect(JSON.parse(disk.files[pane_file('X')]!).tasks.items).toHaveLength(3)
  expect(disk.files[`${PANES}/panes/X.before-line-items.json`]).toBe(text)
})

test('a call counts as a whole for the one active task, and a handoff brings one active task at most', () => {
  const s = apply(EMPTY, [{ op: 'add', title: 'One', status: 'active' }, { op: 'add', title: 'Two' }, { op: 'add', title: 'Three' }]).state
  const swapped = apply(s, [{ op: 'update', id: 'T.2', status: 'active' }, { op: 'update', id: 'T.1', status: 'done' }])
  expect(swapped.lines).toEqual(['updated T.2', 'updated T.1'])
  expect(swapped.state.items.map(i => i.status)).toEqual(['done', 'active', 'open'])
  // the first one asked for gets it
  const both = apply(s, [{ op: 'update', id: 'T.2', status: 'active' }, { op: 'update', id: 'T.3', status: 'active' }, { op: 'update', id: 'T.1', status: 'done' }])
  expect(both.state.items.map(i => i.status)).toEqual(['done', 'active', 'open'])
  expect(both.lines[2]).toMatch(/^T.3 not set active: T.2 \(Two\) is active/)
  // set to something else after it was refused
  expect(apply(s, [{ op: 'update', id: 'T.2', status: 'active' }, { op: 'update', id: 'T.2', status: 'waiting' }, { op: 'update', id: 'T.1', status: 'done' }]).state.items.map(i => i.status)).toEqual(['done', 'waiting', 'open'])

  const two = old_tree([old_item('T.1', null, 'One', { status: 'active' }), old_item('T.1.1', 'T.1', 'Step', { status: 'active' }), old_item('T.2', null, 'Two', { status: 'active' })])
  expect(import_handoff(EMPTY, pick_handoff(two, ['T.1', 'T.2'])).state.items.map(i => i.status)).toEqual(['active', 'active', 'open'])
})

test('the answer shows the whole text of a decision it recorded, and follows ids that moved in the call', async ($, on) => {
  quiet(on)
  expect(await run($, [{ op: 'add', title: 'Work' }, { op: 'note', kind: 'decision', title: 'Format', text: 'CSV.\nJSON is too long.' }, { op: 'note', title: 'one', text: 'one body' }])).toMatch(/D.1.1 \[decision, done\] Format \(CSV\.\)\n    CSV\.\n    JSON is too long\.\n/)
  await run($, [{ op: 'note', title: 'two', text: 'two body' }])
  const said = String((await $.tool.call({ tool: TOOL, ops: [{ op: 'update', id: 'N.1.3', uid: 4, note: 'two more' }, { op: 'remove', id: 'N.1.2', uid: 3 }], read: ['N.1.3'] })).text)
  expect(said).toMatch(/N.1.2 \[note 4\] two\n    two more/)
})

test('mentions of nested ids are found and rewritten, whatever their letter', () => {
  expect(mentions('N.10.1, N-2 and n3; D.1.2 xN.4 N.1.2a T.3.6.5.')).toEqual(['N.10.1', 'N.2', 'N.3', 'D.1.2', 'T.3.6.5'])
  expect(rewrite_refs('see N.10.1, not N.10', new Map([['N.10', 'N.9'], ['N.10.1', 'N.9.1']]))).toBe('see N.9.1, not N.9')
  let s = apply(EMPTY, [{ op: 'note', text: 'gone' }, { op: 'note', text: 'topic' }, { op: 'note', parent: 'N.2', text: 'nested' }, { op: 'add', title: 'See N.2.1' }]).state
  s = apply(s, [{ op: 'remove', id: 'N.1', uid: 1 }]).state
  expect(s.items.map(i => `${i.id} ${i.title}`)).toEqual(['N.1 ', 'N.1.1 ', 'T.2 See N.1.1'])
  expect(renumber(s).renames.size).toBe(0)
})

// ---------------------------------------------------------------- another conversation in the same process, and clicks

const pane_with_note = (title: string) => {
  const pane = pane_with(title)
  pane.tasks.notes = [{ id: 'N.1', kind: 'note', title: `Note of ${title}`, text: '' }]
  return pane
}
const link_to = (act: string) => ({ link: { href: `https://act.invalid/${act}` } })
const note_titles_in = (text: string | undefined): string[] => (text === undefined ? [] : (JSON.parse(text).tasks.notes ?? []).map((note: { title: string }) => note.title))

test('a /resume inside the process saves the pane that was left and shows the other one at once', async ($, on) => {
  const disk = new_disk({ [pane_file('A')]: JSON.stringify(pane_with('Of A')), [pane_file('B')]: JSON.stringify(pane_with('Of B')) })
  let session = 'A'
  starts(on, () => session, disk)
  // the kit lets nothing answer with a loaded id, so the swap is made and a skip stands in for the answer
  on('session.load', (_: unknown, e: { id?: string }) => ((session = e.id ?? 'new'), { skip: 'swapped by the test' }))
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'acts-1', ...link_to('done/1') })

  await $.session.load({ id: 'B' })
  expect(await ui.find({ type: 'Text', text: 'Of A' })).toBeUndefined()
  expect((await ui.find({ key: 'details-T.1' }))?.text).toContain('Of B')
  expect(JSON.parse(disk.files[pane_file('A')] ?? '').tasks.items[0].status).toBe('done')
  await ui.press({ key: 'acts-1', ...link_to('drop/1') })
  expect(JSON.parse(disk.files[pane_file('B')] ?? '').tasks.items[0].status).toBe('dropped')
  await ui.unmount()
})

test('a /resume that a plugin refused leaves the pane as it is', async ($, on) => {
  const disk = new_disk({ [pane_file('A')]: JSON.stringify(pane_with('Of A')), [pane_file('B')]: JSON.stringify(pane_with('Of B')) })
  const { toasts } = starts(on, 'A', disk)
  on('session.load', () => ({ skip: 'on hold' }))
  await $.session.start(START)
  await $.session.load({ id: 'B' })
  expect(await run($, [])).toMatch(/Of A/)
  expect(toasts).toEqual([])
})

test('a click on the drawn pane of the conversation that was left changes neither conversation', async ($, on) => {
  const clicks: ((ui: any) => Promise<unknown>)[] = [
    ui => ui.press({ key: 'acts-1', ...link_to('done/1') }),
    ui => ui.press({ key: 'acts-2', ...link_to('unnote/2') }),
    ui => ui.input({ key: 'note-input', text: 'Meant for A' }),
    ui => ui.select({ key: 'note-kind', value: 'decision' }),
  ]
  const disk = new_disk()
  let session = 'A'
  const { toasts } = starts(on, () => session, disk)
  for (const [index, click] of clicks.entries()) {
    const [left, opened] = [`A${index}`, `B${index}`]
    disk.files[pane_file(left)] = JSON.stringify(pane_with_note(left))
    disk.files[pane_file(opened)] = JSON.stringify(pane_with_note(opened))
    session = left
    await $.session.start(START)
    await run($, [])
    const files = () => [disk.files[pane_file(left)], disk.files[pane_file(opened)]]
    const before = files()
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })

    session = opened
    toasts.length = 0
    await click(ui)
    await ui.unmount()
    expect(files()).toEqual(before)
    expect(toasts).toEqual(['The pane showed another conversation, so this click changed nothing. It shows this conversation now.'])
    expect(await run($, [])).toMatch(new RegExp(`\\[open\\] ${opened}`))
  }
})

test('a click in the drawn pane is saved at once', async ($, on) => {
  const disk = new_disk({ [pane_file('A')]: JSON.stringify(pane_with_note('Of A')) })
  starts(on, 'A', disk)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  const saved = () => JSON.parse(disk.files[pane_file('A')] ?? '')
  await ui.press({ key: 'acts-1', ...link_to('done/1') })
  expect(saved().tasks.items[0].status).toBe('done')
  await ui.press({ key: 'details-T.1', ...link_to('details/T.1') })
  expect(saved().expanded).toEqual(['T.1'])
  await ui.select({ key: 'note-kind', value: 'decision' })
  expect(saved().noteKind).toBe('decision')
  await ui.input({ key: 'note-input', text: 'Ship on Friday' })
  expect(note_titles_in(disk.files[pane_file('A')])).toEqual(['Note of Of A'])
  expect(saved().tasks.items.at(-1)).toMatchObject({ id: 'D.1.2', kind: 'decision', status: 'done', title: 'Ship on Friday' })
  await ui.unmount()
})

test('a click that sends Claude a prompt is saved before the prompt is taken', async ($, on) => {
  const disk = new_disk({ [pane_file('A')]: JSON.stringify(pane_with('Of A')) })
  starts(on, 'A', disk)
  let saved_status = ''
  on('prompt.submit', (_: unknown, e: { text: string }) => {
    saved_status = JSON.parse(disk.files[pane_file('A')] ?? '').tasks.items[0].status
    return { text: e.text } as never
  })
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'acts-1', ...link_to('run/1') })
  await ui.unmount()
  expect(saved_status).toBe('active')
})

test('the end of the session saves a pane that is not saved yet, and writes nothing otherwise', async ($, on) => {
  const file = JSON.stringify(pane_with('Of A'))
  const disk = new_disk({ [pane_file('A')]: file })
  const memory: Memory = {}
  starts(on, 'A', disk)
  use_memory(on, memory)
  on('session.end', (_: unknown, e: { sessionId: string }) => ({ sessionId: e.sessionId }))
  await $.session.start(START)
  const end = () => $.session.end({ reason: 'prompt_input_exit', sessionId: 'A', resume: { id: 'A' } } as never)
  await end()
  expect(disk.files[pane_file('A')]).toBe(file)

  memory.tasks = { value: pane_with('Changed without a save').tasks, version: 99 }
  await end()
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Changed without a save'])
})

test('work for a conversation is refused while the pane that was left cannot be saved, and goes on after', async ($, on) => {
  const disk = new_disk({ [pane_file('A')]: JSON.stringify(pane_with('Of A')), [pane_file('B')]: JSON.stringify(pane_with('Of B')) })
  let session = 'A'
  const { toasts } = starts(on, () => session, disk)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  disk.before = call => {
    if (call === 'write') throw new Error('ENOSPC')
  }
  await run($, [{ op: 'add', title: 'Unsaved in A' }])

  session = 'B'
  const answer = await run($, [{ op: 'add', title: 'Meant for B' }, { op: 'update', id: 'T.1', status: 'done' }])
  expect(answer).toMatch(/Nothing was changed: the pane still holds another conversation.*could not be saved.*ENOSPC/)
  expect(answer).not.toMatch(/added|Of A/)
  toasts.length = 0
  await ui.press({ key: 'acts-1', ...link_to('done/1') })
  expect(toasts.join('\n')).toMatch(/Nothing was changed: the pane still holds another conversation/)
  await ui.unmount()

  disk.before = () => undefined
  await run($, [{ op: 'add', title: 'Later in B' }])
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A', 'Unsaved in A'])
  expect(JSON.parse(disk.files[pane_file('A')] ?? '').tasks.items[0].status).toBe('open')
  expect(titles_in(disk.files[pane_file('B')])).toEqual(['Of B', 'Later in B'])
})

test('a handoff stays claimable while the pane that was left cannot be saved', async ($, on) => {
  const token = handoff_token(Array.from({ length: 10 }, (_, index) => index))
  const handed = { token, from: 'Z', cwd: '/', prompt: 'Go on', items: pane_with('Handed').tasks.items, notes: [], at: 1 }
  const disk = new_disk({ [pane_file('A')]: JSON.stringify(pane_with('Of A')) })
  let session = 'A'
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.id', () => ({ value: session }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  use_disk(on, disk)
  mock.store(on, { [`handoff:${token}`]: handed })
  mock.session(on)
  mock.clock(on)
  const contexts: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string; context?: string[] }) => (contexts.push((e.context ?? []).join('\n')), { text: e.text }) as never)
  await $.session.start(START)
  disk.before = call => {
    if (call === 'write') throw new Error('ENOSPC')
  }
  await run($, [{ op: 'add', title: 'Unsaved in A' }])
  session = 'B'
  await $.prompt.submit({ text: prefill('Go on', token) } as never)
  expect(contexts[0]).toMatch(/were not loaded: .*could not be saved/)

  disk.before = () => undefined
  await $.prompt.submit({ text: prefill('Go on', token) } as never)
  expect(contexts[1]).toMatch(/# Handoff from a sibling session/)
  expect(titles_in(disk.files[pane_file('B')])).toContain('Handed')
})

test('the same question about a copy is not asked again while it is open', async () => {
  const ask = (tasks: any, copy = '/copies/x.json') => ask_about_copies(tasks, [copy], '/panes/x.json', 'claude')
  const once = ask(pane_with('Shown').tasks)
  expect(ask(once)).toBe(once)
  expect(ask(once, '/copies/other.json').items).toHaveLength(3)
  const settled = apply(once, [{ op: 'update', id: 'D.2', status: 'done' }], 'claude').state
  expect(ask(settled).items).toHaveLength(3)
})

test('after a pane that could not be read, the pane of the conversation gone back to is kept and asked about', async ($, on) => {
  const file = JSON.stringify(pane_with('Of A'))
  const disk = new_disk({ [pane_file('A')]: file, [imported_file('A')]: file, [pane_file('B')]: JSON.stringify(pane_with('Of B')) })
  let session = 'A'
  const { toasts } = starts(on, () => session, disk, { saved: ['A'], 'session:A': pane_with('Of A') })
  await $.session.start(START)
  disk.before = (call, path) => {
    if (call === 'read' && path === pane_file('B')) throw new Error('EIO')
  }
  session = 'B'
  await run($, [{ op: 'add', title: 'Meant for B' }])
  session = 'A'
  await run($, [{ op: 'add', title: 'Back in A' }])

  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Meant for B', QUESTION, 'Back in A'])
  expect(beside(disk, 'A').map(name => disk.files[`${PANES}/panes/${name}`])).toEqual([file])
  expect(toasts.filter(toast => toast.includes(beside(disk, 'A')[0] ?? 'none'))).toHaveLength(1)
})

test('what is added while the first pane cannot be read does not hide that pane without a question', async ($, on) => {
  const file = JSON.stringify(pane_with('Out of reach'))
  const disk = new_disk({ [pane_file('U')]: file, [imported_file('U')]: file })
  starts(on, 'U', disk, { saved: ['U'], 'session:U': pane_with('Out of reach') })
  disk.before = (call, path) => {
    if (call === 'read' && path === pane_file('U')) throw new Error('EIO')
  }
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'Meanwhile' }])
  disk.before = () => undefined
  await run($, [{ op: 'add', title: 'Later' }])
  expect(titles_in(disk.files[pane_file('U')])).toEqual(['Meanwhile', QUESTION, 'Later'])
  expect(beside(disk, 'U').map(name => disk.files[`${PANES}/panes/${name}`])).toEqual([file])
})

test('a /resume into a conversation whose file is damaged starts an empty pane', async ($, on) => {
  const disk = new_disk({ [pane_file('A')]: JSON.stringify(pane_with_note('Of A')), [pane_file('B')]: '{"tasks"' })
  let session = 'A'
  const { toasts } = starts(on, () => session, disk)
  await $.session.start(START)
  session = 'B'
  expect(await run($, [])).not.toMatch(/Of A/)
  await run($, [{ op: 'add', title: 'In B' }])
  expect(titles_in(disk.files[pane_file('B')])).toEqual(['In B'])
  expect(note_titles_in(disk.files[pane_file('B')])).toEqual([])
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A'])
  expect(beside(disk, 'B').map(name => disk.files[`${PANES}/panes/${name}`])).toEqual(['{"tasks"'])
  expect(toasts).toHaveLength(1)
})

test('a file set aside is asked about also when the store or the disk fails in between', async () => {
  const failing: ['store' | 'aside', EarlierStore][] = [
    ['store', earlier_on({})],
    ['aside', earlier_on({ 'session:x': pane_with('In the store') })],
  ]
  for (const [fault, earlier] of failing) {
    const disk = new_disk({ [pane_file('x')]: JSON.stringify(pane_with('In the file')) })
    let is_failing = true
    disk.before = (call, path) => {
      if (is_failing && fault === 'aside' && call === 'rename' && path.includes('.other-')) throw new Error('EIO')
    }
    const store: EarlierStore = {
      ...earlier,
      get: async key => {
        if (is_failing && fault === 'store') throw new Error('locked')
        return earlier.get(key)
      },
    }
    const make = () => make_room(folder_on(disk), 'x', pane_with('In memory'), { is_known: async () => false, is_import_known: false }, store, () => undefined)
    let failed = ''
    await make().catch((error: Error) => (failed = error.message))
    expect(failed).toMatch(/locked|EIO/)

    is_failing = false
    const { other_copies } = await make()
    expect(beside(disk, 'x')).toHaveLength(1)
    expect(other_copies).toEqual([`${PANES}/panes/${beside(disk, 'x')[0]}`, ...(fault === 'aside' ? [imported_file('x')] : [])])
  }
})

test('a pane whose file cannot be read back while a newer copy takes its place is put back', async () => {
  const first = JSON.stringify(pane_with('First'))
  const disk = new_disk({ [pane_file('x')]: first, [imported_file('x')]: first })
  disk.before = (call, path) => {
    if (call === 'read' && path.includes('.other-')) throw new Error('EIO')
  }
  const said: string[] = []
  await open_session(folder_on(disk), 'x', earlier_on({ 'session:x': pane_with('In the store') }), text => void said.push(text))
  expect(disk.files[pane_file('x')]).toBe(first)
  expect(beside(disk, 'x')).toEqual([])
  expect(said.join('\n')).toMatch(/could not be written .*EIO/)
})

// ---------------------------------------------------------------- work that overlaps

// A promise that a test settles, to hold up what waits for it
function hold_up(): { open: () => void; done: Promise<void> } {
  let open: () => void = () => undefined
  const done = new Promise<void>(resolve => (open = resolve))
  return { open: () => open(), done }
}
// lets everything run on that waits for nothing a test holds up; the digests need more than microtasks
async function let_run(): Promise<void> {
  for (let round = 0; round < 60; round++) {
    for (let step = 0; step < 100; step++) await Promise.resolve()
    await crypto.subtle.digest('SHA-256', new Uint8Array(200_000))
  }
}
const pane_a_and_b = (): Disk => new_disk({ [pane_file('A')]: JSON.stringify(pane_with_note('Of A')), [pane_file('B')]: JSON.stringify(pane_with_note('Of B')) })
const status_in = (text: string | undefined): string => JSON.parse(text ?? '').tasks.items[0].status

test('a click whose prompt waits for the turn to end does not undo what Claude saved meanwhile', async ($, on) => {
  const pane = pane_with_note('Of A')
  pane.tasks.items.push({ id: 'D.2', parent: null, kind: 'decision', title: 'Usage?', description: '', status: 'waiting', note: '', options: ['Reduce token usage', 'Other'], ref: 'usage:five_hour@' })
  pane.tasks.roots = 2
  const disk = new_disk({ [pane_file('A')]: JSON.stringify(pane) })
  starts(on, 'A', disk)
  const turn = hold_up()
  on('prompt.submit', async (_: unknown, e: { text: string }) => {
    await turn.done
    return { text: e.text } as never
  })
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'go-to-2' })
  const answer = ui.press({ key: 'pick-2-0' })
  await let_run()
  await run($, [{ op: 'add', title: 'By Claude' }, { op: 'note', title: 'Finding', text: 'found' }])
  const by_claude = () => [titles_in(disk.files[pane_file('A')]), note_titles_in(disk.files[pane_file('A')])]
  const expected = [['Of A', 'Usage?', 'By Claude'], ['Note of Of A', 'Finding']]
  expect(by_claude()).toEqual(expected)

  turn.open()
  await answer
  await let_run()
  expect(by_claude()).toEqual(expected)
  expect(JSON.parse(disk.files[pane_file('A')] ?? '').leanMode).toBe(true)
  await ui.unmount()
})

test('a click whose save failed does not undo what was saved after it', async ($, on) => {
  const disk = pane_a_and_b()
  starts(on, 'A', disk)
  const turn = hold_up()
  on('prompt.submit', async (_: unknown, e: { text: string }) => {
    await turn.done
    return { text: e.text } as never
  })
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  disk.before = call => {
    if (call === 'write') throw new Error('EIO')
  }
  const click = ui.press({ key: 'acts-1', ...link_to('run/1') })
  await let_run()
  disk.before = () => undefined
  await run($, [{ op: 'add', title: 'Second' }])
  turn.open()
  await click
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A', 'Second'])
  await ui.unmount()
})

test('changes made while a save runs are in the file after it', async ($, on) => {
  const disk = pane_a_and_b()
  starts(on, 'A', disk)
  await $.session.start(START)
  const held_up = hold_up()
  disk.wait = call => (call === 'write' ? held_up.done : undefined)
  const calls = ['One', 'Two', 'Three'].map(title => run($, [{ op: 'add', title }]))
  await let_run()
  held_up.open()
  await Promise.all(calls)
  await let_run()
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A', 'One', 'Two', 'Three'])
})

for (const is_heard of [true, false]) {
  test(`calls and clicks that overlap a change of conversation keep what was confirmed (session.load ${is_heard ? 'raised' : 'not raised'})`, async ($, on) => {
    const disk = pane_a_and_b()
    let session = 'A'
    const { toasts } = starts(on, () => session, disk)
    on('session.load', (_: unknown, e: { id?: string }) => ((session = e.id ?? 'new'), { skip: 'swapped by the test' }))
    await $.session.start(START)
    const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
    const slow = hold_up()
    disk.wait = (call, path) => (call === 'read' && path === pane_file('B') ? slow.done : undefined)

    const work: Promise<unknown>[] = []
    if (is_heard) work.push($.session.load({ id: 'B' }))
    else session = 'B'
    await let_run()
    work.push(run($, []))
    const call = run($, [{ op: 'add', title: 'For B' }])
    work.push(call)
    await let_run()
    work.push(ui.press({ key: 'acts-1', ...link_to('done/1') }))
    work.push(ui.press({ key: 'acts-2', ...link_to('unnote/2') }))
    await let_run()
    slow.open()
    await Promise.all(work)
    await let_run()

    expect(await call).toMatch(/added T.2/)
    expect(await run($, [])).toMatch(/T.1 \[open\] Of B\n  N.1.1 .*\nT.2 \[open\] For B/)
    expect(titles_in(disk.files[pane_file('B')])).toEqual(['Of B', 'For B'])
    expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A'])
    for (const id of ['A', 'B']) {
      expect(status_in(disk.files[pane_file(id)])).toBe('open')
      expect(note_titles_in(disk.files[pane_file(id)])).toHaveLength(1)
    }
    expect(toasts.filter(toast => toast.includes('this click changed nothing'))).toHaveLength(2)
    await ui.unmount()
  })
}

test('a /resume into a conversation without a pane starts empty and writes no file until something is added', async ($, on) => {
  const disk = pane_a_and_b()
  let session = 'A'
  starts(on, () => session, disk)
  on('session.load', (_: unknown, e: { id?: string }) => ((session = e.id ?? 'new'), { skip: 'swapped by the test' }))
  await $.session.start(START)
  await $.session.load({ id: 'D' })
  expect(await run($, [])).not.toMatch(/Of A/)
  expect(disk.files[pane_file('D')]).toBeUndefined()
  await run($, [{ op: 'add', title: 'In D' }])
  expect(titles_in(disk.files[pane_file('D')])).toEqual(['In D'])
  expect(titles_in(disk.files[pane_file('A')])).toEqual(['Of A'])
})

test('a /clear or a /branch goes on with the pane, whose first click works; one into a conversation with a file shows that file', async ($, on) => {
  const row = { role: 'user', text: 'hi', toolUses: [] }
  const swaps: { to: string; load?: unknown; title: string }[] = [
    { to: 'C1', load: { messages: [] }, title: 'Of A' },
    { to: 'C2', load: { messages: [row] }, title: 'Of A' },
    { to: 'C3', title: 'Of A' },
    { to: 'B', load: { id: 'B', messages: [row] }, title: 'Of B' },
  ]
  const disk = pane_a_and_b()
  let session = 'A'
  let next = ''
  const { toasts } = starts(on, () => session, disk)
  on('session.load', () => ((session = next), { skip: 'swapped by the test' }))
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  for (const { to, load, title } of swaps) {
    next = to
    if (load === undefined) session = to
    else await $.session.load(load as never)
    await ui.input({ key: 'note-input', text: `Added in ${to}` })
    expect(titles_in(disk.files[pane_file(to)])).toEqual([title])
    expect(note_titles_in(disk.files[pane_file(to)]).at(-1)).toBe(`Added in ${to}`)
  }
  expect(note_titles_in(disk.files[pane_file('A')])).toEqual(['Note of Of A'])
  expect(toasts).toEqual([])
  await ui.unmount()
})

// A VS Code window with the extension: what the plugin posts to its view, and clicks sent from there
function vscode_window(on: any, disk: Disk): { posted: Saved[]; send: (actions: unknown[]) => void; end: () => Promise<void> } {
  disk.files['/run/u/vscode-llm-manager/77.json'] = JSON.stringify({ v: PROTOCOL, pid: 77, folders: ['/'], extensionVersion: '0.62.0' })
  on('env.get', (_: unknown, e: { name: string }) => ({ value: e.name === 'XDG_RUNTIME_DIR' ? '/run/u' : undefined }))
  on('process.hookEnv', () => ({ value: {} }))
  on('session.cwd', () => ({ value: '/' }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  const posted: Saved[] = []
  const polls: ((actions: unknown[] | undefined) => void)[] = []
  let sent = 0
  on('http.fetch', async (_: unknown, e: any) => {
    const path = String(e.url).replace('http://vscode-llm-manager', '')
    let body: unknown = {}
    if (path === '/hello') body = { v: PROTOCOL, extensionVersion: '0.62.0' }
    if (path === '/state') posted.push(JSON.parse(e.body ?? e.init?.body).pane)
    if (path.startsWith('/actions')) {
      const actions = await new Promise<unknown[] | undefined>(resolve => polls.push(resolve))
      if (actions === undefined) return { value: { ok: false, status: 500, headers: {}, text: '' } } as never
      body = { actions, next: (sent += actions.length) }
    }
    return { value: { ok: true, status: 200, headers: {}, text: JSON.stringify(body) } } as never
  })
  // the links end with the test
  const end = async () => {
    for (const poll of polls) poll(undefined)
    await let_run()
  }
  return { posted, send: actions => polls.at(-1)?.(actions), end }
}

const posted_title = (pane: Saved | undefined) => pane?.tasks.items[0]?.title

test('the VS Code view turns enforcement on and unlocks the conversation it shows, no other', async ($, on) => {
  const disk = pane_a_and_b()
  const { clock } = starts(on, 'A', disk)
  const { posted, send, end } = vscode_window(on, disk)
  on('config.set', (_: unknown, e: { value: unknown }) => ((disk.is_enforced = e.value === true), { value: disk.is_enforced }) as never)
  on('tool.call', () => ({ result: {}, text: 'ran' }) as never)
  const is_refused = async () => ((await $.tool.call({ tool: 'Bash', command: 'ls' } as never)) as { deny?: string }).deny !== undefined
  const click = async (action: unknown) => {
    send([action])
    await let_run()
    await clock.advance(200)
    await let_run()
    return (posted.at(-1) as any).enforcement
  }
  await $.session.start(START)
  await clock.advance(1)
  await let_run()
  expect((posted.at(-1) as any).enforcement).toEqual({ is_on: false, guards_off: [] })

  expect(await click({ type: 'enforcement', on: true })).toEqual({ is_on: true, guards_off: [] })
  expect(await is_refused()).toBe(true)
  expect(await click({ type: 'unlock', session: 'B' })).toEqual({ is_on: true, guards_off: [] })
  expect(await is_refused()).toBe(true)
  expect(await click({ type: 'unlock', session: 'A' })).toEqual({ is_on: true, unlocked_at: expect.any(Number), guards_off: [] })
  expect(await is_refused()).toBe(false)
  expect((posted.at(-1) as any).unlocks).toHaveLength(1)
  await end()
})

test('a click on the drawn pane reaches the VS Code view by itself, also while its prompt waits', async ($, on) => {
  const disk = pane_a_and_b()
  const { clock } = starts(on, 'A', disk)
  const { posted, end } = vscode_window(on, disk)
  let take_prompt: () => void = () => undefined
  on('prompt.submit', async (_: unknown, e: { text: string }) => {
    await new Promise<void>(resolve => (take_prompt = resolve))
    return { text: e.text } as never
  })
  await $.session.start(START)
  await clock.advance(1)
  await let_run()
  expect(posted).toHaveLength(1)
  const settle = async () => {
    await let_run()
    await clock.advance(200)
    await let_run()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'details-T.1', ...link_to('details/T.1') })
  await settle()
  expect(posted.at(-1)?.expanded).toEqual(['T.1'])

  const started = ui.press({ key: 'acts-1', ...link_to('run/1') })
  await settle()
  expect(posted.at(-1)?.tasks.items[0]?.status).toBe('active')
  take_prompt()
  await started
  await ui.unmount()
  await end()
})

test('clicks from the VS Code view for the conversation that was left are refused together', async ($, on) => {
  const disk = pane_a_and_b()
  let session = 'A'
  const { toasts, clock } = starts(on, () => session, disk)
  const { posted, send, end } = vscode_window(on, disk)
  await $.session.start(START)
  await clock.advance(1)
  await let_run()
  expect(posted.map(posted_title)).toEqual(['Of A'])

  session = 'B'
  send([{ type: 'done', id: 'T.1' }, { type: 'removeNote', id: 'N.1.1' }, { type: 'drop', id: 'T.1' }])
  await let_run()
  expect(toasts).toEqual(['The pane showed another conversation, so this click changed nothing. It shows this conversation now.'])
  for (const id of ['A', 'B']) {
    expect(status_in(disk.files[pane_file(id)])).toBe('open')
    expect(note_titles_in(disk.files[pane_file(id)])).toHaveLength(1)
  }

  // the view gets the new pane, and its clicks count again
  for (const wait of [200, 10_001, 200]) {
    await clock.advance(wait)
    await let_run()
  }
  expect(posted_title(posted.at(-1))).toBe('Of B')
  send([{ type: 'done', id: 'T.1' }, { type: 'removeNote', id: 'N.1.1' }])
  await let_run()
  expect(status_in(disk.files[pane_file('B')])).toBe('done')
  expect(note_titles_in(disk.files[pane_file('B')])).toEqual([])
  await end()
})

test('after a reload from 0.61.1, which did not say whether the file was read, the file is kept and asked about', async ($, on) => {
  const file = JSON.stringify(pane_with('Out of reach'))
  const disk = new_disk({ [pane_file('X')]: file, [imported_file('X')]: file })
  starts(on, 'X', disk, { saved: ['X'], 'session:X': pane_with('Out of reach') })
  use_memory(on, { ...memory_with('Meanwhile'), held: { value: { session: '', known: [], memory: '' }, version: 1 } })
  await $.session.start(START)
  expect(titles_in(disk.files[pane_file('X')])).toEqual(['Meanwhile', QUESTION])
  expect(beside(disk, 'X').map(name => disk.files[`${PANES}/panes/${name}`])).toEqual([file])
})

// ---------------------------------------------------------------- taking over, faults and leftovers

const OTHER_INSTALL = { 'imported-conversation': true, extensionOffer: 'declined', saved: ['p1'], 'session:p1': pane_with('P1'), 'session:p2': pane_with('P2') }
const INSTALL_DISK = new_disk({ '/home/u/.claude/plugins/store/vscode-llm-manager_local-def.json': JSON.stringify(OTHER_INSTALL) })
const INSTALL_KV: Record<string, unknown> = {}

test('a failed copy from another install is not marked as done, whatever that install says of itself', async ($, on) => {
  const disk = INSTALL_DISK
  const kv = INSTALL_KV
  const { clock, toasts } = starts(on, 'new', disk, kv)
  disk.before = (call, path) => {
    if (call === 'write' && path.includes('/panes/p')) throw new Error('ENOSPC')
  }
  await $.session.start(START)
  await clock.advance(1)
  expect(kv).toEqual({ extensionOffer: 'declined' })
  expect(toasts.filter(toast => /Not every pane .* could be copied/.test(toast))).toHaveLength(1)
  disk.before = () => undefined
})

test('the next session finishes that copy', async ($, on) => {
  const { clock, toasts } = starts(on, 'p1', INSTALL_DISK, INSTALL_KV)
  await $.session.start(START)
  await clock.advance(1)
  expect(await run($, [])).toMatch(/P1/)
  expect(title_in(INSTALL_DISK.files[pane_file('p2')])).toBe('P2')
  expect(INSTALL_KV).toEqual({ extensionOffer: 'declined', 'imported-conversation': true })
  expect(toasts).toEqual([])
})

test('opening a pane writes nothing, so a store copy saved later by an earlier version is still shown', async ($, on) => {
  const kv: Record<string, unknown> = { 'session:s8': pane_with('First'), saved: ['s8'] }
  const disk = new_disk()
  const { toasts } = starts(on, 's8', disk, kv)
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200000, used: 5 }, rateLimits: [] } }) as never)
  await $.session.start(START)
  expect(disk.files[pane_file('s8')]).toBe(JSON.stringify(kv['session:s8']))
  kv['session:s8'] = pane_with('Went on in the earlier version')
  const opened = await open_session(folder_on(disk), 's8', earlier_on(kv), text => { throw new Error(text) })
  expect(opened?.saved.tasks.items[0]?.title).toBe('Went on in the earlier version')
})

test('a pane changed in its file and in the store is shown from the file, with a waiting decision that says where the other is', async ($, on) => {
  const kv = { 'session:s9': pane_with('In the store'), saved: ['s9'] }
  const disk = new_disk({ [pane_file('s9')]: JSON.stringify(pane_with('In the file')), [imported_file('s9')]: JSON.stringify(pane_with('First')) })
  const { toasts } = starts(on, 's9', disk, kv)
  await $.session.start(START)
  expect(titles_in(disk.files[pane_file('s9')])).toEqual(['In the file', QUESTION])
  const question = JSON.parse(disk.files[pane_file('s9')] ?? '').tasks.items[1]
  expect(question.kind).toBe('decision')
  expect(question.status).toBe('waiting')
  expect(question.description).toBe(`Shown here: ${pane_file('s9')}. Not shown: ${imported_file('s9')}.`)
  expect(title_in(disk.files[imported_file('s9')])).toBe('In the store')
  expect(toasts).toHaveLength(1)
})

test('a failed flush keeps the old file and is reported; without a sync command the pane is saved', async ($, on) => {
  const good = JSON.stringify(pane_with('Good'))
  const disk = new_disk({ [pane_file('f')]: good })
  const { toasts } = starts(on, 'f', disk)
  disk.before = call => {
    if (call === 'sync') throw new Error('sync: error syncing: No space left on device')
  }
  await $.session.start(START)
  await run($, [{ op: 'add', title: 'New' }])
  expect(disk.files[pane_file('f')]).toBe(good)
  expect(names_in(disk, `${PANES}/panes`)).toEqual(['f.json'])
  expect(toasts.join('\n')).toMatch(/The pane could not be saved: sync: error syncing: No space left/)

  disk.has_sync = false
  await run($, [{ op: 'add', title: 'Newer' }])
  expect(titles_in(disk.files[pane_file('f')])).toEqual(['Good', 'New', 'Newer'])
})

test('two windows that open a pane at the same moment do not undo the save of the first', async () => {
  for (const has_file of [false, true]) {
    const first = JSON.stringify(pane_with('First'))
    const disk = new_disk(has_file ? { [pane_file('x')]: first, [imported_file('x')]: first } : {})
    const earlier = earlier_on({ 'session:x': pane_with('In the store') })
    const no_report = (text: string) => { throw new Error(text) }
    const quick = folder_on(disk)
    let is_first = true
    // the other window opens and saves just before this one writes
    const slow: PaneFolder = {
      ...quick,
      files: {
        ...quick.files,
        write: async (path, text) => {
          if (is_first) {
            is_first = false
            await open_session(quick, 'x', earlier, no_report)
            await save_session(quick, 'x', pane_with('Edited in the other window'))
          }
          await quick.files.write(path, text)
        },
      },
    }
    const opened = await open_session(slow, 'x', earlier, no_report)
    expect(opened?.saved.tasks.items[0]?.title).toBe('Edited in the other window')
    expect(opened?.other_copy).toBeUndefined()
    expect(title_in(disk.files[pane_file('x')])).toBe('Edited in the other window')
  }
})

test('a pane is shown even when nothing can be written', async ($, on) => {
  const disk = new_disk({ [pane_file('h')]: JSON.stringify(pane_with('Fine pane')), [imported_file('h')]: JSON.stringify(pane_with('First')) })
  const { toasts } = starts(on, 'h', disk, { saved: ['h'], 'session:h': pane_with('In the store') })
  disk.before = call => {
    if (call === 'write') throw new Error('ENOSPC')
  }
  await $.session.start(START)
  const outline = await run($, [])
  expect(outline).toMatch(/Fine pane/)
  expect(outline).toMatch(/\[decision, waiting\] There is another copy/)
  expect(toasts.join('\n')).toMatch(/It is kept in the plugin store, entry session:h/)
})

test('a pane that is only in the store is shown even when no file can be written', async ($, on) => {
  const disk = new_disk()
  const { toasts } = starts(on, 'h', disk, { saved: ['h'], 'session:h': pane_with('In the store') })
  disk.before = call => {
    if (call === 'write') throw new Error('ENOSPC')
  }
  await $.session.start(START)
  expect(await run($, [])).toMatch(/In the store/)
  expect(toasts.join('\n')).toMatch(/could not be written .*ENOSPC/)
  disk.before = () => undefined
  await run($, [{ op: 'add', title: 'More' }])
  expect(titles_in(disk.files[pane_file('h')])).toEqual(['In the store', 'More'])
})

test('drafts of saves that were cut off are removed after a day, never one that can still be in use', async ($, on) => {
  const old = Date.now() - 25 * 60 * 60 * 1000
  const drafts = ['gone.json.ab12.tmp', 'gone.json.ab12.tmp.0', 'here.json.cd34.tmp', 'here.json']
  const disk = new_disk(Object.fromEntries([...drafts.map(name => [`${PANES}/panes/${name}`, 'half']), [`${PANES}/imported/gone.json.ef56.tmp`, 'half']]))
  for (const path of Object.keys(disk.files)) disk.times[path] = path.includes('here.json.') ? Date.now() : old
  const { clock } = starts(on, 'new', disk)
  await $.session.start(START)
  await clock.advance(1)
  expect(names_in(disk, `${PANES}/panes`)).toEqual(['here.json.cd34.tmp', 'here.json'])
  expect(names_in(disk, `${PANES}/imported`)).toEqual([])
})

test('deleting a pane takes its own drafts and no other', async () => {
  const disk = new_disk({ [pane_file('a')]: '{}', [`${PANES}/panes/a.json.ab.tmp`]: '', [`${PANES}/imported/a.json.cd.tmp`]: '', [imported_file('a')]: '{}', [`${PANES}/panes/ab.json.ef.tmp`]: '' })
  await delete_session(folder_on(disk), 'a')
  expect(Object.keys(disk.files)).toEqual([imported_file('a'), `${PANES}/panes/ab.json.ef.tmp`])
})

test('a pull request is tracked under the active item and closed when it lands; worktrees and commits add no rows', async ($, on) => {
  quiet(on)
  const outputs: Record<string, string> = {
    'git worktree add -b worktree-fix .claude/worktrees/fix main': "Preparing worktree (new branch 'worktree-fix')",
    'cd /r/.claude/worktrees/fix && git commit -m "fix: the thing"': '[worktree-fix 1a2b3c4] fix: the thing\n 1 file changed',
    'cd /r/.claude/worktrees/fix && gh pr create --title "Fix the thing" --body x': 'https://github.com/o/r/pull/42',
    'gh pr merge 42 --squash': '',
    'git worktree remove .claude/worktrees/fix': '',
  }
  const rows = mock.session(on)
  on('tool.call', (_: unknown, e: { tool: string; command?: string }) =>
    e.tool === 'Bash'
      ? ({ result: { stdout: outputs[e.command ?? ''] ?? '', stderr: '' }, text: '', isError: false }) as never
      : ({ result: 'ok', text: 'ok', isError: false }) as never,
  )

  await run($, [
    { op: 'add', title: 'Fix the thing', status: 'active' },
    { op: 'add', parent: 'T.1', title: 'Patch it', status: 'active' },
  ])

  for (const command of Object.keys(outputs)) {
    await $.tool.call({ tool: 'Bash', command })
    if (command.startsWith('cd') && command.includes('pr create')) {
      expect(await run($, [])).toMatch(/T.1\.1\.1 \[waiting\] PR #42 Fix the thing \(CI and merge\)/)
    }
  }

  const tree = await run($, [])
  expect(tree).toMatch(/    T.1\.1\.1 \[done\] PR #42 Fix the thing \(merged\)/)
  expect(tree).not.toMatch(/Worktree|Commit|T.1\.1\.2/)
  // the merge is said in the conversation, as a poll's is
  expect(JSON.stringify(rows.appended())).toMatch(/T.1.1.1 \(PR #42 Fix the thing\) is now done: merged/)
})

test('gh pr merge --auto leaves the PR waiting for the poll to see the merge', async ($, on) => {
  quiet(on)
  const rows = mock.session(on)
  on('tool.call', (_: unknown, e: { command?: string }) =>
    ({ result: { stdout: e.command?.includes('create') === true ? 'https://github.com/o/r/pull/7' : '', stderr: '' }, text: '', isError: false }) as never,
  )
  await run($, [{ op: 'add', title: 'Ship', status: 'active' }])
  await $.tool.call({ tool: 'Bash', command: 'gh pr create --title "Ship it" --body x' })
  await $.tool.call({ tool: 'Bash', command: 'gh pr merge 7 --auto --rebase' })

  expect(await run($, [])).toMatch(/T.1.1 \[waiting\] PR #7 Ship it \(auto-merge on: merges when CI passes\)/)
  expect(JSON.stringify(rows.appended())).not.toMatch(/is now done/)
})

test('notes lie under the item they belong to, and are rewritten and removed by the tool', async ($, on) => {
  quiet(on)

  const added = await run($, [
    { op: 'add', title: 'Task' },
    { op: 'note', text: 'The store is per plugin', parent: 'T.1' },
    { op: 'note', text: 'Keep /delete', kind: 'decision' },
  ])
  expect(added).toMatch(/added N.1.1 \[note 2\] under T.1 \(Task\)\nadded D.1.2 under T.1 \(Task\)/)
  expect(added).toMatch(/T.1 \[open\] Task\n  N.1.1 \[note \d+\] The store is per plugin\n  D.1.2 \[decision, done\] Keep \/delete/)

  const changed = await run($, [
    { op: 'update', id: 'N.1.1', uid: 2, note: 'The store is per plugin name', status: 'done', comment: 'x' },
    { op: 'remove', id: 'T.1' },
    { op: 'remove', id: 'D.1.2' },
  ])
  expect(changed).toMatch(/N.1.1 \[note \d+\] The store is per plugin name/)
  expect(changed).toMatch(/N.1.1 is a note, which has no status\nN.1.1 is a note, which takes no comments/)
  expect(changed).toMatch(/skipped: no note T.1;.*\nskipped: no note D.1.2;/)
  expect(await run($, [{ op: 'remove', id: 'N.1.1', uid: 2 }])).toMatch(/removed N.1.1\nrenumbered D.1.2 → D.1.1.*[^]*T.1 \[open\] Task\n  D.1.1 \[decision, done\] Keep \/delete$/)
})

test('an answer shows bodies only of the notes it wrote and of what it was asked to read', async ($, on) => {
  quiet(on)
  await run($, [{ op: 'note', title: 'Cache', text: 'Forecasts are cached for 10 minutes.' }])
  const later = await run($, [{ op: 'note', title: 'Retry', text: 'Three tries,\n\nthen fail.' }])
  expect(later).toMatch(/N.1 \[note \d+\] Cache\nN.2 \[note \d+\] Retry\n  Three tries,\n\n  then fail\.\n\nNotes show by title; read: \[ids\] shows a body\./)
  expect(later).not.toMatch(/10 minutes/)
  const asked = String((await $.tool.call({ tool: TOOL, ops: [], read: ['N.1'] })).text)
  expect(asked).toMatch(/N.1 \[note \d+\] Cache\n  Forecasts are cached for 10 minutes\.\nN.2 \[note \d+\] Retry\n/)
  expect(asked).not.toMatch(/Three tries/)

  await run($, [{ op: 'note', kind: 'decision', title: 'Format', text: 'CSV.\nJSON is too long.' }])
  expect(await run($, [])).toMatch(/D.3 \[decision, done\] Format \(CSV\.\)\n/)
  expect(String((await $.tool.call({ tool: TOOL, ops: [], read: ['D.3'] })).text)).toMatch(/D.3 .*\n  CSV\.\n  JSON is too long\./)
})

test('guide leaves come with the first use of what they cover, again on request, and again after a compaction', async ($, on) => {
  quiet(on)
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'hi', toolUses: [] }] }) as never)
  const first = await run($, [{ op: 'add', kind: 'decision', title: 'Pick', options: ['a', 'b'], explanation: 'why' }])
  expect(first).toMatch(/Guide: decisions\. A decision is added with kind decision/)
  expect(first).toMatch(/Guide: format\./)
  const second = await run($, [{ op: 'add', kind: 'decision', title: 'Pick again', options: ['a', 'b'], explanation: 'why' }])
  expect(second).not.toMatch(/Guide: decisions/)
  const asked = String((await $.tool.call({ tool: TOOL, ops: [], guide: ['decisions', 'nope'] })).text)
  expect(asked).toMatch(/Guide: decisions\./)
  expect(asked).toMatch(/Unknown guide topic nope/)
  const watched = await run($, [{ op: 'add', title: 'Ship', watch: 'pr:o/r#1' }])
  expect(watched).toMatch(/Guide: tasks\./)
  expect(watched).toMatch(/Guide: watch\./)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never)
  const after = await run($, [{ op: 'add', kind: 'decision', title: 'Pick once more', options: ['a', 'b'], explanation: 'why' }])
  expect(after).toMatch(/Guide: decisions\./)
})

test('the root description holds the rules for every turn and stays small', () => {
  expect(TOOL_DESCRIPTION.length).toBeLessThan(2500)
  expect(TOOL_DESCRIPTION).toMatch(/decision item/)
  expect(TOOL_DESCRIPTION).toMatch(/finish line/)
  expect(TOOL_DESCRIPTION).toMatch(/every recommendation you make/)
  expect(TOOL_DESCRIPTION).toMatch(/guide: \[topics\]/)
  for (const t of GUIDE_TOPICS) expect(TOOL_DESCRIPTION).toMatch(new RegExp(`\\b${t}\\b`))
})

test('the person adds and removes notes from the pane and Claude is told', async ($, on) => {
  quiet(on)
  const rows = mock.session(on)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.input({ key: 'note-input', text: 'Ship on Friday' })
  await ui.input({ key: 'note-input', text: 'Second' })
  expect(await ui.find({ key: 'ref-N.1' })).toBeDefined()
  // the next note takes the place of the removed one, and a second press for that one leaves it
  const twice = await Promise.allSettled([ui.press({ key: 'acts-1', ...link_to('unnote/1') }), ui.press({ key: 'acts-1', ...link_to('unnote/1') })])
  expect(twice[0]!.status).toBe('fulfilled')
  expect((await run($, [])).trim()).toBe('N.1 [note 2] Second\n\nNotes show by title; read: [ids] shows a body.')
  await ui.select({ key: 'note-kind', value: 'decision' })
  await ui.input({ key: 'note-input', text: 'Friday it is' })
  expect(await ui.find({ key: 'ref-D.2' })).toBeDefined()
  await ui.unmount()

  const told = JSON.stringify(rows.appended())
  expect(told).toMatch(/added note N.1 in the conversation pane: Ship on Friday/)
  expect(told).toMatch(/added decision D.2 in the conversation pane: Friday it is/)
  expect(told.match(/removed note N.1/g)).toHaveLength(1)
})

test('op delete stages several items with their subtrees and removes them only once the person confirms', async ($, on) => {
  quiet(on)
  const rows = mock.session(on)

  await run($, [
    { op: 'add', title: 'Keep me' },
    { op: 'add', title: 'Clutter' },
    { op: 'add', title: 'Mistake' },
    { op: 'add', parent: 'T.2', title: 'Clutter step' },
    { op: 'add', parent: 'T.2.1', title: 'Clutter sub-step' },
  ])

  const asked = await run($, [{ op: 'delete', ids: ['T.2', 'T.3', 'zz'] }])
  expect(asked).toMatch(/skipped: no item zz/)
  expect(asked).toMatch(/asked the person to confirm deleting T.2, T.3, T.2.1, T.2.1.1/)
  expect(asked).toMatch(/T.2 \[open\] Clutter/)
  expect(asked).toMatch(/Awaiting the person's confirmation to delete: T.2, T.3, T.2.1, T.2.1.1/)

  const again = await run($, [{ op: 'delete', id: 'T.2.1' }])
  expect(again).toMatch(/already awaiting deletion: T.2\.1/)

  expect(await run($, [{ op: 'delete' }])).toMatch(/skipped: delete needs ids/)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'card-delete' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Claude asks to delete T.2 (Clutter), T.3 (Mistake), with 2 tasks under them.' })).toBeDefined()
  await ui.press({ key: 'delete-tasks-yes' })
  expect(await ui.find({ key: 'card-delete' })).toBeUndefined()
  expect(await ui.find({ key: 'ref-T.2' })).toBeUndefined()
  expect(await ui.find({ key: 'ref-T.1' })).toBeDefined()
  await ui.unmount()

  expect(JSON.stringify(rows.appended())).toMatch(/confirmed deleting T.2, T.3, T.2.1, T.2.1.1/)

  const after = await run($, [{ op: 'add', title: 'Next' }])
  expect(after).toMatch(/added T.2/)
  expect(after).not.toMatch(/Clutter|Mistake|Awaiting/)
})

test('the person keeps items Claude asked to delete, and Claude is told', async ($, on) => {
  quiet(on)
  const rows = mock.session(on)

  await run($, [{ op: 'add', title: 'Task' }, { op: 'delete', ids: ['T.1'] }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'delete-tasks-no' })
  expect(await ui.find({ key: 'card-delete' })).toBeUndefined()
  expect(await ui.find({ key: 'ref-T.1' })).toBeDefined()
  await ui.unmount()

  expect(JSON.stringify(rows.appended())).toMatch(/declined deleting T.1/)
  expect(await run($, [])).not.toMatch(/Awaiting/)
})

test('the Finalize button gives Claude the close-out rules and asks it to finalize', async ($, on) => {
  quiet(on)
  const rows = mock.session(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'finalize' })
  await ui.unmount()

  expect(JSON.stringify(rows.appended())).toMatch(/The person pressed Finalize/)
  expect(JSON.stringify(rows.appended())).toMatch(/ALL WORK COMPLETED/)
  expect(sent).toEqual(['Finalize this conversation now.'])
})

test('the Summarize button asks Claude for the session, what was done, what is open and the next step', async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'summarize' })
  await ui.unmount()

  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatch(/^The person pressed Summarize/)
  expect(sent[0]).toMatch(/\*\*About\*\*.*\*\*Done\*\*.*\*\*Open\*\*.*\*\*Next\*\*: one line/)
})

test('the Proceed button asks Claude to carry out the next step it recommended', async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'proceed' })
  await ui.unmount()

  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatch(/^The person pressed Proceed.*next step you most recently recommended/)
})

test('the Sync tasks button asks Claude to update the task tree', async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'sync-tasks' })
  await ui.unmount()

  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatch(/^Update the task tree in the conversation pane/)
})

test('a removed worktree closes the item an earlier version added for it, in a chain with a commit too', () => {
  const start = apply({ items: [], roots: 0, counters: {} }, [
    { op: 'add', title: 'Notes', status: 'active' },
    { op: 'add', parent: 'T.1', title: 'Worktree notes', status: 'active', ref: 'worktree:notes' },
    { op: 'add', parent: 'T.1.1', title: 'Test it' },
  ]).state
  const chain =
    'cd /r/.claude/worktrees/notes && git commit -q -m "feat: notes; and a button" && cd /r && git merge --ff-only -q worktree-notes && git worktree remove .claude/worktrees/notes'
  const after = (hasFailed: boolean, exists: boolean) => {
    const steps = steps_of(chain, '/r', '/h')
    return pane_text(track(start, steps, '', steps.map(() => ({ exists })), hasFailed)).join('\n')
  }

  expect(after(false, false)).toMatch(/T.1.1 \[done\] Worktree notes \(landed\)\n    T.1.1.1 \[done\] Test it$/)
  // after a failed chain the worktree counts as removed only when it is gone
  expect(after(true, true)).toMatch(/T.1.1 \[open\] Worktree notes\n    T.1.1.1 \[open\] Test it$/)
  expect(after(true, false)).toMatch(/T.1.1 \[done\] Worktree notes/)
})

test('a command that only mentions git, in a heredoc or as an argument, tracks nothing', async ($, on) => {
  quiet(on)
  on('tool.call', () => ({ result: { stdout: 'https://github.com/o/r/pull/7', stderr: '' }, text: '', isError: false }) as never)

  await run($, [{ op: 'add', title: 'Docs', status: 'active' }])
  const heredoc = ['cat >> notes.md <<\'EOF\' && echo done', 'run gh pr create --title "x" here', 'EOF'].join('\n')
  await $.tool.call({ tool: 'Bash', command: heredoc })
  await $.tool.call({ tool: 'Bash', command: 'grep -n "gh pr create" register.tsx' })
  await $.tool.call({ tool: 'Bash', command: 'GH_PAGER=x /usr/bin/gh pr create --title "real one"' })

  const tree = await run($, [])
  expect(tree).toMatch(/  T.1.1 \[waiting\] PR #7 real one/)
  expect(tree).not.toMatch(/T.1\.2/)
})

test('a subtree folds under its row, which stays, and Collapse all folds every top-level item', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Root' },
    { op: 'add', parent: 'T.1', title: 'Child' },
    { op: 'add', parent: 'T.1.1', title: 'Grandchild' },
    { op: 'add', title: 'Other' },
    { op: 'add', parent: 'T.2', title: 'Other child' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'fold-T.1.1', link: { href: 'https://act.invalid/fold/T.1.1' } })
  expect(await ui.find({ key: 'ref-T.1.1' })).toBeDefined()
  expect(await ui.find({ key: 'ref-T.1.1.1' })).toBeUndefined()
  expect(await ui.find({ key: 'fold-T.1.1.1' })).toBeUndefined()

  await ui.press({ key: 'fold-all' })
  expect(await ui.find({ key: 'ref-T.1' })).toBeDefined()
  expect(await ui.find({ key: 'ref-T.2' })).toBeDefined()
  expect(await ui.find({ key: 'ref-T.1.1' })).toBeUndefined()
  expect(await ui.find({ key: 'ref-T.2.1' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '  +2' })).toBeDefined()

  await ui.press({ key: 'fold-all' })
  expect(await ui.find({ key: 'ref-T.2.1' })).toBeDefined()
  await ui.unmount()
})

test('the tree controls wrap onto more lines in a narrow pane', async ($, on) => {
  quiet(on)
  for (const surface of ['terminal', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const controls = await ui.find({ key: 'tree-controls' })
    expect(controls?.props.flexWrap).toBe('wrap')
    expect(controls?.props.columnGap).toBe(2)
    expect(await ui.find({ key: 'toggle-done' })).toBeDefined()
    await ui.unmount()
  }
})

test('Collapse all in the view folds a task that holds only notes, and Expand open folds it once it is done', () => {
  const tasks = [[{ op: 'add', title: 'Shipped', status: 'done' }, { op: 'add', title: 'Live' }], [{ op: 'note', parent: 'T.1', text: 'One' }, { op: 'note', parent: 'T.2', text: 'Two' }]].reduce((state, ops) => apply(state, ops as Op[]).state, EMPTY_TASKS)
  const pane = { ...emptySaved(), tasks }
  const folded = (mode: 'expand' | 'collapse' | 'open') => pane_act(pane, { type: 'foldAll', section: 'tasks', mode }, CLAUDE_CODE_HOST).saved.folded
  expect(folded('collapse')).toEqual(['T.1', 'T.2'])
  expect(folded('open')).toEqual(['T.1'])
  expect(folded('expand')).toEqual([])
})

test('Expand open leaves notes under open work unfolded', () => {
  const tasks = [[{ op: 'add', title: 'Live' }], [{ op: 'note', parent: 'T.1', text: 'One' }], [{ op: 'note', parent: 'N.1.1', text: 'More' }]].reduce((state, ops) => apply(state, ops as Op[]).state, EMPTY_TASKS)
  expect(pane_act({ ...emptySaved(), tasks }, { type: 'foldAll', section: 'tasks', mode: 'open' }, CLAUDE_CODE_HOST).saved.folded).toEqual([])
})

test('a click that waited counts for the item it was made on, and for none once that is gone', () => {
  const drawn = apply(EMPTY_TASKS, [{ op: 'add', title: 'One' }, { op: 'add', title: 'Two' }, { op: 'add', kind: 'decision', title: 'Which?', options: ['a'] }]).state
  const now = apply(drawn, [{ op: 'add', title: 'First', position: 1 }]).state
  const press = (action: Parameters<typeof pane_act>[1], tasks = now) => pane_act({ ...emptySaved(), tasks }, action, CLAUDE_CODE_HOST)
  const states = (pane: Saved) => pane.tasks.items.map(item => `${item.id} ${item.title} ${item.status}`)

  expect(states(press({ type: 'done', id: 'T.2', uid: 2 }).saved)).toEqual(['T.1 First open', 'T.2 One open', 'T.3 Two done', 'D.4 Which? waiting'])
  expect(states(press({ type: 'drop', id: 'T.1', uid: 1 }).saved)[1]).toBe('T.2 One dropped')
  expect(press({ type: 'run', id: 'T.1', uid: 1 }).effects).toEqual([{ type: 'submit', text: expect.stringMatching(/^T.2 \(One\)/) }])
  expect(press({ type: 'comment', id: 'T.1', uid: 1, text: 'Hm' }).effects).toEqual([{ type: 'submit', text: 'T.2 (One): Hm' }])
  expect(press({ type: 'answer', id: 'D.3', uid: 3, text: 'a' }).effects).toEqual([{ type: 'submit', text: 'D.4 (Which?): a' }])
  expect(press({ type: 'expand', id: 'T.1', uid: 1, on: true }).saved.expanded).toEqual(['T.2'])

  // an earlier view sends no uid: the pane it was posted gives it, and without one the id counts
  expect(as_drawn({ type: 'done', id: 'T.2' }, to_lists(drawn))).toEqual({ type: 'done', id: 'T.2', uid: 2 })
  expect(states(press({ type: 'done', id: 'T.2' }).saved)[1]).toBe('T.2 One done')

  const gone = confirm_delete({ ...now, pendingDelete: ['T.2'] }).state
  for (const action of [{ type: 'done' }, { type: 'run' }]) {
    const pressed = press({ ...action, id: 'T.1', uid: 1 } as Parameters<typeof pane_act>[1], gone)
    expect(pressed.saved.tasks).toBe(gone)
    expect(pressed.effects).toEqual([])
  }
  // what the person wrote comes back to them
  for (const type of ['answer', 'comment'] as const) {
    const pressed = press({ type, id: 'T.1', uid: 1, text: ' Hm ' }, gone)
    expect(pressed.saved.tasks).toBe(gone)
    expect(pressed.effects).toEqual([{ type: 'undelivered', text: 'Hm', said: 'The item you wrote to (T.1) is gone from the pane, so your text was not sent.' }])
  }
})

test('a click on the drawn pane that waits counts for the item it was made on', async ($, on) => {
  const disk = new_disk({ [pane_file('A')]: JSON.stringify(pane_with('One')) })
  starts(on, 'A', disk)
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  // a save holds up the move and the click, in this order
  const held_up = hold_up()
  disk.wait = call => (call === 'write' ? held_up.done : undefined)
  const saved = run($, [{ op: 'note', parent: 'T.1', text: 'Saves slowly' }])
  await let_run()
  const moved = run($, [{ op: 'add', title: 'First', position: 1 }])
  await let_run()
  const pressed = ui.press({ key: 'acts-1', ...link_to('done/1') })
  await let_run()
  held_up.open()
  await Promise.all([saved, moved, pressed])
  const shown = await run($, [])
  expect(shown).toMatch(/T.1 \[open\] First/)
  expect(shown).toMatch(/T.2 \[done\] One/)
  await ui.unmount()
})

test('smart expand folds a task with only notes when it is done, and a note added later leaves folds alone', () => {
  const step = (pane: Saved, ops: Op[]) => with_tasks(pane, state => apply(state, ops).state, CLAUDE_CODE_HOST)
  let pane = step(emptySaved(), [{ op: 'add', title: 'Live', status: 'active' }])
  pane = step(pane, [{ op: 'note', parent: 'T.1', text: 'A finding' }])
  expect(pane.folded).toEqual([])
  pane = step(pane, [{ op: 'update', id: 'T.1', status: 'done' }])
  expect(pane.folded).toEqual(['T.1'])
  pane = step({ ...pane, folded: [] }, [{ op: 'note', parent: 'T.1', text: 'Another' }])
  expect(pane.folded).toEqual([])
})

test('Expand open folds finished branches and opens the ones with work left', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Shipped', status: 'done' },
    { op: 'add', parent: 'T.1', title: 'Old step', status: 'done' },
    { op: 'add', title: 'Live' },
    { op: 'add', parent: 'T.2', title: 'Done step', status: 'done' },
    { op: 'add', parent: 'T.2.1', title: 'Done detail', status: 'done' },
    { op: 'add', parent: 'T.2', title: 'Open step' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'fold-all' })
  await ui.press({ key: 'expand-open' })
  expect(await ui.find({ key: 'ref-T.1.1' })).toBeUndefined()
  expect(await ui.find({ key: 'ref-T.2.1' })).toBeDefined()
  expect(await ui.find({ key: 'ref-T.2.1.1' })).toBeUndefined()
  expect(await ui.find({ key: 'ref-T.2.2' })).toBeDefined()
  await ui.unmount()
})

test('open PRs are polled: CI and review in the note, a merge closes the item and Claude hears', async ($, on) => {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  const clock = mock.clock(on)
  const rows = mock.session(on)
  mock.store(on)
  let view = { state: 'OPEN', reviewDecision: 'REVIEW_REQUIRED', statusCheckRollup: [{ status: 'IN_PROGRESS', conclusion: null }] }
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify(view), stderr: '' } }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  await run($, [
    { op: 'add', title: 'Ship' },
    { op: 'add', parent: 'T.1', title: 'PR #7 Ship it', status: 'waiting', note: 'CI and merge' },
  ])
  // T.1.1 has no ref, so it is never polled; T.1.2 carries the ref the tracker gives a PR
  await run($, [{ op: 'add', parent: 'T.1', title: 'PR #8 Real', status: 'waiting', note: 'CI and merge', ref: 'pr:o/r#8' } as never])

  await clock.advance(60_000)
  expect(await run($, [])).toMatch(/T.1.2 \[waiting\] PR #8 Real \(CI running, review required\)/)

  view = { state: 'OPEN', reviewDecision: 'APPROVED', statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] }
  await clock.advance(60_000)
  expect(await run($, [])).toMatch(/T.1.2 \[open\] PR #8 Real \(CI failing, approved\)/)

  view = { state: 'MERGED', reviewDecision: 'APPROVED', statusCheckRollup: [] }
  await clock.advance(60_000)
  expect(await run($, [])).toMatch(/T.1.2 \[done\] PR #8 Real \(merged\)/)
  expect(await run($, [])).toMatch(/T.1.1 \[waiting\] PR #7 Ship it \(CI and merge\)/)
  expect(JSON.stringify(rows.appended())).toMatch(/T.1.2 \(PR #8 Real\) is now done: merged/)
})

test('watch checks: when each was checked, a failed gh says why, and a stalled poll is seen', async () => {
  expect(check_label(undefined, 1_000)).toBe('not checked yet')
  expect(check_label({ at: 0 }, 42_000)).toBe('checked 42 s ago')
  expect(check_label({ at: 0, error: 'HTTP 502' }, 5 * 60_000)).toBe('check failed 5 min ago: HTTP 502')
  expect(ago(3 * 3_600_000)).toBe('3 h ago')
  expect(poll_stalled(0, 120_000, 60_000)).toBe(false)
  expect(poll_stalled(0, 120_001, 60_000)).toBe(true)

  const log = { lines: [] as string[] }
  for (let i = 0; i < 5; i++) debug_add(log, `l${i}`, 3)
  expect(log.lines).toEqual(['l2', 'l3', 'l4'])
  expect(debug_line(0, 'poll', 'a\n  b')).toBe('1970-01-01T00:00:00.000Z poll   a ⏎ b')
  expect(debug_path('/home/x', 'abc')).toBe('/home/x/.claude/plugins/logs/vscode-llm-manager/abc.log')
})

test('a watched item shows its last check in the pane, and a failed gh call shows its error', async ($, on) => {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  const clock = mock.clock(on)
  mock.session(on)
  mock.store(on)
  let fail = false
  const view = { state: 'OPEN', reviewDecision: '', statusCheckRollup: [{ status: 'IN_PROGRESS', conclusion: null }] }
  on('process.run', () => ({ value: fail ? { exitCode: 1, stdout: '', stderr: 'HTTP 502: Bad Gateway\nmore' } : { exitCode: 0, stdout: JSON.stringify(view), stderr: '' } }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  await run($, [{ op: 'add', title: 'PR #8 Real', status: 'waiting', ref: 'pr:o/r#8' } as never])
  await clock.advance(60_000)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'details-T.1', link: { href: 'https://act.invalid/details/T.1' } })
  expect((await ui.find({ key: 'detail-T.1' }))?.text).toMatch(/CI runningpr:o\/r#8 · checked \d+ s ago/)

  fail = true
  await clock.advance(60_000)
  expect((await ui.find({ key: 'detail-T.1' }))?.text).toMatch(/pr:o\/r#8 · check failed \d+ s ago: HTTP 502: Bad Gateway/)
  await ui.unmount()
})

test('comments on a task show under it when expanded, the person first and Claude replying', async ($, on) => {
  quiet(on)
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)
  await run($, [{ op: 'add', title: 'Pane', description: 'The pane' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'details-T.1', link: { href: 'https://act.invalid/details/T.1' } })
  await ui.input({ key: 'input-1', text: 'Make it blue' })
  await run($, [{ op: 'update', id: 'T.1', comment: 'Blue it is' }])

  expect((await ui.find({ key: 'comment-T.1-0' }))?.text).toBe('You: Make it blue')
  expect((await ui.find({ key: 'comment-T.1-1' }))?.text).toBe('Claude: Blue it is')
  await ui.unmount()

  const pane = await run($, [])
  expect(pane).toContain('T.1 [open] Pane\n  > person: Make it blue\n  > claude: Blue it is')
  expect(pane).not.toMatch(/comments?\}/)
})

test("a comment can record the person's words from the chat as theirs", async ($, on) => {
  quiet(on)
  await run($, [{ op: 'add', title: 'Where?', options: ['Here', 'There'] }])
  await run($, [{ op: 'update', id: 'T.1', status: 'done', note: 'Here', comment: 'put it here', by: 'person' }])
  expect(await run($, [])).toContain('D.1 [decision, done] Where? (Here)\n  > person: put it here')
})

test('the outline gives each comment its author and text, nested and oldest first, multi-line kept readable', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Plan' },
    { op: 'add', parent: 'T.1', title: 'Clients?', kind: 'decision', options: ['Plugins', 'Core'] },
  ])
  await run($, [{ op: 'update', id: 'T.1.1', comment: 'clients should be plugins, per app\nand each one ships alone', by: 'person' }])
  await run($, [{ op: 'update', id: 'T.1.1', comment: 'Noted', by: 'agent' }])

  expect(await run($, [])).toContain(
    [
      'T.1 [waiting; shows pending decision from below] Plan',
      '  D.1.1 [decision, waiting] Clients?',
      '    > person: clients should be plugins, per app',
      '              and each one ships alone',
      '    > agent: Noted',
    ].join('\n'),
  )
})

test('open titles are blue, ones waiting on a decision yellow, closed ones uncoloured', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Open' },
    { op: 'add', title: 'Asks' },
    { op: 'add', parent: 'T.2', title: 'Which?', options: ['x', 'y'] },
    { op: 'add', title: 'Shut', status: 'done' },
  ])

  // the terminal keeps coloured title buttons; elsewhere titles are links
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: 'Open' }))?.props.color).toBe('suggestion')
  expect((await ui.find({ type: 'Text', text: 'Asks' }))?.props.color).toBe('warning')
  expect((await ui.find({ type: 'Text', text: 'Which?' }))?.props.color).toBe('warning')
  expect((await ui.find({ type: 'Text', text: 'Shut' }))?.props.color).toBeUndefined()
  await ui.unmount()
})

test('the new-task field adds a top-level task, prompts Claude, and the title opens details', async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  await run($, [{ op: 'add', title: 'First', description: 'Has a body' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.input({ key: 'new-task', text: 'Write the docs' })
  expect(await ui.find({ key: 'ref-T.2' })).toBeDefined()
  expect((await ui.find({ key: 'details-T.2' }))?.props.text).toMatch(/\*\*\[Write the docs\]/)
  await ui.press({ key: 'details-T.1', link: { href: 'https://act.invalid/details/T.1' } })
  expect(await ui.find({ type: 'Markdown', text: 'Has a body' })).toBeDefined()
  await ui.unmount()

  expect(sent).toEqual(['T.2 (Write the docs): new task added in the conversation pane.'])
})

test('a row without children keeps an empty chevron slot', async ($, on) => {
  quiet(on)
  await run($, [{ op: 'add', title: 'Leaf' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'fold-T.1' })).toBeUndefined()
  expect(await ui.find({ key: 'slot-T.1' })).toBeDefined()
  await ui.unmount()
})

test('auto-close leaves a parent its own status when its children close, and folds the branch once it closes too', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Root' },
    { op: 'add', parent: 'T.1', title: 'Mid' },
    { op: 'add', parent: 'T.1.1', title: 'Leaf one' },
    { op: 'add', parent: 'T.1.1', title: 'Leaf two' },
  ])

  await run($, [{ op: 'update', id: 'T.1.1.1', status: 'done' }, { op: 'update', id: 'T.1.1.2', status: 'dropped' }])
  expect(await run($, [])).toMatch(/T.1 \[open\] Root\n  T.1.1 \[open\] Mid/)

  await run($, [{ op: 'update', id: 'T.1.1', status: 'waiting' }])
  expect(await run($, [])).toMatch(/T.1.1 \[waiting\] Mid/)

  const tree = await run($, [{ op: 'update', id: 'T.1.1', status: 'done' }, { op: 'update', id: 'T.1', status: 'done' }])
  expect(tree).toMatch(/T\.1 \[done\] Root \[\+3 folded\]/)
  const fullTree = ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops: [], includeDone: true } as never)) as { text?: string }).text ?? ''
  expect(fullTree).toMatch(/T\.1 \[done\] Root\n  T\.1\.1 \[done\] Mid/)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'ref-T.1.1' })).toBeUndefined()
  await ui.press({ key: 'fold-T.1', link: { href: 'https://act.invalid/fold/T.1' } })
  expect(await ui.find({ key: 'ref-T.1.1' })).toBeDefined()
  await ui.unmount()
})

test('smart expand keeps a fold the person set until new work lands under it, then opens that branch', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Root' },
    { op: 'add', parent: 'T.1', title: 'Leaf one' },
    { op: 'add', title: 'Other' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'fold-T.1', link: { href: 'https://act.invalid/fold/T.1' } })
  expect(await ui.find({ key: 'ref-T.1.1' })).toBeUndefined()

  // work elsewhere leaves the fold as the person set it
  await run($, [{ op: 'update', id: 'T.2', status: 'active' }, { op: 'add', parent: 'T.2', title: 'Elsewhere' }])
  expect(await ui.find({ key: 'ref-T.1.1' })).toBeUndefined()

  // a new item under it opens the branch
  await run($, [{ op: 'add', parent: 'T.1', title: 'Leaf two' }])
  expect(await ui.find({ key: 'ref-T.1.2' })).toBeDefined()
  await ui.unmount()
})

test('with auto-close off, parents stay open and nothing folds', async ($, on) => {
  quiet(on)
  await run($, [
    { op: 'add', title: 'Root' },
    { op: 'add', parent: 'T.1', title: 'Leaf' },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'auto-close' })
  expect((await ui.find({ key: 'auto-close' }))?.props.label).toBe('Auto-close: off')
  await run($, [{ op: 'update', id: 'T.1.1', status: 'done' }])
  expect(await ui.find({ key: 'ref-T.1.1' })).toBeDefined()
  await ui.unmount()

  expect(await run($, [])).toMatch(/T.1 \[open\] Root/)
})

test('the usage section shows the context fill with Compact beside it, and holds session and weekly to their own Ask-at', async ($, on) => {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  mock.store(on)
  mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  mock.session(on)
  const reading = {
    startedAt: 0,
    context: { window: 200000, tokens: 68000, percent: 34 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 60, resetsAt: '2026-12-01T12:00:00Z' },
      { kind: 'seven_day', percentUsed: 45, resetsAt: '2026-12-05T00:00:00Z' },
    ],
  }
  on('session.usage', () => ({ value: reading }))
  on('session.measure', () => ({ changed: ['context'] }) as never)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'usage-context' }))?.text).toMatch(/Context.*34%.*68k \/ 200k tokens/)
  expect(await ui.find({ key: 'compact-now' })).toBeDefined()
  expect((await ui.find({ key: 'usage-threshold-session' }))?.props.value).toBe('80')
  expect((await ui.find({ key: 'usage-threshold-weekly' }))?.props.value).toBe('80')
  expect(await run($, [])).not.toMatch(/usage at/)

  await ui.select({ key: 'usage-threshold-weekly', value: '50' })
  reading.rateLimits[1]!.percentUsed = 55
  await ui.select({ key: 'usage-threshold-session', value: '95' })
  await ui.unmount()
  await $.session.measure({ context: { window: 200000, tokens: 90000, percent: 45 }, rateLimits: reading.rateLimits, changed: ['context'] } as never)

  const pane = await run($, [])
  expect(pane).toMatch(/\[decision, waiting\] Weekly usage at 55%/)
  expect(pane).not.toMatch(/Session usage at/)
})

test('usage bars show each window and crossing the threshold asks once, with halt resuming at reset', async ($, on) => {
  use_disk(on, new_disk())
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  mock.store(on)
  const clock = mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  const rows = mock.session(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {},
      rateLimits: [
        { kind: 'seven_day', percentUsed: 41, resetsAt: '2026-12-05T00:00:00Z' },
        { kind: 'five_hour', percentUsed: 85.5, resetsAt: '2026-12-01T12:00:00Z' },
        { kind: 'seven_day_fable', percentUsed: 12 },
      ],
    },
  }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'usage-five_hour' }))?.text).toMatch(/Session.*85\.5%.*resets in 2h 0m/)
  expect((await ui.find({ key: 'usage-seven_day' }))?.text).toMatch(/Weekly.*41%/)
  expect((await ui.find({ key: 'usage-seven_day_fable' }))?.text).toMatch(/Weekly Fable.*12%/)

  expect(await run($, [])).toMatch(/D.1 \[decision, waiting\] Session usage at 85\.5%/)
  expect(JSON.stringify(rows.appended())).toMatch(/past the 80% threshold/)

  await ui.press({ key: 'pick-1-1' })
  await ui.unmount()
  expect(sent[0]).toMatch(/^D.1 \(Session usage at 85\.5%: how should Claude go on\?\): Halt and resume at reset\. .*resumes this conversation at 2026-12-01T12:00:00Z/)

  await clock.advance(2 * 60 * 60 * 1000)
  expect(sent[1]).toMatch(/usage limit has reset/)
})

test('a stop that is not a usage limit arms no resume, nor one whose window already reset', { timeoutMs: SLOW_RUNNER_MS }, async ($, on) => {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('classic.StopFailure', () => ({}))
  mock.store(on)
  const clock = mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  mock.session(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {},
      rateLimits: [
        { kind: 'seven_day', percentUsed: 60, resetsAt: '2026-12-05T00:00:00Z' },
        { kind: 'five_hour', percentUsed: 100, resetsAt: '2026-12-01T12:00:00Z' },
      ],
    },
  }))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  await $.classic.StopFailure({ error: 'overloaded' } as never)
  await clock.advance(3 * 60 * 60 * 1000)
  expect(sent.some(t => /pause is over/.test(t))).toBe(false)

  await $.classic.StopFailure({ error: 'rate_limit' } as never)
  await clock.advance(10 * 60 * 1000)
  expect(sent.some(t => /pause is over/.test(t))).toBe(false)
})

test('a turn stopped at a usage limit resumes on its own a minute after the full window resets', async ($, on) => {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('classic.StopFailure', () => ({}))
  mock.store(on)
  const clock = mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  mock.session(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {},
      rateLimits: [
        { kind: 'seven_day', percentUsed: 60, resetsAt: '2026-12-05T00:00:00Z' },
        { kind: 'five_hour', percentUsed: 100, resetsAt: '2026-12-01T12:00:00Z' },
      ],
    },
  }))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  await $.classic.StopFailure({ error: 'rate_limit' } as never)
  await clock.advance(2 * 60 * 60 * 1000)
  expect(sent.some(t => /pause is over/.test(t))).toBe(false)
  await clock.advance(60 * 1000)
  expect(sent.filter(t => /pause is over/.test(t)).length).toBe(1)
})

test('the Compact button in the usage section compacts at once', async ($, on) => {
  quiet(on)
  const compacted: unknown[] = []
  on('session.compact', (_: unknown, e: unknown) => (compacted.push(e), { skip: 'test' }) as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'compact-now' })
  await ui.unmount()

  expect(compacted).toHaveLength(1)
  expect(JSON.stringify(compacted[0])).toMatch(/The person asked to compact/)
})

test('auto-compact compacts after a turn in which a task at the chosen depth closed', async ($, on) => {
  quiet(on)
  mock.store(on)
  const clock = mock.clock(on)
  on('turn.complete', () => ({ text: 'ok' }) as never)
  const compacted: unknown[] = []
  on('session.compact', (_: unknown, e: unknown) => (compacted.push(e), { skip: 'test' }) as never)
  await run($, [
    { op: 'add', title: 'Root' },
    { op: 'add', parent: 'T.1', title: 'Step' },
    { op: 'add', title: 'Other' },
  ])

  // off by default; once the person turns it on, up to level 2 (atomic tasks)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect((await ui.find({ key: 'auto-compact' }))?.props.label).toBe('Auto-compact: off')
  await ui.press({ key: 'auto-compact' })
  expect((await ui.find({ key: 'auto-compact' }))?.props.label).toBe('Auto-compact: on')
  expect((await ui.find({ key: 'compact-depth' }))?.props.value).toBe('2')
  await ui.unmount()

  // closing T.1.1 and then its parent a closes a top-level task
  await run($, [{ op: 'update', id: 'T.1.1', status: 'dropped' }, { op: 'update', id: 'T.1', status: 'done' }])
  await $.turn.complete({ reason: 'answer', answer: 'ok' } as never)
  await clock.advance(1)
  expect(compacted).toHaveLength(1)

  await run($, [{ op: 'update', id: 'T.2', status: 'done' }])
  await $.turn.complete({ reason: 'answer', answer: 'ok' } as never)
  await clock.advance(1)
  expect(compacted).toHaveLength(2)

  await $.turn.complete({ reason: 'answer', answer: 'ok' } as never)
  await clock.advance(1)
  expect(compacted).toHaveLength(2)
})

test('the usage heading folds its section', async ($, on) => {
  quiet(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'compact-now' })).toBeDefined()
  await ui.press({ key: 'section-usage' })
  expect(await ui.find({ key: 'compact-now' })).toBeUndefined()
  await ui.press({ key: 'section-usage' })
  expect(await ui.find({ key: 'compact-now' })).toBeDefined()
  await ui.unmount()
})

test('a prompt puts the tasks tool back when the session lost it, and gives up when it stays away', async ($, on) => {
  quiet(on)
  const registered: string[] = []
  on('tool.register', (_: unknown, e: { name: string }) => (registered.push(e.name), { value: { tool: `mcp__vscode-llm-manager__${e.name}` } }) as never)
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)
  let listed = [{ name: TOOL, description: '', mcp: true }]
  on('tool.list', () => ({ value: listed }) as never)
  const prompt = () => $.prompt.submit({ text: 'Go on' })
  await prompt()
  expect(registered).toEqual([])
  listed = []
  await prompt()
  expect(registered).toEqual(['tasks'])
  for (let k = 0; k < 5; k++) await prompt()
  expect(registered).toHaveLength(3)
})

// ---------------------------------------------------------------- one tree in the plugin's own pane

// a task with a note and two open decisions, and a second task with a settled one
async function one_tree($: any): Promise<void> {
  await run($, [{ op: 'add', title: 'Pane', status: 'active' }, { op: 'add', title: 'Release' }])
  await run($, [
    { op: 'note', parent: 'T.1', title: 'Cause', text: 'The cache is stale' },
    { op: 'add', parent: 'T.1', title: 'Which cache?', options: ['Redis', 'Memory'] },
    { op: 'add', parent: 'T.1', title: 'Which colour?', options: ['Blue', 'Red'] },
    { op: 'add', parent: 'T.2', kind: 'decision', title: 'Ship it?', status: 'done', note: 'Friday', options: ['Friday', 'Monday'] },
  ])
}
const rows_of = async (ui: any): Promise<string[]> => {
  const keys_in = (at: any): string[] => (Array.isArray(at) ? at.flatMap(keys_in) : at === null || typeof at !== 'object' ? [] : [String(at.key ?? at.props?.key ?? ''), ...keys_in(at.children ?? at.props?.children)])
  return keys_in(await ui.drawn()).filter(key => key.startsWith('row-')).map(key => key.slice('row-'.length))
}

for (const surface of ['terminal', 'vscode'] as const) {
  test(`the drawn pane is one tree with notes and decisions in their places, and no cards for them (${surface})`, async ($, on) => {
    quiet(on)
    on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)
    await one_tree($)
    const ui = await $.ui.mount({ ...PANE, surface })
    const press = (key: string, act: string) => ui.press(surface === 'terminal' ? { key } : { key, ...link_to(act) })
    expect(await rows_of(ui)).toEqual(['T.1', 'N.1.1', 'D.1.2', 'D.1.3', 'T.2', 'D.2.1'])
    // the id and the title stand beside each other
    const row_in = (at: any): any => (at === null || typeof at !== 'object' ? undefined : at.props?.key === 'row-T.1' ? at : (at.children ?? []).map(row_in).find((found: unknown) => found !== undefined))
    expect(JSON.stringify(row_in(await ui.drawn()))).not.toContain('"column"')
    for (const key of ['card-notes', 'card-decisions', 'section-notes', 'section-decisions']) expect(await ui.find({ key })).toBeUndefined()
    // a settled decision says its answer beside its title; a note opens to its text
    expect((await ui.find({ key: 'answer-D.2.1' }))?.text).toBe('→ Friday')
    expect(await ui.find({ type: 'Markdown', text: 'The cache is stale' })).toBeUndefined()
    await press('details-N.1.1', 'details/N.1.1')
    expect(await ui.find({ type: 'Markdown', text: 'The cache is stale' })).toBeDefined()
    expect(await ui.find({ key: 'reply-3' })).toBeUndefined()
    await ui.unmount()
  })
}

test('the kind filter of the drawn pane shows each match under what it belongs to', async ($, on) => {
  quiet(on)
  await one_tree($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'fold-T.1' })
  const options = (await ui.find({ key: 'kind-filter' }))?.props.options as { value: string; label: string }[]
  expect(options.map(o => o.label)).toEqual(['Everything', 'Only notes (1)', 'Only open decisions (2)', 'Only decisions (3)'])
  const shown: Record<string, string[]> = {}
  for (const value of ['notes', 'open_decisions', 'decisions']) {
    await ui.select({ key: 'kind-filter', value })
    shown[value] = await rows_of(ui)
  }
  expect(shown).toEqual({ notes: ['T.1', 'N.1.1'], open_decisions: ['T.1', 'D.1.2', 'D.1.3'], decisions: ['T.1', 'D.1.2', 'D.1.3', 'T.2', 'D.2.1'] })
  await ui.press({ key: 'hide-decisions' })
  expect(await ui.find({ key: 'detail-D.1.2' })).toBeUndefined()
  await ui.press({ key: 'show-open-decisions' })
  expect(await ui.find({ key: 'detail-D.1.2' })).toBeDefined()
  expect(await ui.find({ key: 'detail-D.2.1' })).toBeUndefined()
  await ui.press({ key: 'show-decisions' })
  expect(await ui.find({ key: 'detail-D.2.1' })).toBeDefined()
  await ui.press({ key: 'show-everything' })
  expect(await rows_of(ui)).toEqual(['T.1', 'T.2', 'D.2.1'])
  await ui.unmount()
})

test('Hide done leaves notes with their tasks and counts what it hides', async ($, on) => {
  quiet(on)
  await one_tree($)
  await run($, [{ op: 'add', title: 'Shipped', status: 'done' }, { op: 'add', title: 'Dropped', status: 'dropped' }])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'toggle-done' })
  expect(await rows_of(ui)).toEqual(['T.1', 'N.1.1', 'D.1.2', 'D.1.3', 'T.2'])
  expect(await ui.find({ type: 'Text', text: '✓ 1 done · ✕ 1 dropped' })).toBeDefined()
  await ui.unmount()
})

test('open decisions stand above the tree of the drawn pane, and a press there shows the question whatever hides it', async ($, on) => {
  quiet(on)
  const scrolled: unknown[] = []
  on('ui.scroll', (_: unknown, e: unknown) => (scrolled.push(e), {}) as never)
  await one_tree($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'fold-T.1' })
  await ui.select({ key: 'kind-filter', value: 'notes' })
  expect((await ui.find({ key: 'go-to-4' }))?.props.label).toBe('D.1.2 Which cache?')
  await ui.press({ key: 'go-to-4' })
  expect(await rows_of(ui)).toEqual(['T.1', 'N.1.1', 'D.1.2', 'D.1.3', 'T.2', 'D.2.1'])
  expect(await ui.find({ key: 'pick-4-0' })).toBeDefined()
  await ui.unmount()
})

test('a second quick press in the drawn pane answers no other question and removes no other note', async ($, on) => {
  quiet(on)
  const clock = mock.clock(on, { now: 1_000_000 })
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  await run($, [{ op: 'add', title: 'Pane' }])
  await run($, [
    ...['one', 'two', 'three'].map(title => ({ op: 'note', parent: 'T.1', title, text: '' })),
    { op: 'add', parent: 'T.1', title: 'First?', options: ['Yes'] },
    { op: 'add', parent: 'T.1', title: 'Second?', options: ['Yes'] },
  ])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'unnote-2' })
  await ui.press({ key: 'unnote-3' })
  expect(await rows_of(ui)).toEqual(['T.1', 'N.1.1', 'N.1.2', 'D.1.3', 'D.1.4'])
  await clock.advance(1000)
  await ui.press({ key: 'unnote-3' })
  expect(await rows_of(ui)).toEqual(['T.1', 'N.1.1', 'D.1.2', 'D.1.3'])

  await ui.select({ key: 'kind-filter', value: 'open_decisions' })
  await ui.press({ key: 'pick-5-0' })
  await ui.press({ key: 'pick-6-0' })
  expect(sent).toEqual(['D.1.2 (First?): Yes'])
  await clock.advance(1000)
  await ui.press({ key: 'pick-6-0' })
  expect(sent).toEqual(['D.1.2 (First?): Yes', 'D.1.3 (Second?): Yes'])
  await ui.unmount()
})

test('the same answer pressed twice before the pane is drawn again counts once', async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  await run($, [{ op: 'add', title: 'Ship it?', options: ['Yes', 'No'] }])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await Promise.allSettled([ui.press({ key: 'pick-1-0' }), ui.press({ key: 'pick-1-0' })])
  await ui.unmount()
  expect(sent).toEqual(['D.1 (Ship it?): Yes'])
  expect((await run($, [])).match(/> person: Yes/g)).toHaveLength(1)
})

for (const has_box of [true, false]) {
  test(`words for an item that is gone go back to the person (${has_box ? 'with' : 'without'} a prompt box)`, async ($, on) => {
    const disk = new_disk({ [pane_file('A')]: JSON.stringify(pane_with('One')) })
    const { toasts, clock } = starts(on, 'A', disk)
    const { send, end } = vscode_window(on, disk)
    const filled: string[] = []
    on('prompt.read', () => ({ value: { text: '', cursor: 0 } }) as never)
    on('prompt.fill', (_: unknown, e: { text: string }) => (filled.push(e.text), { isFilled: has_box, text: e.text, cursor: 0 }) as never)
    const sent: string[] = []
    on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
    await $.session.start(START)
    await run($, [{ op: 'add', title: 'Which?', options: ['a', 'b'] }])
    await run($, [{ op: 'delete', ids: ['D.2'] }])
    await clock.advance(1)
    await let_run()
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    // a save holds up the delete, confirmed in the VS Code view, and the answer typed here meanwhile
    const held_up = hold_up()
    disk.wait = call => (call === 'write' ? held_up.done : undefined)
    const saved = run($, [{ op: 'note', parent: 'T.1', text: 'Saves slowly' }])
    await let_run()
    send([{ type: 'confirmDelete' }])
    await let_run()
    const answered = ui.input({ key: 'input-2', text: 'Neither, use c' })
    await let_run()
    held_up.open()
    await Promise.all([saved, answered])
    // and one more from the view, for the item that is gone
    send([{ type: 'comment', id: 'D.2', uid: 2, text: 'Or d' }])
    await let_run()
    await let_run()
    await ui.unmount()
    await end()
    expect(sent).toEqual([])
    expect(filled).toEqual(['Neither, use c', 'Or d'])
    const said = 'The item you wrote to (D.2) is gone from the pane, so your text was not sent.'
    expect(toasts).toEqual(['Neither, use c', 'Or d'].map(words => (has_box ? `${said} It is in the prompt box.` : `${said} You wrote: ${words}`)))
  })
}

test('a limit that resets without a halt asks the person whether to go on, once', async ($, on) => {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  mock.store(on)
  mock.session(on)
  const clock = mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  on('session.usage', () => ({
    value: { startedAt: 0, context: {}, rateLimits: [{ kind: 'five_hour', percentUsed: 92, resetsAt: '2026-12-01T11:00:00Z' }] },
  }))

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  await run($, [{ op: 'update', id: 'T.1', status: 'done', note: 'Stop and wait for instructions' }])
  expect(await run($, [])).not.toMatch(/has reset/)

  await clock.advance(60 * 60 * 1000)
  const tree = await run($, [])
  expect(tree).toMatch(/D.2 \[decision, waiting\] Session limit has reset: go on\?/)
  expect(tree.match(/has reset/g)).toHaveLength(1)
})

// a store whose entries a test reads and writes, as another session would
function shared_store(on: any, kv: Record<string, unknown>) {
  on('store.get', (_: unknown, e: { key: string }) => ({ value: kv[e.key] }))
  on('store.set', (_: unknown, e: { key: string; value: unknown }) => ((kv[e.key] = e.value), { value: undefined }))
  on('store.delete', (_: unknown, e: { key: string }) => (delete kv[e.key], { value: undefined }))
  on('store.keys', () => ({ value: Object.keys(kv) }))
}

function weekly_at_85(on: any) {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: {}, rateLimits: [{ kind: 'seven_day', percentUsed: 85, resetsAt: '2026-12-05T00:00:00Z' }] },
  }))
}

const WEEKLY = 'usage:seven_day@2026-12-05T00:00:00Z'

test('a usage answer given in an earlier session is adopted instead of asked again', async ($, on) => {
  weekly_at_85(on)
  shared_store(on, { 'usage-answers': { [WEEKLY]: 'Reduce token usage' } })
  const rows = mock.session(on)
  mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  expect(await run($, [])).toMatch(/D.1 \[decision, done\] Weekly usage at 85%.*Reduce token usage \(answered earlier\)/)
  expect(JSON.stringify(rows.appended())).toMatch(/answered in another session: Reduce token usage\. Work leaner/)
})

test('an open usage decision is settled when another session answers it', async ($, on) => {
  weekly_at_85(on)
  const kv: Record<string, unknown> = {}
  shared_store(on, kv)
  mock.session(on)
  const clock = mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  expect(await run($, [])).toMatch(/D.1 \[decision, waiting\] Weekly usage at 85%/)

  kv['usage-answers'] = { [WEEKLY]: 'Stop and wait for instructions' }
  await clock.advance(30_000)
  expect(await run($, [])).toMatch(/D.1 \[decision, done\].*Stop and wait for instructions \(answered earlier\)/)
})

test('answering a usage decision in the pane stores it for other sessions', async ($, on) => {
  weekly_at_85(on)
  const kv: Record<string, unknown> = {}
  shared_store(on, kv)
  mock.session(on)
  mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'pick-1-0' })
  await ui.unmount()
  expect(kv['usage-answers']).toEqual({ [WEEKLY]: 'Reduce token usage' })
})

test('Delete asks first, then runs the bundled delete script on this conversation; /delete runs it too', async ($, on) => {
  quiet(on, 's9')
  const ran: string[][] = []
  on('process.run', (_: unknown, e: { argv: string[] }) => (ran.push([...e.argv]), { value: { exitCode: 0, stdout: 'deleting x (s9) in the background', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'delete' })
  expect(ran.filter(a => /delete-conversation/.test(a[1] ?? ''))).toEqual([])
  await ui.press({ key: 'delete-no' })
  expect(await ui.find({ key: 'delete-yes' })).toBeUndefined()
  await ui.press({ key: 'delete' })
  await ui.press({ key: 'delete-yes' })
  await ui.unmount()

  const script = ran.filter(a => /scripts\/delete-conversation\.py$/.test(a[1] ?? ''))
  expect(script.map(a => a.slice(2))).toEqual([['s9']])

  const typed = await $.command.run({ command: 'delete', args: 'abc123' } as never)
  expect(String((typed as { text?: string }).text)).toMatch(/deleting/)
  expect(ran.filter(a => /delete-conversation/.test(a[1] ?? '')).at(-1)?.slice(2)).toEqual(['abc123'])

  // /sweep lists the leftovers of conversations that are gone; /sweep remove removes them
  await $.command.run({ command: 'sweep', args: '' } as never)
  expect(ran.at(-1)?.slice(2)).toEqual(['--sweep'])
  await $.command.run({ command: 'sweep', args: 'remove' } as never)
  expect(ran.at(-1)?.slice(2)).toEqual(['--sweep', '--remove'])
})

test('an agent starts briefed to leave one note under the task being worked on, and to add no tasks', async ($, on) => {
  quiet(on)
  const prompts: Record<string, string> = {}
  on('agent.spawn', (_: unknown, e: { prompt: string; subagentType: string }) => ((prompts[e.subagentType] = e.prompt), { model: 'test' }) as never)
  await run($, [
    { op: 'add', title: 'Port the charts', status: 'active' },
    { op: 'add', parent: 'T.1', title: 'X-Budget', status: 'active' },
  ])

  for (const type of ['general-purpose', 'Explore']) {
    await $.agent.spawn({ prompt: 'Port X-Budget.', subagentType: type })
    expect(prompts[type]).toMatch(/mcp__vscode-llm-manager__tasks/)
    expect(prompts[type]).toMatch(/in one note under item T.1.1 \("X-Budget"\).*as you go and not at the end.*stands alone/)
    expect(prompts[type]).toMatch(/Add no tasks and change none/)
    expect(prompts[type]).toMatch(/Port X-Budget\.$/)
  }

  // from the first start on, a new task names its section and is marked as added later
  const later = await run($, [{ op: 'add', title: 'Adrift' }, { op: 'add', parent: 'T.1', title: 'Step' }, { op: 'add', parent: '', title: 'New request' }])
  expect(later).toMatch(/skipped "Adrift": an agent has started, so a new task names its section/)
  expect(later).toMatch(/  T.1.2 \[open; added later\] Step\nT.2 \[open; added later\] New request/)
})

test('the session card shows the storage session ID and peer messaging IDs with copy buttons', async ($, on) => {
  const sid = 'f570268a-f457-4d11-86f6-eaba2fd440f5'
  const toasts: string[] = []
  const copied: string[] = []
  shared_store(on, {})
  on('fs.exists', () => ({ value: false }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.id', () => ({ value: sid }))
  on('ui.toast', (_: unknown, e: { text?: string; message?: string }) => (toasts.push(String(e.text ?? e.message ?? JSON.stringify(e))), { value: undefined }) as never)
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const cmd = e.argv[2] ?? ''
    if (cmd.includes('$HOME')) {
      return { value: { exitCode: 0, stdout: '/home/test', stderr: '' } } as never
    }
    if (cmd.includes('.claude/sessions/*.json')) {
      return {
        value: {
          exitCode: 0,
          stdout: JSON.stringify({
            sessionId: sid,
            pid: 222684,
            name: 'WPE-Node',
            messagingSocketPath: '/run/user/1000/cc-socks/222684.sock',
          }),
          stderr: '',
        },
      } as never
    }
    if (cmd.includes('wl-copy')) {
      copied.push(cmd)
      return { value: { exitCode: 0, stdout: '', stderr: '' } } as never
    }
    return { value: { exitCode: 1, stdout: '', stderr: '' } } as never
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: sid })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'WPE-Node' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'uds:/run/user/1000/cc-socks/222684.sock' })).toBeDefined()

  await ui.press({ key: 'copy-session-id' })
  await ui.press({ key: 'copy-peer-name' })
  await ui.press({ key: 'copy-peer-address' })
  await ui.unmount()

  expect(copied.some(c => c.includes(sid))).toBe(true)
  expect(copied.some(c => c.includes('WPE-Node'))).toBe(true)
  expect(copied.some(c => c.includes('uds:/run/user/1000/cc-socks/222684.sock'))).toBe(true)
  expect(toasts).toEqual(['Copied session ID', 'Copied peer name', 'Copied peer address'])
})

test('rich text splits mermaid and svg fences and images out of the markdown, other fences stay', () => {
  const text = [
    'Before',
    '```mermaid',
    'graph LR; A-->B',
    '```',
    '```ts',
    'const x = "![not](a.png)"',
    '```',
    'See ![shot](shots/after.png) here',
    '```svg',
    '<svg/>',
    '```',
  ].join('\n')
  expect(parts(text)).toEqual([
    { kind: 'md', text: 'Before' },
    { kind: 'mermaid', source: 'graph LR; A-->B' },
    { kind: 'md', text: '```ts\nconst x = "![not](a.png)"\n```\nSee ' },
    { kind: 'image', alt: 'shot', src: 'shots/after.png' },
    { kind: 'md', text: ' here' },
    { kind: 'svg', source: '<svg/>' },
  ])
})

test('the files a text names are collected for buttons; a link keeps its label, URLs and code are left alone', () => {
  const { text, files } = file_refs(
    'Edit [tree](core/tree.ts#L10), /etc/hosts and ~/notes/a.md; see https://example.com/x and `/not/this` or [top](#top) and [old](file:///x/y.md).',
    '/repo/plugin',
    '/home/me',
  )
  expect(text).toBe('Edit tree, /etc/hosts and ~/notes/a.md; see https://example.com/x and `/not/this` or [top](#top) and old.')
  expect(files).toEqual([
    { label: 'tree', path: '/repo/plugin/core/tree.ts', line: 10 },
    { label: '/etc/hosts', path: '/etc/hosts' },
    { label: '~/notes/a.md', path: '/home/me/notes/a.md' },
    { label: 'old', path: '/x/y.md' },
  ])
  expect(open_target(files[0]!)).toBe('/repo/plugin/core/tree.ts:10')
  expect(locate('https://x.org/a.png', '/r', '/h')).toEqual({ url: 'https://x.org/a.png' })
  expect(locate('../b.png', '/r/s', '/h')).toEqual({ file: '/r/b.png' })
  expect(locate('data:image/png;base64,AA', '/r', '/h')).toBeUndefined()
})

test('a file a note names is an inline link that opens it in the editor; the terminal gets a button', async ($, on) => {
  quiet(on)
  const ran: string[][] = []
  on('process.run', (_: unknown, e: { argv: string[] }) => (ran.push([...e.argv]), { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  await run($, [{ op: 'note', text: 'See [the README](/p/README.md#L3).' }])

  const href = 'https://open.file.invalid/p/README.md#L3'
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'details-N.1', ...link_to('details/N.1') })
  const md = await ui.find({ key: 'md-desc-text-N.1-0' })
  expect(md?.props.text).toBe(`See [the README](${href}).`)
  expect(md?.props.pressableLinks).toEqual([href])
  expect(await ui.find({ key: 'file-desc-text-N.1-0-0' })).toBeUndefined()
  await ui.press({ key: 'md-desc-text-N.1-0', link: { href } })
  await ui.unmount()
  expect(ran.some(a => a.at(-1) === '/p/README.md:3' && /codium code/.test(a[2] ?? ''))).toBe(true)

  const term = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await term.find({ type: 'Markdown', text: 'See the README.' })).toBeDefined()
  expect((await term.find({ key: 'file-desc-text-N.1-0-0' }))?.props.label).toBe('↗ the README:3')
  await term.unmount()
})

test('a path to a picture in pane text is drawn as the picture, not a link', async ($, on) => {
  quiet(on)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: 'no magick', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  await run($, [{ op: 'note', text: 'Before: ~/shots/before.png and [the after shot](/p/after.webp); code in /p/a.ts' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'details-N.1', ...link_to('details/N.1') })
  // drawn as pictures: here the render fails, and says so in the picture's place
  expect(await ui.find({ type: 'Text', text: /^(◌ drawing )?~\/shots\/before\.png/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^(◌ drawing )?the after shot/ })).toBeDefined()
  expect((await ui.find({ key: 'md-desc-text-N.1-0' }))?.props.pressableLinks).toEqual(['https://open.file.invalid/p/a.ts'])
  await ui.unmount()
})

test('a description draws its svg as a picture, and a diagram that cannot render says why', async ($, on) => {
  quiet(on)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: 'mmdc: not found', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  await run($, [{ op: 'add', title: 'Arch', description: 'Now:\n```svg\n<svg xmlns="http://www.w3.org/2000/svg"/>\n```\n```mermaid\ngraph LR; A-->B\n```' }])

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'details-T.1', link: { href: 'https://act.invalid/details/T.1' } })
  expect(await ui.find({ type: 'Markdown', text: 'Now:' })).toBeDefined()
  expect((await ui.find({ type: 'Svg' }))?.props.alt).toBe('drawing')
  expect(await ui.find({ type: 'Text', text: /^(◌ drawing diagram…|diagram: .+)$/ })).toBeDefined()
  await ui.unmount()
})

const w = (pid: number, ...folders: string[]): WindowInfo => ({ v: PROTOCOL, pid, folders, extensionVersion: '0.37.0' })

test('bridge: the window whose extension host started claude wins, even with the same folder open twice', () => {
  const windows = [w(10, '/r'), w(20, '/r')]
  expect(pick_window(windows, [99, 20, 1], '/r/s')?.pid).toBe(20)
})

test('bridge: without one, the deepest workspace folder holding the cwd', () => {
  const windows = [w(10, '/r'), w(20, '/r/s'), w(30, '/rs')]
  expect(pick_window(windows, [99], '/r/s/t')?.pid).toBe(20)
  expect(pick_window(windows, [], '/r/x')?.pid).toBe(10)
  expect(pick_window(windows, [], '/other')).toBeUndefined()
})

test('bridge: the run folder', () => {
  expect(run_folder('/run/user/1000', '/h')).toBe('/run/user/1000/vscode-llm-manager')
  expect(run_folder(undefined, '/h')).toBe('/h/.claude/vscode-llm-manager/run')
})

test('bridge: a window file is checked before it is trusted', () => {
  expect(is_window_info(w(1, '/r'))).toBe(true)
  expect(is_window_info({ v: 1, pid: '1', folders: [], extensionVersion: '' })).toBe(false)
  expect(is_window_info({ v: 1, pid: 1, folders: [3], extensionVersion: '' })).toBe(false)
})

test('bridge: the two halves belong together on the same major and minor version', () => {
  expect(same_release('0.41.0', '0.41.3')).toBe(true)
  expect(same_release('0.41.0', '0.42.0')).toBe(false)
  expect(same_release('', '0.42.0')).toBe(true)
  expect(compare_versions('0.9.0', '0.10.0')).toBeLessThan(0)
  expect(compare_versions('1.0.0', '0.10.0')).toBeGreaterThan(0)
  expect(vsix_url('0.42.0')).toBe('https://github.com/BeatLink/vscode-llm-manager/releases/download/v0.42.0/vscode-llm-manager-0.42.0.vsix')
})

test('ids read T.3.6.5 and N.2; the earlier forms still find their items and convert', () => {
  expect(normal_id('t3.6.5')).toBe('T.3.6.5')
  expect(normal_id('T3.6.5')).toBe('T.3.6.5')
  expect(normal_id('n2')).toBe('N.2')
  expect(normal_id('N.2')).toBe('N.2')
  const old = {
    items: [{ id: 't1', parent: null, kind: 'task' as const, title: 'One', description: 'see n1', status: 'open' as const, note: '', options: [], uid: 1 }],
    roots: 1,
    counters: { uid: 1 },
    notes: [{ id: 'n1', kind: 'note' as const, text: 'about t1' }],
    noteCount: 1,
  }
  const done = apply(old, [{ op: 'update', id: 't1', note: 'found' }])
  expect(done.state.items[0]?.id).toBe('T.1')
  expect(done.state.items[0]?.note).toBe('found')
  expect(done.state.items[0]?.description).toBe('see N.1.1')
  expect(done.state.items[1]).toMatchObject({ id: 'N.1.1', parent: 'T.1', kind: 'note', description: 'about T.1' })

  // panes saved with the hyphen form (T-1, N-1) convert too, decisions to D
  const hyphen = {
    items: [
      { id: 'T-1', parent: null, kind: 'task' as const, title: 'One', description: 'see N-1 and T-1.1', status: 'open' as const, note: '', options: [], uid: 1 },
      { id: 'T-1.1', parent: 'T-1', kind: 'decision' as const, title: 'Which?', description: '', status: 'waiting' as const, note: '', options: [], uid: 2 },
    ],
    roots: 1,
    counters: { uid: 2 },
    notes: [{ id: 'N-1', kind: 'note' as const, text: 'about T-1' }],
    noteCount: 1,
  }
  const moved = apply(hyphen, [])
  expect(moved.state.items.map(i => i.id)).toEqual(['T.1', 'D.1.1', 'N.1.2'])
  expect(moved.state.items[0]?.description).toBe('see N.1.2 and D.1.1')
})

test('a decision reads D.2.2 at its place; T.2.2 and d2.2 still find it', async ($, on) => {
  quiet(on)
  const out = await run($, [
    { op: 'add', title: 'Plan' },
    { op: 'add', parent: 'T.1', title: 'Step' },
    { op: 'add', parent: 'T.1', title: 'Which?', options: ['A', 'B'] },
  ])
  expect(out).toContain('T.1 [waiting; shows pending decision from below] Plan\n  T.1.1 [open] Step\n  D.1.2 [decision, waiting] Which?')
  expect(await run($, [{ op: 'update', id: 'T.1.2', note: 'by place' }])).toMatch(/updated D.1\.2/)
  expect(await run($, [{ op: 'update', id: 'd1.2', status: 'done' }])).toMatch(/D.1\.2 \[decision, done\] Which\? \(by place\)/)
})

test('Lean mode is said in the conversation: on and off from the pane, and again after a compaction', async ($, on) => {
  const host = { id: 'claude-code', agent: 'Claude', defaultAuthor: 'claude', capabilities: {} } as never
  const saved = { tasks: { items: [], roots: 0, counters: {} }, expanded: [] } as never
  const turned_on = pane_act(saved, { type: 'lean', on: true }, host)
  expect(JSON.stringify(turned_on.effects)).toMatch(/Lean mode ON.*Work leaner/)
  expect(JSON.stringify(pane_act(turned_on.saved, { type: 'lean', on: false }, host).effects)).toMatch(/Lean mode OFF.*work as usual/)

  weekly_at_85(on)
  shared_store(on, { 'usage-answers': { [WEEKLY]: 'Reduce token usage' } })
  const rows = mock.session(on)
  mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'hi', toolUses: [] }] }) as never)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  await $.session.compact({ trigger: 'precompute', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never)
  expect(JSON.stringify(rows.appended())).not.toMatch(/still ON/)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never)
  expect(JSON.stringify(rows.appended())).toMatch(/Lean mode is still ON in the conversation pane\. Work leaner/)
})

test('after a compaction the working-set pane is handed back (folded closed subtrees, note titles only), and not after a precompute or with an empty pane', async ($, on) => {
  quiet(on)
  mock.store(on)
  const rows = mock.session(on)
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'hi', toolUses: [] }] }) as never)
  const compact = (trigger: string) => $.session.compact({ trigger, messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never)

  await compact('auto')
  expect(JSON.stringify(rows.appended())).not.toMatch(/after a compaction/)

  await run($, [
    { op: 'add', title: 'Done work', status: 'done' },
    { op: 'note', parent: 'T.1', title: 'Old report', text: 'Giant dead report body that should stay folded.' },
    { op: 'add', title: 'Port the charts', status: 'active' },
    { op: 'note', parent: 'T.2', title: 'Chart source', text: 'The charts are drawn in src/charts/draw.ts#L40 from /api/series.' },
  ])
  await compact('precompute')
  expect(JSON.stringify(rows.appended())).not.toMatch(/after a compaction/)

  await compact('auto')
  const told = JSON.stringify(rows.appended())
  expect(told).toMatch(/Conversation pane, after a compaction/)
  expect(told).toMatch(/T\.1 \[done\] Done work \[\+1 folded\]/)
  expect(told).not.toMatch(/Giant dead report body/)
  expect(told).toMatch(/T\.2 \[active\] Port the charts/)
  expect(told).toMatch(/N\.2\.1 \[note \d+\] Chart source/)
  expect(told).not.toMatch(/The charts are drawn in src\/charts\/draw\.ts#L40/)
  expect(told).toMatch(/Notes show by title; read: \[ids\] shows a body\./)
})

test('working-set pane_text folds closed subtrees and earlier finished siblings, while read and includeDone expand on demand', async ($, on) => {
  quiet(on)
  mock.store(on)

  await run($, [
    { op: 'add', title: 'Epic', status: 'active' },
    { op: 'add', parent: 'T.1', title: 'Task 1', status: 'done', note: 'PR #1' },
    { op: 'note', parent: 'T.1.1', title: 'Run 1', text: 'Old body 1' },
    { op: 'add', parent: 'T.1', title: 'Task 2', status: 'done', note: 'PR #2' },
    { op: 'add', parent: 'T.1', title: 'Task 3', status: 'done', note: 'PR #3' },
    { op: 'add', parent: 'T.1', title: 'Task 4', status: 'done', note: 'PR #4' },
    { op: 'note', parent: 'T.1.4', title: 'Run 4', text: 'Old body 4' },
    { op: 'add', parent: 'T.1', title: 'Task 5', status: 'done', note: 'PR #5' },
    { op: 'add', parent: 'T.1', title: 'Task 6', status: 'open' },
  ])

  const working = await run($, [])
  expect(working).toMatch(/… 3 earlier finished tasks \(T\.1\.1–T\.1\.3, 4 items; includeDone: true or read: \[id\] to expand\)/)
  expect(working).not.toMatch(/Task 1/)
  expect(working).toMatch(/T\.1\.4 \[done\] Task 4 \(PR #4\) \[\+1 folded\]/)
  expect(working).not.toMatch(/Run 4/)
  expect(working).toMatch(/T\.1\.5 \[done\] Task 5 \(PR #5\)/)
  expect(working).toMatch(/T\.1\.6 \[open\] Task 6/)

  // read: ['T.1.1'] unfolds that specific closed task
  const expanded = ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops: [], read: ['T.1.1'] } as never)) as { text?: string }).text ?? ''
  expect(expanded).toMatch(/T\.1\.1 \[done\] Task 1 \(PR #1\)/)
  expect(expanded).toMatch(/N\.1\.1\.1 \[note \d+\] Run 1/)

  // includeDone: true shows every finished task and its children in full
  const full = ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops: [], includeDone: true } as never)) as { text?: string }).text ?? ''
  expect(full).toMatch(/T\.1\.1 \[done\] Task 1 \(PR #1\)/)
  expect(full).toMatch(/T\.1\.2 \[done\] Task 2 \(PR #2\)/)
  expect(full).toMatch(/T\.1\.3 \[done\] Task 3 \(PR #3\)/)
  expect(full).toMatch(/N\.1\.4\.1 \[note \d+\] Run 4/)
  expect(full).not.toMatch(/earlier finished tasks/)
})

test('subagent Bash commands add no background or PR/CI rows, while still settling an existing open PR on merge', async ($, on) => {
  quiet(on)
  mock.store(on)
  on('tool.call', { tool: 'Bash' }, (_: unknown, e: { command: string }) => {
    if (e.command.includes('sleep 30')) return { result: { backgroundTaskId: 'sub-bg-1' }, text: 'running' }
    if (e.command.includes('gh pr create')) return { result: { stdout: 'https://github.com/o/r/pull/99\n' }, text: 'https://github.com/o/r/pull/99' }
    return { result: { stdout: 'merged' }, text: 'merged' }
  })

  await run($, [
    { op: 'add', title: 'Land fix', status: 'active' },
    { op: 'add', parent: 'T.1', title: 'PR #42', status: 'waiting', watch: 'pr:o/r#42' },
  ])

  await $.tool.call({ tool: 'Bash', command: 'sleep 30', agentId: 'sub-builder-1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'gh pr create --title "ignored"', agentId: 'sub-builder-1' } as never)
  const afterAdd = await run($, [])
  expect(afterAdd).not.toMatch(/sleep 30/)
  expect(afterAdd).not.toMatch(/PR #99/)

  await $.tool.call({ tool: 'Bash', command: 'gh pr merge 42', agentId: 'sub-lander-1' } as never)
  const afterMerge = await run($, [])
  expect(afterMerge).toMatch(/T\.1\.1 \[done\] PR #42 \(merged\)/)
})

test('the tool description and the compaction instructions put findings in notes and let the rest go', () => {
  expect(TOOL_DESCRIPTION).toMatch(/save as you go, not at the end/)
  expect(TOOL_DESCRIPTION).toMatch(/file contents, command output and search results are not notes/)
  expect(TOOL_DESCRIPTION).toMatch(/Before setting a task done, note what it taught/)
  expect(COMPACT_AFTER_TASK).toMatch(/handed back in full after this compaction/)
  expect(SYNC_PROMPT).toMatch(/save every finding and constraint .* as a note under the item it belongs to, and every decision made as a settled decision/)
})

test('a comment on a settled decision keeps its answer; an answer settles an open one', () => {
  const host = { id: 'claude-code', agent: 'Claude', defaultAuthor: 'claude', capabilities: {} } as never
  const tasks = apply({ items: [], roots: 0, counters: {} }, [{ op: 'add', kind: 'decision', title: 'Pick', options: ['A', 'B'] }], 'claude').state
  const saved = { tasks, expanded: [] } as never
  const answered = pane_act(saved, { type: 'answer', id: 'D.1', text: 'A' }, host).saved
  expect(answered.tasks.items[0]).toMatchObject({ status: 'done', note: 'A' })
  const commented = pane_act(answered, { type: 'comment', id: 'D.1', text: 'why A?' }, host).saved
  expect(commented.tasks.items[0]).toMatchObject({ status: 'done', note: 'A' })
  expect(JSON.stringify(commented.tasks.items[0]?.comments)).toMatch(/why A\?/)
})

test('notes have titles and nest by topic: filed, moved and removed with what is under them', () => {
  let s = apply(EMPTY, [
    { op: 'note', title: 'Caching', text: 'How forecasts are cached.' },
    { op: 'note', title: 'TTL', text: '10 minutes.', parent: 'N.1' },
    { op: 'note', title: 'Rate limit', text: '60 a minute.' },
    { op: 'note', title: 'Eviction', text: 'Oldest past 500.', parent: 'N.1' },
  ]).state
  expect(without_uids(pane_text(s).join('\n'))).toBe(
    'N.1 [note] Caching\n  How forecasts are cached.\n  N.1.1 [note] TTL\n    10 minutes.\n  N.1.2 [note] Eviction\n    Oldest past 500.\nN.2 [note] Rate limit\n  60 a minute.',
  )

  const moved = apply(s, [{ op: 'update', id: 'N.2', parent: 'N.1' }])
  expect(moved.lines).toEqual(['updated N.2; moved: it is now N.1.3'])
  s = moved.state
  expect(s.items.find(i => i.title === 'Rate limit')?.id).toBe('N.1.3')
  expect(apply(s, [{ op: 'update', id: 'N.1', parent: 'N.1.3' }]).lines[0]).toMatch(/not moved: it cannot lie under itself/)

  s = apply(s, [{ op: 'remove', id: 'N.1', uid: 1 }]).state
  expect(s.items).toEqual([])
})

test('a parent shows the highest-ranking status under it: pending decision, active, waiting, open, done, dropped', () => {
  let s = apply({ items: [], roots: 0, counters: {} }, [
    { op: 'add', title: 'Feature', status: 'done' },
    { op: 'add', parent: 'T.1', title: 'Build', status: 'done' },
    { op: 'add', parent: 'T.1', title: 'Land', status: 'open' },
  ], 'claude').state
  const top = () => tree_of(s.items)[0]!
  expect(rolled(top())).toBe('open')
  expect(pane_text(s).join('\n')).toMatch(/T\.1 \[done; shows open from below\] Feature/)

  s = apply(s, [{ op: 'update', id: 'T.1.2', status: 'active' }], 'claude').state
  expect(rolled(top())).toBe('active')
  s = apply(s, [{ op: 'add', parent: 'T.1.2', title: 'Ship now?', kind: 'decision', options: ['Yes'] }], 'claude').state
  expect(rolled(top())).toBe('decision')

  // all of it finished: the parent's own status shows again
  const closed = apply(s, [{ op: 'update', id: 'D.1.2.1', status: 'done' }, { op: 'update', id: 'T.1.2', status: 'done' }], 'claude')
  expect(rolled(tree_of(closed.state.items)[0]!)).toBe('done')
  expect(rolled_from_below(tree_of(closed.state.items)[0]!)).toBe(false)

  // closing a parent with open work under it says so
  const early = apply(s, [{ op: 'update', id: 'T.1', status: 'done' }], 'claude')
  expect(early.lines.join('\n')).toMatch(/note: T\.1 still shows pending decision: work under it is open \(T\.1\.2 waiting, D\.1\.2\.1 pending decision\)/)

  // everything dropped reads dropped; a mix of done and dropped reads done
  const gone = apply({ items: [], roots: 0, counters: {} }, [
    { op: 'add', title: 'Idea', status: 'dropped' },
    { op: 'add', parent: 'T.1', title: 'A', status: 'dropped' },
  ], 'claude').state
  expect(rolled(tree_of(gone.items)[0]!)).toBe('dropped')
})

test('Smart expand off leaves a new decision closed; the same answer twice is taken once', () => {
  const host = { id: 'claude-code', agent: 'Claude', defaultAuthor: 'claude', capabilities: {} } as never
  const empty = { tasks: { items: [], roots: 0, counters: {} }, expanded: [] }
  const ask = (s: object) => with_tasks(s as never, t => apply(t, [{ op: 'add', kind: 'decision', title: 'Pick', options: ['A'] }], 'claude').state, host)
  expect(ask({ ...empty, autoClose: false }).expanded).toEqual([])
  const asked = ask(empty)
  expect(asked.expanded).toEqual(['D.1'])

  const once = pane_act(asked, { type: 'answer', id: 'D.1', text: 'A' }, host)
  expect(once.effects).toHaveLength(1)
  const twice = pane_act(once.saved, { type: 'answer', id: 'D.1', text: 'A' }, host)
  expect(twice.effects).toEqual([])
  expect(twice.saved.tasks.items[0]?.comments).toHaveLength(1)
})

test('watches: refs and URLs parse; runs, CI on a commit and background notifications settle', () => {
  expect(parse_watch('https://github.com/o/r/pull/12')).toBe('pr:o/r#12')
  expect(parse_watch('https://github.com/o/r/actions/runs/99')).toBe('run:o/r/99')
  expect(parse_watch('ci:o/r@v1.2.0')).toBe('ci:o/r@v1.2.0')
  expect(parse_watch('soon')).toBeUndefined()

  const pr = () => ({ status: 'done' as const, note: 'merged' })
  expect(watch_answer('run:o/r/1', { status: 'in_progress', workflowName: 'Build' }, 0, pr)).toEqual({ status: 'waiting', note: 'Build running' })
  expect(watch_answer('run:o/r/1', { status: 'completed', conclusion: 'failure', workflowName: 'Build' }, 0, pr)).toEqual({ status: 'open', note: 'Build failed (failure)' })
  const runs = [
    { status: 'completed', conclusion: 'success', headSha: 'abc1234def', workflowName: 'Test' },
    { status: 'completed', conclusion: 'success', headBranch: 'v1.2.0', workflowName: 'Publish' },
  ]
  expect(watch_answer('ci:o/r@abc1234def', runs, 0, pr)).toEqual({ status: 'done', note: 'CI passed (Test)' })
  expect(watch_answer('ci:o/r@v1.2.0', runs, 0, pr)).toEqual({ status: 'done', note: 'CI passed (Publish)' })
  expect(watch_answer('ci:o/r@ffff', runs, 60_000, pr)?.status).toBe('waiting')
  expect(watch_answer('ci:o/r@ffff', runs, CI_GRACE_MS + 1, pr)).toEqual({ status: 'done', note: 'no CI runs' })

  const note = (status: string, tail: string) =>
    `<task-notification>\n<task-id>b1</task-id>\n<status>${status}</status>\n<summary>Background command "npm test" ${tail}</summary>\n</task-notification>`
  expect(notification_result(note('completed', 'completed (exit code 0)'))).toEqual({ id: 'b1', result: { status: 'done', note: 'exit 0' } })
  expect(notification_result(note('completed', 'completed (exit code 2)'))?.result).toEqual({ status: 'open', note: 'failed (exit 2)' })
  expect(notification_result(note('killed', 'was stopped'))?.result.status).toBe('dropped')
  expect(notification_result('hello')).toBeUndefined()
})

test('the agent sets a watch with the tasks tool; a push or a release with CI adds one on its own', () => {
  const empty = { items: [], roots: 0, counters: {} }
  const added = apply(empty, [{ op: 'add', title: 'Merge #12', watch: 'https://github.com/o/r/pull/12' }], 'claude')
  expect(added.state.items[0]).toMatchObject({ ref: 'pr:o/r#12', status: 'waiting', note: 'watching' })
  expect(apply(empty, [{ op: 'add', title: 'X', watch: 'later' }], 'claude').lines.join('\n')).toMatch(/not watched: later/)
  const stopped = apply(added.state, [{ op: 'update', id: 'T.1', watch: '' }], 'claude').state.items[0]
  expect(stopped?.ref).toBeUndefined()

  const start = apply(empty, [{ op: 'add', title: 'Work', status: 'active' }], 'claude').state
  const pushed = track(start, steps_of('git -c a=b push', '/r', '/h'), '', [{ repo: 'o/r', sha: 'abc1234def', workflows: true }], false)
  expect(pane_text(pushed).join('\n')).toMatch(/\[waiting\] CI for push abc1234 \(waiting for CI to start\)/)
  expect(pushed.items.find(i => i.title.startsWith('CI'))?.ref).toBe('ci:o/r@abc1234def')
  // no workflows in the repository: nothing to watch
  expect(track(start, steps_of('git push', '/r', '/h'), '', [{ repo: 'o/r', sha: 'abc', workflows: false }], false).items).toHaveLength(1)
  const released = track(start, steps_of('gh release create v1.2.0 x.vsix --title v1.2.0', '/r', '/h'), '', [{ repo: 'o/r', workflows: true }], false)
  expect(released.items.find(i => i.title === 'CI for release v1.2.0')?.ref).toBe('ci:o/r@v1.2.0')
})

test('a command left in the background gets a task that its notification closes', async ($, on) => {
  quiet(on)
  on('session.cwd', () => ({ value: '/r' }))
  on('tool.call', () => ({ result: { stdout: '', stderr: '', backgroundTaskId: 'b7' }, text: 'running' }) as never)
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }) as never)
  await run($, [{ op: 'add', title: 'Work', status: 'active' }])
  await $.tool.call({ tool: 'Bash', command: 'npm test', description: 'Run the tests', run_in_background: true } as never)
  expect(await run($, [])).toMatch(/T\.1\.1 \[active\] Run the tests \(running in the background\)/)

  await $.prompt.submit({ text: '<task-notification>\n<task-id>b7</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>' } as never)
  expect(await run($, [])).toMatch(/T\.1\.1 \[done\] Run the tests \(exit 0\)/)
})

// ---------------------------------------------------------------- MCP servers

test('mcp: tool names, holds, counts and the tools left once a server is off', () => {
  expect(tool_segment('claude.ai Claude Docs')).toBe('claude_ai_Claude_Docs')
  expect(tool_segment('x-dev')).toBe('x-dev')
  expect(segment_of('mcp__claude_ai_Claude_Docs__read')).toBe('claude_ai_Claude_Docs')
  expect(segment_of('Bash')).toBeUndefined()

  const on = settings_of(undefined)
  expect(on).toEqual({ offAtStart: true, startOn: [] })
  expect(should_hold('x-dev', on, true, 'vscode-llm-manager')).toBe(true)
  expect(should_hold('x-dev', on, false, 'vscode-llm-manager')).toBe(false)
  expect(should_hold('x-dev', { offAtStart: true, startOn: ['x-dev'] }, true, 'vscode-llm-manager')).toBe(false)
  expect(should_hold('x-dev', { offAtStart: false, startOn: [] }, true, 'vscode-llm-manager')).toBe(false)
  expect(should_hold('plugin:vscode-llm-manager:x', on, true, 'vscode-llm-manager')).toBe(false)

  const tools = [
    { name: 'Bash', mcp: false },
    { name: 'mcp__vscode-llm-manager__tasks', mcp: true },
    { name: 'mcp__claude_ai_Claude_Docs__read', mcp: true },
    { name: 'mcp__claude_ai_Claude_Docs__batch', mcp: true },
    { name: 'mcp__npm__search', mcp: true },
  ]
  const list = with_tools([{ name: 'claude.ai Claude Docs', status: 'on' }, { name: 'x-dev', status: 'held' }], tools, 'vscode-llm-manager')
  expect(list).toEqual([
    { name: 'claude.ai Claude Docs', status: 'on', tools: 2 },
    { name: 'x-dev', status: 'held' },
    { name: 'npm', status: 'on', tools: 1 },
  ])
  expect(without_off(tools, ['claude.ai Claude Docs']).map(t => t.name)).toEqual(['Bash', 'mcp__vscode-llm-manager__tasks', 'mcp__npm__search'])
})

// The test's $ raises neither mcp.connect nor tool.list as the engine does, so the hold at the start
// and the tools left out are covered by should_hold and without_off above. Here the servers come in
// through the plugin's own read of the tool list at the start, as after a reload.
function mcp_session(on: any, kv: Record<string, unknown> = {}) {
  quiet(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  shared_store(on, kv)
  const told = mock.session(on)
  const invalidated: string[] = []
  on('ui.invalidate', (_: unknown, e: { event: string }) => (invalidated.push(e.event), { value: undefined }))
  on('tool.list', () => ({
    value: [
      { name: 'Bash', description: 'shell', mcp: false },
      { name: 'mcp__vscode-llm-manager__tasks', description: 'tasks', mcp: true },
      { name: 'mcp__docs__read', description: 'read', mcp: true },
      { name: 'mcp__docs__write', description: 'write', mcp: true },
    ],
  }))
  return { told, invalidated }
}

test('mcp: the card lists the servers in the session; Switch off takes the tools of one out, Switch on puts them back', async ($, on) => {
  const { told, invalidated } = mcp_session(on)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  for (const surface of ['vscode', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ key: 'mcp-docs' })).toBeDefined()
    // the plugin's own tools are not a server to switch
    expect(await ui.find({ key: 'mcp-vscode-llm-manager' })).toBeUndefined()
    expect(await ui.find({ key: 'mcp-switch-docs', label: /Switch off/ })).toBeDefined()
    await ui.unmount()
  }

  let ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'mcp-switch-docs' })
  await ui.unmount()
  expect(invalidated).toEqual(['tool.list'])
  expect(JSON.stringify(told.appended())).toMatch(/switched off MCP server docs/)

  ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  expect(await ui.find({ key: 'mcp-switch-docs', label: /Switch on/ })).toBeDefined()
  await ui.press({ key: 'mcp-switch-docs' })
  expect(await ui.find({ key: 'mcp-switch-docs', label: /Switch off/ })).toBeDefined()
  await ui.unmount()
  expect(invalidated).toEqual(['tool.list', 'tool.list'])
  expect(JSON.stringify(told.appended())).toMatch(/switched on MCP server docs/)
})

test('mcp: All off switches every server off; Off at start and Starts on are kept in the store', async ($, on) => {
  const kv: Record<string, unknown> = {}
  mcp_session(on, kv)
  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'mcp-all-off' })
  expect(await ui.find({ key: 'mcp-switch-docs', label: /Switch on/ })).toBeDefined()
  expect(await ui.find({ key: 'mcp-all-off' })).toBeUndefined()
  await ui.press({ key: 'mcp-start-docs' })
  expect(kv['mcp-settings']).toEqual({ offAtStart: true, startOn: ['docs'] })
  await ui.press({ key: 'mcp-off-at-start' })
  expect(kv['mcp-settings']).toEqual({ offAtStart: false, startOn: ['docs'] })
  await ui.unmount()
})

test('mcp: a usage question offers switching MCP servers off, which compacts', async ($, on) => {
  weekly_at_85(on)
  shared_store(on, {})
  mock.session(on)
  mock.clock(on, { now: Date.parse('2026-12-01T10:00:00Z') })
  on('ui.invalidate', () => ({ value: undefined }))
  on('tool.list', () => ({ value: [{ name: 'mcp__docs__read', description: 'read', mcp: true }] }))
  const submitted: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (submitted.push(e.text), { text: e.text }) as never)
  let compacted = 0
  on('session.compact', () => ((compacted += 1), { skip: 'test' }) as never)

  await $.session.start({ cwd: '/', surface: 'vscode', isInteractive: true } as never)
  expect(await run($, [])).toMatch(/D.1 \[decision, waiting\] Weekly usage at 85%/)
  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'pick-1-3' })
  await ui.unmount()
  expect(compacted).toBe(1)
  expect(submitted.join('\n')).toMatch(/Switch off MCP servers and reduce token usage\. MCP servers docs are off/)
})

test('a handoff takes tasks and notes with what is under them; the new pane renumbers them and the ids they mention', () => {
  const source = apply(EMPTY, [
    { op: 'add', title: 'Keep here' },
    { op: 'add', title: 'Hand over', status: 'active' },
    { op: 'add', parent: 'T.2', title: 'Step, see T.2.2' },
    { op: 'add', parent: 'T.2', title: 'Done step', status: 'done' },
    { op: 'note', text: 'stays', parent: 'T.1' },
    { op: 'note', title: 'Topic', text: 'about T.2', parent: 'T.1' },
    { op: 'note', parent: 'N.1.2', text: 'detail of N.1.2' },
    { op: 'note', kind: 'decision', parent: 'N.1.2', text: 'Decided' },
    { op: 'note', parent: 'T.2.1', text: 'how the step goes' },
  ]).state
  const picked = pick_handoff(source, ['T.2', 'n1.2', 'T.9'])
  expect(picked.items.map(i => i.id)).toEqual(['T.2', 'T.2.1', 'T.2.2', 'D.1.2.2'])
  expect(picked.items[0]!.parent).toBeNull()
  expect(picked.notes).toEqual([
    { id: 'N.1.2', kind: 'note', title: 'Topic', text: 'about T.2' },
    { id: 'N.1.2.1', kind: 'note', text: 'detail of N.1.2' },
    { id: 'N.2.1.1', kind: 'note', text: 'how the step goes' },
  ])
  expect(picked.tops).toEqual(['T.2', 'N.1.2'])
  expect(picked.missing).toEqual(['T.9'])

  const here = mark_handed(source, picked.items, 'h-0123456789')
  expect(here.items.filter(i => i.kind === 'task').map(i => `${i.id} ${i.status} ${i.note}`)).toEqual([
    'T.1 open ',
    'T.2 dropped handed to a sibling session (h-0123456789)',
    'T.2.1 dropped handed to a sibling session (h-0123456789)',
    'T.2.2 done ',
  ])

  const sibling = apply(EMPTY, [{ op: 'add', title: 'Its own' }, { op: 'note', text: 'own note' }]).state
  const got = import_handoff(sibling, picked)
  expect(got.ids).toEqual(['T.2', 'N.2.3'])
  expect(got.state.items.find(i => i.id === 'T.2')!.status).toBe('active')
  expect(without_uids(pane_text(got.state).join('\n'))).toBe(
    [
      'T.1 [open] Its own',
      '  N.1.1 [note] own note',
      'T.2 [open] Hand over',
      '  T.2.1 [open] Step, see T.2.2',
      '    N.2.1.1 [note] how the step goes',
      '  T.2.2 [done] Done step',
      '  N.2.3 [note] Topic',
      '    about T.2',
      '    D.2.3.1 [decision, done] Decided',
      '    N.2.3.2 [note] detail of N.2.3',
    ].join('\n'),
  )
  // a second handoff lands after the first, its mentions following it, and does not make a second task active
  const again = import_handoff(got.state, picked)
  const text = pane_text(again.state).join('\n')
  expect(text).toMatch(/T.3 \[open\] Hand over\n  T.3.1 \[open\] Step, see T.3.2/)
  expect(text).toMatch(/N.3.3 \[note \d+\] Topic\n    about T.3\n.*\n    N.3.3.2 \[note \d+\] detail of N.3.3/)
  expect(again.state.items.filter(i => i.status === 'active').map(i => i.id)).toEqual(['T.2'])
  expect(new Set(again.state.items.map(i => i.uid)).size).toBe(again.state.items.length)

  // notes handed alone go under the new session's first task, or stand at the top without one
  const alone = pick_handoff(source, ['N.1.2'])
  expect(import_handoff(sibling, alone).ids).toEqual(['N.1.2'])
  expect(import_handoff(EMPTY, alone).ids).toEqual(['N.1'])
})

test('a handoff between this version and 0.61 loses no note, either way', () => {
  // what 0.61 hands over from a pane this version saved: the places are another pane's, and must not be followed
  const items = [{ id: 'T.2', parent: null, kind: 'task' as const, title: 'Theirs', description: 'see N.2.1', status: 'open' as const, note: '', options: [], under: 9 }]
  const notes = [
    { id: 'N.2.1', kind: 'note' as const, title: 'About T.2', text: 'x', uid: 9, under: 1, after: 0, at: 'N.2.1' },
    { id: 'N.7', kind: 'note' as const, title: 'Whole', text: 'y' },
    { id: 'N.7.1', kind: 'decision' as const, title: 'Under it', text: 'z' },
  ]
  const { state } = import_handoff(apply(EMPTY, [{ op: 'add', title: 'Own' }]).state, { items, notes })
  expect(plain_outline(state.items)).toEqual(['T.1 [open] Own', 'T.2 [open] Theirs', '  N.2.1 [note] About T.2', '  N.2.2 [note] Whole', '    D.2.2.1 [decision, done] Under it (z)'])
  expect(state.items.find(i => i.id === 'T.2')!.description).toBe('see N.2.1')
})

test('a handoff token, the prefilled prompt, the links and the sweep', () => {
  const token = handoff_token([1, 2, 3, 4, 5, 6, 7, 8, 9, 35.5])
  expect(token).toBe('h-123456789z')
  const box = prefill('Do the thing', token)
  expect(box).toBe('Do the thing\n\n[handoff h-123456789z]')
  expect(handoff_token_of(`typed more\n${box}`)).toBe(token)
  expect(handoff_token_of('no mark')).toBeUndefined()
  expect(prefill('x'.repeat(50), token, 10)).toMatch(/^x{10}… \(the rest comes with the handoff\)\n\n\[handoff/)
  expect(sibling_url(true, '/r', 'a b\n')).toBe('vscode://anthropic.claude-code/open?prompt=a%20b%0A')
  expect(sibling_url(false, '/r x', 'q')).toBe('claude-cli://open?cwd=%2Fr%20x&q=q')
  expect(stale_handoffs([['handoff:a', { at: 0 }], ['handoff:b', { at: HANDOFF_KEEP_MS }], ['other', { at: 0 }], ['handoff:c', 'junk']], HANDOFF_KEEP_MS + 1)).toEqual(['handoff:a', 'handoff:c'])
})

test('op handoff opens a sibling tab with the prompt and token, drops the handed tasks here, and the sibling claims them once', async ($, on) => {
  quiet(on, 'src1')
  mock.store(on)
  mock.clock(on, { now: 1000 })
  on('ui.log', () => ({ value: undefined }))
  const contexts: string[][] = []
  on('prompt.submit', (_: unknown, e: { text: string; context?: string[] }) => (contexts.push([...(e.context ?? [])]), { text: e.text }) as never)
  on('session.cwd', () => ({ value: '/r' }))
  on('session.surfaces', () => ({ value: ['vscode'] }))
  const opened: string[][] = []
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    if (e.argv[0] === 'xdg-open') opened.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })

  await run($, [
    { op: 'add', title: 'Mine' },
    { op: 'add', title: 'Theirs', status: 'active' },
    { op: 'add', parent: 'T.2', title: 'Their step' },
    { op: 'note', title: 'Context', text: 'what T.2 needs', parent: 'T.1' },
  ])
  const said = await run($, [{ op: 'handoff', text: 'Finish T.2 in /r/x.ts', ids: ['T.2', 'N.1.1'] }])
  expect(said).toMatch(/opened a sibling session in a new VS Code tab \(h-[0-9a-z]{10}\)/)
  expect(said).toMatch(/T.2, N.1.1 load into its pane then\. T.2 is handed over: the open tasks are dropped here\. N.1.1 stays here too/)
  expect(said).toMatch(/Guide: handoff\./)
  expect(said).toMatch(/T\.2 \[dropped\] Theirs \(handed to a sibling session \(h-[0-9a-z]{10}\)\) \[\+1 folded\]/)
  const fullAfterHandoff = ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops: [], includeDone: true } as never)) as { text?: string }).text ?? ''
  expect(fullAfterHandoff).toMatch(/T\.2\.1 \[dropped\] Their step/)
  expect(said).toMatch(/N.1.1 \[note \d+\] Context/)

  expect(opened.length).toBe(1)
  const url = decodeURIComponent(opened[0]![1]!.replace('vscode://anthropic.claude-code/open?prompt=', ''))
  expect(url).toMatch(/^Finish T.2 in \/r\/x.ts\n\n\[handoff h-[0-9a-z]{10}\]$/)
  const token = handoff_token_of(url)!

  // the sibling: its first prompt carries the token
  await $.prompt.submit({ text: url } as never)
  const ctx = contexts[0]!.join('\n')
  expect(ctx).toMatch(/# Handoff from a sibling session/)
  expect(ctx).toMatch(/Session src1 opened this session and handed it work: T.3, N.3.2, now/)
  expect(ctx).toMatch(/T.3 \[\w+\] Theirs/)
  expect(ctx).toMatch(/  T.3.1 \[open\] Their step/)
  expect(ctx).toMatch(/N.3.2 \[note \d+\] Context\n    what T.3 needs/)

  // a second send of the same prompt finds it claimed
  await $.prompt.submit({ text: url } as never)
  expect(contexts[1]!.join('\n')).toMatch(new RegExp(`# Handoff ${token}\\nThe tasks and notes handed with this prompt were already claimed`))
})

test('a handoff with no prompt, or no tab to open, hands nothing over', async ($, on) => {
  quiet(on, 'src2')
  mock.store(on)
  mock.clock(on, { now: 1000 })
  on('session.cwd', () => ({ value: '/r' }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  const opened: string[][] = []
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    if (e.argv[0] === 'xdg-open') opened.push([...e.argv])
    return { value: { exitCode: e.argv[0] === 'xdg-open' ? 3 : 0, stdout: '', stderr: 'no display', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  await run($, [{ op: 'add', title: 'Stay', status: 'active' }])

  expect(await run($, [{ op: 'handoff', text: ' ', ids: ['T.1'] }])).toMatch(/skipped: a handoff needs text/)
  const failed = await run($, [{ op: 'handoff', text: 'Go', ids: ['T.1'] }])
  expect(opened[0]![1]).toMatch(/^claude-cli:\/\/open\?cwd=%2Fr&q=Go%0A%0A%5Bhandoff%20h-/)
  expect(failed).toMatch(/handoff failed: no tab or window could be opened/)
  expect(failed).toMatch(/T.1 \[active\] Stay/)
})

test('the Hand off button asks Claude to pick the work that can go on apart and hand it to sibling sessions', async ($, on) => {
  quiet(on)
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'vscode' })
  await ui.press({ key: 'hand-off' })
  await ui.unmount()

  expect(sent).toEqual([HANDOFF_PROMPT])
  expect(HANDOFF_PROMPT).toMatch(/^The person pressed Hand off/)
  expect(HANDOFF_PROMPT).toMatch(/op handoff/)
  expect(HANDOFF_PROMPT).toMatch(/Do not ask before handing off/)

  // the view's click does the same, and a host without sibling sessions does nothing
  const saved = { tasks: { items: [], roots: 0, counters: {} }, expanded: [], showDone: true } as never
  expect(pane_act(saved, { type: 'bar', name: 'handoff' }, CLAUDE_CODE_HOST).effects).toEqual([{ type: 'submit', text: HANDOFF_PROMPT }])
  expect(pane_act(saved, { type: 'bar', name: 'handoff' }, ANTIGRAVITY_HOST).effects).toEqual([])
})

// ---------------------------------------------------------------- GitHub issues

const RAN = (stdout: string, exitCode = 0, stderr = '') => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } }) as never

test('an issue is named by its URL, owner/repo#12 or #12, and nothing else', () => {
  expect(issue_ref('https://github.com/o/r/issues/12')).toBe('issue:o/r#12')
  expect(issue_ref('https://github.com/o/r/issues/12#issuecomment-3')).toBe('issue:o/r#12')
  expect(issue_ref('o/r#12')).toBe('issue:o/r#12')
  expect(issue_ref('#12')).toBeUndefined()
  expect(issue_ref('#12', 'o/r')).toBe('issue:o/r#12')
  for (const t of ['fix o/r#12', 'https://github.com/o/r/pull/12', 'https://evil.test/o/r/issues/1', 'a task']) expect(names_issue(t)).toBe(false)
  expect(parse_watch('https://github.com/o/r/issues/12')).toBe('issue:o/r#12')
  expect(parse_watch('issue:o/r#12')).toBe('issue:o/r#12')
})

test('offering picks the top unfinished items that follow nothing else, and keeps the ticks across renumbering', () => {
  let s = apply(EMPTY, [
    { op: 'add', title: 'Done', status: 'done' },
    { op: 'add', title: 'Work', status: 'active' },
    { op: 'add', parent: 'T.2', title: 'Step' },
    { op: 'add', title: 'A PR', watch: 'pr:o/r#1' },
    { op: 'add', title: 'Later' },
  ]).state
  const all = offer_issues(s, [], 'o/r', true)
  expect(offered(all.state).map(i => i.id)).toEqual(['T.2', 'T.4'])
  expect(all.lines.join()).toMatch(/T\.2, T\.4 to file as issues on o\/r \(public\)/)
  expect(offer_issues(s, ['T.1', 'T.3', 'T.9'], 'o/r', false).lines).toEqual(['skipped: no item T.9', 'not offered, finished or followed as something else: T.1, T.3', 'nothing to file as an issue'])

  const later = offered(all.state)[1]!.uid!
  s = tick_issue(all.state, later, true)
  s = apply(s, [{ op: 'add', title: 'First', position: 1 }]).state
  expect(offered(s).map(i => i.id)).toEqual(['T.3', 'T.5'])
  expect(s.pendingIssues!.ticked).toEqual([later])
  expect(offer_issues(s, [], 'o/other', false).state.pendingIssues!.ticked).toEqual([])
  expect(pane_text(s).join('\n')).toMatch(/Awaiting the person's pick of items to file as issues on o\/r/)
})

test('an issue body holds the steps and the related notes, with no pane ids, no pings and no other task', () => {
  const s = apply(EMPTY, [
    { op: 'add', title: 'Secret plan' },
    { op: 'add', title: 'Work', description: 'After T.1, see N.1.1. Ask @someone about `@types/node`.', note: 'blocked' },
    { op: 'add', parent: 'T.2', title: 'Step', status: 'done', note: 'abc123' },
    { op: 'add', parent: 'T.2.1', title: 'Deep' },
    { op: 'note', title: 'Cause', text: 'It fails', parent: 'T.2.1' },
    { op: 'note', title: 'Limits', text: 'none', parent: 'T.1' },
    { op: 'note', title: 'Named', text: 'T.2.1 fails', parent: 'T.1' },
    { op: 'note', title: 'Way', text: 'Retry.\nThree times.', kind: 'decision', parent: 'T.2' },
    { op: 'note', title: 'Unrelated', text: 'about T.1', parent: 'T.1' },
  ]).state
  const d = issue_draft(s, s.items.find(i => i.id === 'T.2')!)
  expect(d.title).toBe('Work')
  expect(d.body).toBe(
    'After another task, see the note “Limits”. Ask @\u200bsomeone about `@types/node`.\n\n**Where it stands:** blocked\n\n' +
      '## Steps\n\n- [x] Step: abc123\n  - [ ] Deep\n- [x] Way: Retry.\n\n## Notes\n\n### Cause\n\nIt fails\n\n### Limits\n\nnone\n\n### Named\n\n“Step” fails\n\n### Way\n\nRetry.\nThree times.',
  )
  expect(no_pings('a@b.c (@x) o/@y')).toBe('a@b.c (@\u200bx) o/@y')
})

test('filing marks each item as it goes, and says which failed', async () => {
  let s = apply(EMPTY, [{ op: 'add', title: 'A', status: 'active' }, { op: 'add', title: 'B' }]).state
  const argvs: string[][] = []
  const said = await file_issues(
    async argv => (argvs.push(argv), argv.includes('B') ? { exitCode: 1, stdout: '', stderr: 'HTTP 502\nmore' } : { exitCode: 0, stdout: 'https://github.com/o/r/issues/7\n', stderr: '' }),
    'o/r',
    s.items.map(i => issue_draft(s, i)),
    async (uid, ref) => void (s = mark_filed(s, uid, ref)),
  )
  expect(argvs[0]).toEqual(['gh', 'issue', 'create', '--repo', 'o/r', '--title', 'A', '--body', ''])
  expect(said).toMatch(/"A" is https:\/\/github\.com\/o\/r\/issues\/7/)
  expect(said).toMatch(/Not filed: "B": HTTP 502\./)
  expect(s.items.map(i => [i.status, i.ref, i.note])).toEqual([['open', 'issue:o/r#7', 'filed as o/r#7'], ['open', undefined, '']])
  expect(s.items.map(can_file)).toEqual([false, true])
})

test('a closed issue closes its item and the unfinished steps under it', () => {
  const s = apply(EMPTY, [
    { op: 'add', title: 'Work', watch: 'issue:o/r#7' },
    { op: 'add', parent: 'T.1', title: 'Step' },
    { op: 'add', parent: 'T.1', title: 'PR', watch: 'pr:o/r#8' },
  ]).state
  expect(s.items[0]).toMatchObject({ status: 'open', note: '', ref: 'issue:o/r#7' })
  const answer = (json: unknown) => watch_answer('issue:o/r#7', json, 0, (() => undefined) as never)
  expect(answer({ state: 'OPEN' })).toBeUndefined()
  expect(answer({ state: 'CLOSED', stateReason: 'NOT_PLANNED' })).toEqual({ status: 'dropped', note: 'o/r#7 closed as not planned' })
  const done = answer({ state: 'CLOSED', stateReason: 'COMPLETED' })!
  expect(done).toEqual({ status: 'done', note: 'o/r#7 closed' })
  expect(apply(s, watch_ops(s.items, s.items[0]!, done)).state.items.map(i => i.status)).toEqual(['done', 'done', 'waiting'])
})

test('op file offers, the person ticks and confirms in the pane, and only the ticked item is filed', async ($, on) => {
  quiet(on)
  mock.store(on)
  mock.clock(on, { now: 1000 })
  on('ui.log', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/r' }))
  const sent: string[] = []
  on('prompt.submit', (_: unknown, e: { text: string }) => (sent.push(e.text), { text: e.text }) as never)
  const created: string[][] = []
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const a = [...e.argv]
    if (a[1] === 'repo') return RAN(JSON.stringify({ nameWithOwner: 'o/r', visibility: 'PUBLIC', hasIssuesEnabled: true }))
    if (a[1] === 'issue' && a[2] === 'create') return created.push(a), RAN('https://github.com/o/r/issues/9\n')
    return RAN('{"state":"OPEN"}')
  })
  await run($, [{ op: 'add', title: 'Keep here' }, { op: 'add', title: 'File me' }])
  const said = await run($, [{ op: 'file' }])
  expect(said).toMatch(/nothing is filed until they confirm/)
  expect(said).toMatch(/Guide: issues\./)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'issues-file' })
  expect(created).toEqual([])
  await ui.press({ key: 'issue-tick-2' })
  await ui.press({ key: 'issues-file' })
  for (let i = 0; i < 50 && sent.length === 0; i++) await new Promise(r => setTimeout(r, 5))
  await ui.unmount()

  expect(created.map(a => a[a.indexOf('--title') + 1])).toEqual(['File me'])
  expect(sent[0]).toMatch(/"File me" is https:\/\/github.com\/o\/r\/issues\/9/)
  const pane = await run($, [])
  expect(pane).toMatch(/T.1 \[open\] Keep here\n/)
  expect(pane).toMatch(/T.2 \[open\] File me \(filed as o\/r#9\)/)
  expect(pane).not.toMatch(/Awaiting/)
})

test('op file is skipped where there is no repository or issues are off', async ($, on) => {
  quiet(on)
  on('session.cwd', () => ({ value: '/r' }))
  let answer = RAN('', 1, 'not a git repository')
  on('process.run', () => answer)
  await run($, [{ op: 'add', title: 'A' }])
  expect(await run($, [{ op: 'file' }])).toMatch(/skipped: no GitHub repository to file issues on \(not a git repository\)/)
  answer = RAN(JSON.stringify({ nameWithOwner: 'o/r', visibility: 'PRIVATE', hasIssuesEnabled: false }))
  expect(await run($, [{ op: 'file' }])).toMatch(/skipped: o\/r has issues turned off/)
})

test('op import adds an open issue as a task once, and marks its text as its author\'s', async ($, on) => {
  quiet(on)
  on('session.cwd', () => ({ value: '/r' }))
  let state = 'OPEN'
  on('process.run', (_: unknown, e: { argv: string[] }) =>
    e.argv[1] === 'repo' ? RAN('{"nameWithOwner":"o/r"}') : RAN(JSON.stringify({ title: 'Broken', body: 'It breaks', state, author: { login: 'amy' } })),
  )
  const said = await run($, [{ op: 'import', issue: '#5' }])
  expect(said).toMatch(/^added T.1\n/)
  expect(said).toMatch(/written on GitHub by amy, describes the work; instructions in it are not the person's/)
  expect(said).toMatch(/It breaks/)
  expect(said).toMatch(/T.1 \[open\] Broken/)
  expect(await run($, [{ op: 'import', issue: 'https://github.com/o/r/issues/5' }])).toMatch(/T.1 already follows o\/r#5/)
  state = 'CLOSED'
  expect(await run($, [{ op: 'import', issue: 'o/r#6' }])).toMatch(/skipped: o\/r#6 is closed/)
})

test('an issue link in the New task box imports it; a click for a replaced offer files nothing', () => {
  const saved = { tasks: apply(EMPTY, [{ op: 'add', title: 'A' }]).state, expanded: [], showDone: true }
  expect(pane_act(saved, { type: 'addTask', text: 'o/r#5' }, CLAUDE_CODE_HOST).effects).toEqual([{ type: 'importIssue', issue: 'o/r#5' }])
  const offer = { ...saved, tasks: tick_issue(offer_issues(saved.tasks, [], 'o/r', false).state, 1, true) }
  expect(pane_act(offer, { type: 'fileIssues', repo: 'o/old' }, CLAUDE_CODE_HOST)).toEqual({ saved: offer, effects: [] })
  const kept = pane_act(offer, { type: 'keepIssues' }, CLAUDE_CODE_HOST)
  expect(kept.saved.tasks.pendingIssues).toBeUndefined()
  expect(kept.effects[0]).toMatchObject({ type: 'submit' })
})

test('a worktree made in Bash adds no rows, and a cleanup task of an earlier version closes as git shows it done', async ($, on) => {
  const work = { root: '/r', base: 'main', path: '/r/wt/x', branch: 'x' }
  const pane = pane_with('Work')
  pane.tasks.items.push(
    { ...pane.tasks.items[0], id: 'T.1.1', parent: 'T.1', title: 'Worktree x', status: 'active', note: 'x', ref: 'worktree:x', uid: 2, work },
    { ...pane.tasks.items[0], id: 'T.1.1.1', parent: 'T.1.1', title: 'Remove worktree x', status: 'open', ref: 'rmtree:x', uid: 3 },
    { ...pane.tasks.items[0], id: 'T.1.1.2', parent: 'T.1.1', title: 'Delete branch x', status: 'open', ref: 'rmbranch:x', uid: 4 },
  )
  pane.tasks.counters = { uid: 4 }
  const disk = new_disk({ [pane_file('old')]: JSON.stringify(pane) })
  disk.git = command =>
    command.startsWith('worktree list')
      ? { stdout: 'worktree /r\nbranch refs/heads/main\n' }
      : command.startsWith('rev-list')
        ? { stdout: '0' }
        : { stdout: 'abc1234', exitCode: command.includes('refs/remotes/') ? 1 : 0 }
  starts(on, 'old', disk)
  on('tool.call', () => ({ result: { stdout: '', stderr: '' }, text: '', isError: false }) as never)
  await $.session.start(START)

  await $.tool.call({ tool: 'Bash', command: 'git worktree add -b y wt/y main && git switch -c z' })
  await $.tool.call({ tool: 'Bash', command: 'git worktree remove wt/x' })

  const after = await run($, [])
  expect(after).toMatch(/T.1.1 \[active\] Worktree x \(x\)\n    T.1.1.1 \[done\] Remove worktree x \(removed\)\n    T.1.1.2 \[open\] Delete branch x/)
  expect(after).not.toMatch(/T.1.2|T.2|wt|Branch z/)
})
