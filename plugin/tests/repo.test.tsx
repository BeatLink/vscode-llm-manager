import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { entries_of, marked_root, marked_scope, may_write, migrate, migrated_entry, parse_task, private_words, repo_lines, run_repo_op, scope_mark, scope_of, task_text } from '../core/repo.ts'
import type { RecordOp, RepoDone, RepoFiles } from '../core/repo.ts'
import type { Tasks } from '../core/types.ts'

const TODAY = '2030-01-02'
const field = { title: 'Synced text field', goal: 'One field that syncs.\nDone when two devices agree.', result: '' }
const files: RepoFiles = {
  'PROJECT.md': '# Example\n\nAn example project.\n',
  'sync/DELIVERABLE.md': '# Sync\n\nDevices agree.\n',
  'sync/text-field.md': task_text(field),
  'ui/DELIVERABLE.md': '# Interface\n',
  'decisions.md': '# Open decisions\n\n## Which store?\n\nA file or a database.\n',
  'ideas.md': '# Ideas\n\nKept by hand.\n\n## Dark mode\n',
  'changelog.md': '# Changelog\n\n## 2030-01-01 Older work\n',
}
const record = (op: Omit<RecordOp, 'op'>, own: string | undefined, words: string[] = []) => run_repo_op({ op: 'record', ...op }, files, own, words, TODAY)
const paths = (done: RepoDone) => done.writes.map(w => w.path)

// ---------------------------------------------------------------- scopes and files

test('a scope is read from what a person or a prompt says, and never leads out of project/', () => {
  expect(['project', 'sync', 'project/sync/DELIVERABLE.md', 'sync/text-field.md'].map(scope_of)).toEqual(['', 'sync', 'sync', 'sync/text-field'])
  expect(['../etc', 'a/b/c', 'notes/x', ''].map(scope_of)).toEqual([undefined, undefined, undefined, undefined])
  expect(['', 'sync/text-field'].map(s => marked_scope(`Go. ${scope_mark(s)}`))).toEqual(['', 'sync/text-field'])
  expect(marked_scope('no mark')).toBeUndefined()
  expect(marked_scope(`Work on "[scope other]". ${scope_mark('sync')}`)).toBe('sync')
  const there = `Go. ${scope_mark('sync', '/work/My app')}`
  expect([marked_scope(there), marked_root(there)]).toEqual(['sync', '/work/My app'])
  expect(marked_root(`Work on "${scope_mark('other', '/work/other')}". ${scope_mark('sync')}`)).toBeUndefined()
})

test('a session may write its own scope and what lies in it', () => {
  const targets = ['', 'sync', 'sync/text-field', 'sync/other', 'sync-two/x']
  expect(targets.map(t => may_write('', t))).toEqual([true, true, true, true, true])
  expect(targets.map(t => may_write('sync', t))).toEqual([false, true, true, true, false])
  expect(targets.map(t => may_write('sync/text-field', t))).toEqual([false, false, true, false, false])
})

test('a task file reads back as it was written, its own headings under its sections', () => {
  expect(parse_task(task_text({ ...field, result: 'Halfway.' }))).toEqual({ ...field, result: 'Halfway.' })
  expect(parse_task(task_text({ ...field, goal: '## Goal\n\nSync.' }))?.goal).toBe('### Goal\n\nSync.')
})

// ---------------------------------------------------------------- the ops

test('record makes deliverables and tasks in scope, and a task session makes neither', () => {
  expect(paths(record({ title: 'Offline use' }, ''))).toEqual(['offline-use/DELIVERABLE.md'])
  expect(paths(record({ title: 'Text field', group: 'sync' }, ''))).toEqual(['sync/text-field-2.md'])
  expect(paths(record({ title: 'Save on blur', description: 'The goal.' }, 'sync'))).toEqual(['sync/save-on-blur.md'])
  for (const refused of [record({ title: 'More' }, 'sync/text-field'), record({ task: 'sync', description: 'x' }, 'sync/text-field'), record({ task: 'ui', description: 'x' }, 'sync'), record({ task: 'gone/x', title: 'x' }, ''), record({ text: 'x' }, undefined)]) {
    expect(refused.lines[0]).toMatch(/^skipped/)
    expect(refused.writes).toEqual([])
  }
})

test('closing a task moves it to the top of the changelog and removes its file', () => {
  const done = record({ status: 'done', text: '## Landed\n\nAs abc1234.' }, 'sync/text-field')
  expect(done.removes).toEqual(['sync/text-field.md'])
  expect(paths(done)).toEqual(['changelog.md'])
  const entries = entries_of(done.writes[0]!.text)
  expect(entries.map(e => e.title)).toEqual(['2030-01-02 Synced text field', '2030-01-01 Older work'])
  expect(entries[0]!.body).toContain('One field that syncs.')
  expect(entries[0]!.body).toContain('As abc1234.')

  expect(record({ status: 'done' }, 'sync/text-field')).toMatchObject({ writes: [], removes: [] })
  expect(record({ status: 'done', text: 'All of it.' }, 'sync').lines[0]).toMatch(/still has open tasks/)
})

