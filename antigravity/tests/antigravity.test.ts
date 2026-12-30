import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

import { RESUME_PROMPT, SYNC_PROMPT, emptySaved, list_session_ids, load_session, save_session } from '../../plugin/core/index.ts'
import type { Saved } from '../../plugin/core/index.ts'
import { FileStore } from '../server/file-store.ts'
import { open_pane } from '../server/open-pane.ts'
import { PaneService } from '../server/pane.ts'
import type { PaneHost } from '../server/pane.ts'

const ROOT = resolve(import.meta.dirname, '..')
const dirs: string[] = []
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'llm-manager-agy-'))
  dirs.push(d)
  return d
}
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))

// a host that runs nothing and deletes nothing
function service_on(store: FileStore, host: Partial<PaneHost> = {}): PaneService {
  const nothing: PaneHost = { home: '', run: async () => ({ exitCode: 1, stdout: '', stderr: '' }), delete_conversation: async () => true, transcript_of: () => '' }
  return new PaneService(store, { ...nothing, ...host })
}

async function seeded(deleted: string[] = []) {
  const store = new FileStore(temp())
  const service = service_on(store, {
    delete_conversation: async id => {
      deleted.push(id)
      return true
    },
  })
  await service.tasks(
    [
      { op: 'add', title: 'Build the adapter', status: 'active' },
      { op: 'add', parent: 'T.1', kind: 'decision', title: 'Where does the store live?', options: ['Its own file', 'Shared'] },
      { op: 'add', parent: 'T.1', title: 'Write the tests' },
      { op: 'note', text: 'Uses MCP Apps', kind: 'note' },
    ],
    'c1',
  )
  return { store, service }
}