test('propose adds to the list of its kind and keeps what is there', () => {
  const propose = (kind?: string, group?: string) => run_repo_op({ op: 'propose', title: 'Found', text: 'Why.', kind, group }, { ...files, 'notes/design.md': 'Written by hand.\n' }, 'sync/text-field', [], TODAY)
  expect(propose().writes).toEqual([{ path: 'ideas.md', text: '# Ideas\n\nKept by hand.\n\n## Dark mode\n\n## Found\n\nWhy.\n' }])
  expect(paths(propose('decision'))).toEqual(['decisions.md'])
  expect(propose('note', 'design').writes).toEqual([{ path: 'notes/design.md', text: '# Notes: design\n\nWritten by hand.\n\n## Found\n\nWhy.\n' }])
  expect(propose('note', '../x').writes).toEqual([])
})

test('resolve moves a decision to the notes with its answer', () => {
  const done = run_repo_op({ op: 'resolve', title: 'Which store?', text: 'A file.' }, files, undefined, [], TODAY)
  expect(done.writes).toEqual([
    { path: 'decisions.md', text: '# Open decisions\n' },
    { path: 'notes/decisions.md', text: '# Decisions made\n\n## Which store?\n\nA file or a database.\n\nAnswer (2030-01-02): A file.\n' },
  ])
})

test('a private word keeps a file from being written', () => {
  const words = private_words('# my list\nSecretNet\n\nreal name\n')
  expect(words).toEqual(['SecretNet', 'real name'])
  const refused = record({ status: 'done', text: 'Deployed on secretnet.' }, 'sync/text-field', words)
  expect(refused).toMatchObject({ writes: [], removes: [] })
  expect(refused.lines[0]).toMatch(/private words \(SecretNet\)/)
})

test('each level is shown what it needs, and ideas only to the project', () => {
  const shown = (scope: string | undefined) => repo_lines(files, scope).join('\n')
  expect(shown('')).toContain('Dark mode')
  expect(shown('')).toContain('project/sync/text-field.md: Synced text field')
  expect(shown('sync')).toContain('project/sync/text-field.md: Synced text field')
  expect(shown('sync')).not.toContain('Dark mode')
  expect(shown('sync/text-field')).toContain('Done when two devices agree.')
  expect(shown('sync/text-field')).toContain('Devices agree.')
  expect(shown('sync/text-field')).not.toContain('Dark mode')
  expect(shown(undefined)).toContain('2 deliverables, 1 open tasks, 1 open decisions')
  expect(repo_lines({}, undefined)).toEqual([])
})

const old_pane: Tasks = {
  items: [
    { id: 'T.1', uid: 1, parent: null, kind: 'task', title: 'Build it', description: 'All of it.', status: 'active', note: '', options: [] },
    { id: 'T.1.1', uid: 2, parent: 'T.1', kind: 'task', title: 'First step', description: '', status: 'done', note: '', options: [] },
    { id: 'D.1.2', uid: 3, parent: 'T.1', kind: 'decision', title: 'Which way?', description: '', status: 'waiting', note: '', options: [] },
  ],
  roots: 1,
  counters: { uid: 3 },
}

test('an earlier session becomes one idea with its open items, once', () => {
  const entry = migrated_entry('12345678-aaaa', old_pane)!
  expect(entry).toEqual({ title: 'From session 12345678: Build it', body: '- Build it: All of it.\n  - Decision: Which way?' })
  const first = migrate(files, [entry], [])
  expect(entries_of(first.writes[0]!.text).map(e => e.title)).toEqual(['Dark mode', entry.title])
  expect(migrate({ ...files, 'ideas.md': first.writes[0]!.text }, [entry], []).writes).toEqual([])
  expect(migrate(files, [entry], ['build it']).writes).toEqual([])
})

// ---------------------------------------------------------------- through the tool

// A checkout at /repo with the files above, kept in memory
function repo_session(on: On): Record<string, string> {
  const disk: Record<string, string> = Object.fromEntries(Object.entries(files).map(([path, text]) => [`/repo/project/${path}`, text]))
  on('session.id', () => ({ value: 'repo-session' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.surfaces', () => ({ value: ['vscode'] }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const said = e.argv.join(' ')
    const stdout = said.includes('$HOME') ? '/home/u' : said.includes('rev-parse --show-toplevel') ? `${e.argv[2]}\n` : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: disk[e.path] !== undefined || Object.keys(disk).some(p => p.startsWith(`${e.path}/`)) }))
  on('fs.list', (_: unknown, e: { path: string }) => ({
    value: [...new Set(Object.keys(disk).filter(p => p.startsWith(`${e.path}/`)).map(p => p.slice(e.path.length + 1)))].map(rest => ({
      name: rest.split('/')[0]!,
      kind: rest.includes('/') ? 'dir' : 'file',
      mtimeMs: 1,
    })),
  }))
  on('fs.stat', (_: unknown, e: { path: string }) => ({ value: { kind: 'file', size: (disk[e.path] ?? '').length, mtimeMs: 1, isLink: false, version: 1 } }))
  on('fs.read', (_: unknown, e: { path: string }) => ({ value: disk[e.path] ?? '' }))
  on('fs.write', (_: unknown, e: { path: string; data?: string; content?: string; text?: string }) => {
    disk[e.path] = String(e.data ?? e.content ?? e.text ?? '')
    return { value: undefined }
  })
  on('fs.remove', (_: unknown, e: { path: string }) => {
    delete disk[e.path]
    return { value: undefined }
  })
  on('fs.rename', () => ({ value: undefined }))
  mock.store(on)
  on('prompt.submit', (_: unknown, e: { text: string; context?: string[] }) => ({ text: e.text, context: e.context ?? [] }) as never)
  return disk
}

test('the tool takes a task, closes it into the changelog and removes its file', async ($, on) => {
  const disk = repo_session(on)
  const run = async (ops: unknown[]): Promise<string> => ((await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops } as never)) as { text?: string }).text ?? ''

  expect(await run([])).toContain('This session was not started from it')
  const taken = await run([{ op: 'take', task: 'sync/text-field' }])
  expect(taken).toMatch(/T\.1 \[active\] Synced text field/)
  expect(taken).toContain("This session's scope: task sync/text-field")
  expect(await run([{ op: 'migrate' }])).toContain('skipped: migrate is for a project session')

  expect(await run([{ op: 'record', status: 'done', text: 'Landed as abc1234.' }])).toContain('closed project/sync/text-field.md [done]')
  expect(disk['/repo/project/sync/text-field.md']).toBeUndefined()
  expect(disk['/repo/project/changelog.md']).toContain('Result: Landed as abc1234.')
})

test('a project session brings in the panes of the earlier sessions of its folder', async ($, on) => {
  const disk = repo_session(on)
  const earlier = '12345678-1234-4234-8234-123456789abc'
  const pane = `/home/u/.local/share/vscode-llm-manager/panes/${earlier}.json`
  disk[`/home/u/.claude/projects/-work-my-app/${earlier}.jsonl`] = ''
  disk[pane] = JSON.stringify({ tasks: old_pane })
  const before = disk[pane]
  await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops: [{ op: 'take', task: 'project' }, { op: 'migrate', dir: '/work/my.app/' }] } as never)
  expect(disk['/repo/project/ideas.md']).toContain('## From session 12345678: Build it')
  expect(disk[pane]).toBe(before)
})

test('a first prompt with a scope mark binds the session, and a missing scope is said', async ($, on) => {
  repo_session(on)
  const submit = async (text: string) => ((await $.prompt.submit({ text } as never)) as unknown as { context?: string[] }).context?.join('\n') ?? ''
  const missing = await submit('Start. [scope sync/gone]')
  expect(missing).toContain('skipped: no sync/gone in project/')
  const started = await submit('Start. [scope sync/text-field]')
  expect(started).toContain("This session's scope: task sync/text-field")
  expect(started).toContain('Done when two devices agree.')
  expect(await submit('Again. [scope sync]')).toBe('')
})

test('a first prompt that names a repository binds the session to that one, and later ops write there', async ($, on) => {
  const disk = repo_session(on)
  disk['/work/My app/project/PROJECT.md'] = '# My app\n'
  const submit = async (text: string) => ((await $.prompt.submit({ text } as never)) as unknown as { context?: string[] }).context?.join('\n') ?? ''
  expect(await submit('Start. [scope project in My app]')).toContain('This session has no scope')
  const started = await submit('Start. [scope project in /work/My app]')
  expect(started).toContain('--- project/PROJECT.md\n# My app')
  expect(started).toContain("This session's repository is at /work/My app")
  await $.tool.run({ tool: 'mcp__vscode-llm-manager__tasks', ops: [{ op: 'propose', title: 'Found' }] } as never)
  expect(disk['/work/My app/project/ideas.md']).toContain('## Found')
  expect(disk['/repo/project/ideas.md']).not.toContain('## Found')
})