describe('PaneService', () => {
  it('keeps the tree with path ids and tells the page it is Antigravity', async () => {
    const store = new FileStore(temp())
    const service = service_on(store)
    const res = await service.tasks([{ op: 'add', title: 'One' }, { op: 'add', parent: 'T.1', kind: 'decision', title: 'Two?', options: ['a'] }, { op: 'note', text: 'n' }], 'c1')
    assert.match(res.text, /added T\.1\nadded D\.1\.1 under T\.1 \(One\)\nadded N\.1/)
    assert.equal(res.snapshot.sessionId, 'c1')
    assert.equal(res.snapshot.pane.host?.id, 'antigravity')
    assert.equal(res.snapshot.pane.host?.agent, 'Agent')
    assert.equal(res.snapshot.pane.host?.capabilities.usageBars, false)
    assert.equal(res.snapshot.pane.host?.capabilities.manualUsageControls, true)
    assert.deepEqual(res.snapshot.sessions.map(s => s.id), ['c1'])
  })

  it('answers a decision through core: settled, commented, and sent as a message', async () => {
    const { service } = await seeded()
    const out = await service.act({ type: 'answer', id: 'D.1.1', text: 'Its own file' }, 'c1')
    assert.deepEqual(out.effects, [{ type: 'submit', text: 'D.1.1 (Where does the store live?): Its own file' }])
    const d = out.snapshot.pane.tasks.items.find(i => i.id === 'D.1.1')
    assert.equal(d?.status, 'done')
    assert.equal(d?.note, 'Its own file')
    assert.deepEqual(d?.comments, [{ by: 'person', text: 'Its own file' }])
  })

  it('tells the agent what the person did, with its next tasks call', async () => {
    const { service } = await seeded()
    const out = await service.act({ type: 'done', id: 'T.1.2' }, 'c1')
    assert.deepEqual(out.effects, [])
    const read = await service.tasks([], 'c1')
    assert.match(read.text, /The person marked T\.1\.2 \(Write the tests\) done in the conversation pane\./)
    assert.doesNotMatch((await service.tasks([], 'c1')).text, /The person marked/)
  })

  it('comes due for a compact when a task closes at the depth, and the banner goes away', async () => {
    const { service } = await seeded()
    await service.act({ type: 'setting', key: 'autoCompact', value: true }, 'c1')
    await service.act({ type: 'setting', key: 'compactDepth', value: 1 }, 'c1')
    const closed = await service.act({ type: 'done', id: 'T.1' }, 'c1')
    assert.equal(closed.snapshot.pane.compactDue, true)
    const away = await service.act({ type: 'dismissCompact' }, 'c1')
    assert.equal(away.snapshot.pane.compactDue, false)
    const asked = await service.act({ type: 'compact' }, 'c1')
    assert.equal(asked.effects[0]?.type, 'toast')
  })

  it('paces the agent: lean mode, a pause, and its resume', async () => {
    const { service } = await seeded()
    const lean = await service.act({ type: 'lean', on: true }, 'c1')
    assert.equal(lean.snapshot.pane.leanMode, true)
    assert.match((await service.tasks([], 'c1')).text, /Lean mode ON/)

    const at = Date.now() + 3_600_000
    const paused = await service.act({ type: 'pause', at }, 'c1')
    assert.equal(paused.snapshot.pane.resumeAt, at)
    assert.equal(paused.effects[0]?.type, 'submit')
    assert.match(paused.effects[0]?.type === 'submit' ? paused.effects[0].text : '', /stop; the pane will resume/)

    const resumed = await service.act({ type: 'resume' }, 'c1')
    assert.equal(resumed.snapshot.pane.resumeAt, 0)
    assert.deepEqual(resumed.effects, [{ type: 'submit', text: RESUME_PROMPT }])

    await service.act({ type: 'pause', at }, 'c1')
    assert.deepEqual((await service.act({ type: 'clearResume' }, 'c1')).effects, [])
  })

  it('folds, filters, refers and runs the bar buttons as the Claude Code plugin does', async () => {
    const { service } = await seeded()
    assert.deepEqual((await service.act({ type: 'fold', id: 'T.1', on: true }, 'c1')).snapshot.pane.folded, ['T.1'])
    const hidden = await service.act({ type: 'setting', key: 'hidden', value: ['done', 'bogus'] }, 'c1')
    assert.deepEqual(hidden.snapshot.pane.hidden, ['done'])
    assert.equal(hidden.snapshot.pane.showDone, false)
    assert.deepEqual((await service.act({ type: 'ref', id: 'T.1' }, 'c1')).effects, [{ type: 'fill', text: 'T.1 (Build the adapter) ' }])
    assert.deepEqual((await service.act({ type: 'bar', name: 'sync' }, 'c1')).effects, [{ type: 'submit', text: SYNC_PROMPT }])
    const fin = await service.act({ type: 'bar', name: 'finalize' }, 'c1')
    assert.deepEqual(fin.effects, [{ type: 'submit', text: 'Finalize this conversation now.' }])
    assert.match((await service.tasks([], 'c1')).text, /# Finalize/)
  })

  it('renumbers after a confirmed delete, and the open rows follow their items', async () => {
    const { service } = await seeded()
    await service.act({ type: 'expand', id: 'T.1.2', on: true }, 'c1')
    await service.tasks([{ op: 'delete', ids: ['D.1.1'] }], 'c1')
    const done = await service.act({ type: 'confirmDelete' }, 'c1')
    assert.deepEqual(done.snapshot.pane.tasks.items.map(i => i.id), ['T.1', 'T.1.1'])
    assert.deepEqual(done.snapshot.pane.expanded, ['T.1.1'])
  })

  it('gives the words for an item that is gone back to the page', async () => {
    const { service } = await seeded()
    const uid = (await service.snapshot('c1')).pane.tasks.items.find(i => i.id === 'D.1.1')?.uid
    await service.tasks([{ op: 'delete', id: 'D.1.1' }], 'c1')
    await service.act({ type: 'confirmDelete' }, 'c1')
    const out = await service.act({ type: 'answer', id: 'D.1.1', uid, text: 'Its own file' }, 'c1')
    assert.deepEqual(out.effects, [{ type: 'undelivered', text: 'Its own file', said: 'The item you wrote to (D.1.1) is gone from the pane, so your text was not sent.' }])
  })

  it('files the ticked items as issues, and imports one from the New task box', async () => {
    const store = new FileStore(temp())
    const service = service_on(store, {
      run: async argv => ({
        exitCode: 0,
        stderr: '',
        stdout:
          argv[1] === 'repo'
            ? '{"nameWithOwner":"o/r","visibility":"PRIVATE","hasIssuesEnabled":true}'
            : argv[2] === 'create'
              ? 'https://github.com/o/r/issues/9'
              : '{"title":"Broken","body":"b","state":"OPEN","author":{"login":"amy"}}',
      }),
    })
    const offer = await service.tasks([{ op: 'add', title: 'A' }, { op: 'file' }], 'i1')
    const uid = offer.snapshot.pane.tasks.pendingIssues?.uids[0] as number
    await service.act({ type: 'tickIssue', uid, on: true }, 'i1')
    const filed = await service.act({ type: 'fileIssues', repo: 'o/r' }, 'i1')
    assert.equal(filed.snapshot.pane.tasks.items[0]?.ref, 'issue:o/r#9')
    assert.match(filed.effects[0]?.text ?? '', /issues\/9/)
    const imported = await service.act({ type: 'addTask', text: 'o/r#5' }, 'i1')
    assert.equal(imported.snapshot.pane.tasks.items[1]?.title, 'Broken')
    assert.match(imported.effects[0]?.text ?? '', /^T\.2: new task imported/)
  })

  it('deletes the conversation in Antigravity and forgets its pane', async () => {
    const deleted: string[] = []
    const { service } = await seeded(deleted)
    const out = await service.act({ type: 'bar', name: 'delete' }, 'c1')
    assert.deepEqual(deleted, ['c1'])
    assert.deepEqual(out.effects, [{ type: 'toast', text: 'Deleted the conversation.' }])
    assert.deepEqual(out.snapshot.sessions.map(s => s.id).filter(id => id === 'c1'), out.snapshot.sessionId === 'c1' ? ['c1'] : [])
    assert.equal(out.snapshot.pane.tasks.items.length, 0)
  })

  it("gives a pane from the old Conversation plugin today's ids, open rows included", async () => {
    const dir = temp()
    const store = new FileStore(dir)
    await store.set('session:old', {
      tasks: {
        items: [
          { id: 'a', parent: null, kind: 'task', title: 'Old', description: '', status: 'open', note: '', options: [] },
          { id: 'a1', parent: 'a', kind: 'decision', title: 'Old choice', description: '', status: 'waiting', note: '', options: ['x'] },
        ],
        roots: 1,
        counters: {},
        notes: [{ id: 'n1', kind: 'note', text: 'kept' }],
      },
      expanded: ['a1'],
      showDone: true,
    })
    await store.set('saved', ['old'])
    const snap = await service_on(store).snapshot('old')
    assert.deepEqual(snap.pane.tasks.items.map(i => i.id), ['T.1', 'D.1.1'])
    // the view gets the notes as a list, each with the id of its place in the tree
    assert.deepEqual(snap.pane.tasks.notes?.map(n => `${n.id} ${n.text}`), ['N.1.2 kept'])
    assert.deepEqual(snap.pane.expanded, ['D.1.1'])
  })
})

function pane_with(title: string): Saved {
  const item = { id: 'T.1', parent: null, kind: 'task' as const, title, description: '', status: 'open' as const, note: '', options: [] }
  return { ...emptySaved(), tasks: { items: [item], roots: 1, counters: {} } }
}

const no_report = (text: string) => assert.fail(text)

describe('saved panes on the disk', () => {
  it('keeps every pane in a file of its own, more than 200 and more than 4 MiB of them', async () => {
    const dir = temp()
    const { panes } = new FileStore(dir)
    const ids = Array.from({ length: 220 }, (_, index) => `s${index}`)
    for (const id of ids) await save_session(panes, id, pane_with(`${id} ${'x'.repeat(30_000)}`))
    assert.deepEqual(new Set(await list_session_ids(panes)), new Set(ids))
    assert.equal(readdirSync(join(dir, 'panes')).length, 220)
    for (const id of ids) assert.match((await load_session(panes, id, no_report))?.tasks.items[0]?.title ?? '', new RegExp(`^${id} x{30000}$`))
    assert.equal(existsSync(join(dir, 'store.json')), false)
  })

  it('leaves whole files after saves at the same moment', async () => {
    const dir = temp()
    const { panes } = new FileStore(dir)
    const titles = Array.from({ length: 40 }, (_, index) => `save ${index} ${'x'.repeat(100_000)}`)
    await Promise.all(titles.map(title => save_session(panes, 'same', pane_with(title))))
    assert.ok(titles.includes((await load_session(panes, 'same', no_report))?.tasks.items[0]?.title ?? ''))
    assert.deepEqual(readdirSync(join(dir, 'panes')), ['same.json'])
  })

  it('copies the panes of an earlier store once, leaves the store as it is, and brings no deleted pane back', async () => {
    const dir = temp()
    const text = JSON.stringify({ saved: ['a'], 'session:a': pane_with('A'), 'session:b': pane_with('Not in the index') })
    writeFileSync(join(dir, 'store.json'), text)
    const store = new FileStore(dir)
    const service = service_on(store)
    await service.import_earlier()
    assert.equal(readFileSync(join(dir, 'store.json'), 'utf8'), text)
    assert.deepEqual((await service.sessions()).map(s => s.label).sort(), ['A', 'Not in the index'])

    await service.act({ type: 'bar', name: 'delete' }, 'a')
    await service.import_earlier()
    assert.deepEqual((await service.sessions()).map(s => s.id), ['b'])
  })

  it('opens a pane without writing it, and asks when the store and the file both changed', async () => {
    const dir = temp()
    const store = new FileStore(dir)
    await store.set('session:c1', pane_with('First'))
    await service_on(store).tasks([], 'c1')
    assert.equal(readFileSync(join(dir, 'panes', 'c1.json'), 'utf8'), JSON.stringify(pane_with('First')))

    await store.set('session:c1', pane_with('Went on in the store'))
    assert.match((await service_on(store).tasks([], 'c1')).text, /Went on in the store/)

    await save_session(store.panes, 'c1', pane_with('In the file'))
    await store.set('session:c1', pane_with('In the store'))
    const service = service_on(store)
    const { text } = await service.tasks([], 'c1')
    assert.match(text, /In the file/)
    assert.match(text, /\[decision, waiting\] There is another copy of this pane/)
    assert.equal(readFileSync(join(dir, 'imported', 'c1.json'), 'utf8'), JSON.stringify(pane_with('In the store')))
    assert.equal((await service.tasks([], 'c1')).snapshot.pane.tasks.items.length, 2)
  })

  it('asks once about a copy it cannot write, however often the pane is opened', { skip: process.getuid?.() === 0 }, async () => {
    const dir = temp()
    const store = new FileStore(dir)
    await save_session(store.panes, 'c1', pane_with('In the file'))
    await store.set('session:c1', pane_with('In the store'))
    mkdirSync(join(dir, 'imported'))
    chmodSync(join(dir, 'imported'), 0o500)
    const said: string[] = []
    try {
      for (let opens = 0; opens < 4; opens++) await open_pane(store, 'c1', text => void said.push(text))
    } finally {
      chmodSync(join(dir, 'imported'), 0o700)
    }
    assert.equal((await load_session(store.panes, 'c1', no_report))?.tasks.items.length, 2)
    assert.equal(said.filter(text => text.startsWith('There is another copy')).length, 1)
  })

  it('sets a damaged pane aside and says so at the next click', async () => {
    const dir = temp()
    mkdirSync(join(dir, 'panes'))
    writeFileSync(join(dir, 'panes', 'c1.json'), '{"tasks":')
    const service = service_on(new FileStore(dir))
    const out = await service.act({ type: 'addTask', text: 'After' }, 'c1')
    const kept = readdirSync(join(dir, 'panes')).find(name => name.startsWith('c1.damaged-')) ?? ''
    assert.equal(readFileSync(join(dir, 'panes', kept), 'utf8'), '{"tasks":')
    assert.ok(out.effects.some(e => e.type === 'toast' && e.text.includes(kept)))
  })

  it('saves nothing over a pane it cannot read', { skip: process.getuid?.() === 0 }, async () => {
    const dir = temp()
    const { panes } = new FileStore(dir)
    await save_session(panes, 'c1', pane_with('Out of reach'))
    const path = join(dir, 'panes', 'c1.json')
    chmodSync(path, 0)
    await assert.rejects(service_on(new FileStore(dir)).tasks([{ op: 'add', title: 'New' }], 'c1'), /EACCES/)
    chmodSync(path, 0o600)
    assert.equal((await load_session(panes, 'c1', no_report))?.tasks.items[0]?.title, 'Out of reach')
  })

  it('keeps a damaged store beside the new one', async () => {
    const dir = temp()
    writeFileSync(join(dir, 'store.json'), '{"session:a":')
    await new FileStore(dir).setActiveSession('c1')
    const kept = readdirSync(dir).find(name => name.startsWith('store.json.damaged-')) ?? ''
    assert.equal(readFileSync(join(dir, kept), 'utf8'), '{"session:a":')
  })
})

describe('the built plugin', () => {
  execFileSync('node', [join(ROOT, 'scripts/build.mjs'), '--preview'], { stdio: 'ignore' })

  it('has the preview page too', () => {
    assert.match(readFileSync(join(ROOT, 'dist/preview.html'), 'utf8'), /<iframe id="app"/)
  })

  it('serves the tasks tool, the page and its two app tools, and carries the old panes over', async () => {
    const plugins = temp()
    mkdirSync(join(plugins, 'conversation'))
    writeFileSync(join(plugins, 'conversation', 'store.json'), JSON.stringify({ saved: ['c0'], 'session:c0': { tasks: { items: [], roots: 0, counters: {} }, expanded: [], showDone: true, title: 'carried' } }))
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(new StdioClientTransport({ command: 'node', args: [join(ROOT, 'dist/server.mjs'), '--data-dir', join(plugins, 'vscode-llm-manager')] }))
    try {
      const tools = (await client.listTools()).tools.map(t => t.name).sort()
      assert.deepEqual(tools, ['pane_act', 'pane_state', 'tasks'])
      const res = (await client.callTool({ name: 'tasks', arguments: { ops: [{ op: 'add', title: 'Hello' }], sessionId: 'c1' } })) as { content: { text: string }[] }
      assert.match(res.content[0]?.text ?? '', /added T\.1/)
      const state = (await client.callTool({ name: 'pane_state', arguments: { sessionId: 'c1' } })) as unknown as { structuredContent: { sessions: { id: string; label: string }[] } }
      assert.deepEqual(state.structuredContent.sessions.map(s => s.label), ['Hello', 'carried'])
      const page = await client.readResource({ uri: 'ui://vscode-llm-manager/app.html' })
      assert.match(String((page.contents[0] as { text?: string }).text), /acquireVsCodeApi/)
    } finally {
      await client.close()
    }
  })

  it('hooks: an agent start makes a new task name its section', async () => {
    const data = temp()
    const service = service_on(new FileStore(data))
    await service.tasks([{ op: 'add', title: 'Section' }, { op: 'note', text: 'A finding' }], 'c8')
    execFileSync('node', [join(ROOT, 'dist/hook.mjs')], {
      input: JSON.stringify({ hookEventName: 'PreToolUse', conversationId: 'c8', toolCall: { name: 'invoke_subagent', args: { Prompt: 'Do it' } } }),
      env: { ...process.env, PLUGIN_DATA: data },
    })
    const { text } = await service.tasks([{ op: 'add', title: 'Adrift' }, { op: 'add', parent: 'T.1', title: 'Step' }], 'c8')
    assert.match(text, /skipped "Adrift": an agent has started/)
    assert.match(text, /T\.1 \[open\] Section\n  N\.1\.1 \[note 2\] A finding\n  T\.1\.2 \[open; added later\] Step/)
  })

  it('hooks: a copy that cannot be written is told once, and again after it could be', { skip: process.getuid?.() === 0 }, async () => {
    const data = temp()
    const store = new FileStore(data)
    await save_session(store.panes, 'c7', pane_with('In the file'))
    await store.set('session:c7', pane_with('In the store'))
    const imported = join(data, 'imported')
    mkdirSync(imported)
    const hook = () => execFileSync('node', [join(ROOT, 'dist/hook.mjs')], { input: JSON.stringify({ hookEventName: 'PreInvocation', conversationId: 'c7' }), env: { ...process.env, PLUGIN_DATA: data }, stdio: ['pipe', 'pipe', 'ignore'] }).toString()
    const told = () => hook().split('could not be written').length - 1
    try {
      chmodSync(imported, 0o500)
      assert.deepEqual([told(), told(), told()], [1, 0, 0])
      // the pane's server finds the same problem, and tells the person but not the agent again
      const service = service_on(store)
      assert.doesNotMatch((await service.tasks([], 'c7')).text, /could not be written/)
      assert.equal((await service.act({ type: 'shut', section: 'usage', on: true }, 'c7')).effects.filter(e => e.text.includes('could not be written')).length, 1)
      assert.equal((await service.act({ type: 'shut', section: 'usage', on: false }, 'c7')).effects.length, 0)
      chmodSync(imported, 0o700)
      assert.equal(told(), 0)
      await store.set('session:c7', pane_with('Changed in the store'))
      chmodSync(imported, 0o500)
      assert.deepEqual([told(), told()], [1, 0])
    } finally {
      chmodSync(imported, 0o700)
    }
  })

  it('hooks: names the session at its start and briefs subagents', () => {
    const data = temp()
    const run = (input: object) => JSON.parse(execFileSync('node', [join(ROOT, 'dist/hook.mjs')], { input: JSON.stringify(input), env: { ...process.env, PLUGIN_DATA: data } }).toString())
    const start = run({ hookEventName: 'SessionStart', conversationId: 'c9' })
    assert.match(start.injectSteps[0].systemMessage.systemMessage, /\[LLM Manager\] Session ID: c9/)
    const brief = run({ hookEventName: 'PreToolUse', conversationId: 'c9', toolCall: { name: 'invoke_subagent', args: { Prompt: 'Do it', TypeName: 'self' } } })
    assert.equal(brief.decision, 'allow')
    assert.match(brief.overwrite.Prompt, /task tree[\s\S]*Add no tasks[\s\S]*Do it$/)
    assert.equal(JSON.parse(readFileSync(join(data, 'store.json'), 'utf8'))['active:session'].sessionId, 'c9')
  })

  it('ui: stacks multiple undelivered notices inside #undelivered-stack instead of overlapping them', () => {
    const bridge = readFileSync(join(ROOT, 'ui/bridge.ts'), 'utf8')
    const css = readFileSync(join(ROOT, 'ui/host.css'), 'utf8')
    assert.match(bridge, /undelivered-stack/)
    assert.match(bridge, /stack\.append\(notice\)/)
    assert.match(css, /#undelivered-stack\s*\{[\s\S]*position:\s*fixed[\s\S]*display:\s*flex[\s\S]*flex-direction:\s*column/)
    assert.doesNotMatch(css, /\.undelivered\s*\{[^}]*position:\s*fixed/)
  })
})
