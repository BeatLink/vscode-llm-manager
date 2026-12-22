import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, test } from 'node:test'

import { PROTOCOL } from '../../plugin/core/protocol.ts'
import { BridgeServer, SETTLE_MS, private_folder, unsent, unsettled } from '../src/server.ts'

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-bridge-'))
const run = path.join(folder, 'run')
const logs: string[] = []
const server = new BridgeServer(run, process.pid, '0.37.0', l => logs.push(l), 300)

function call(method: string, p: string, body?: unknown): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: server.socket, path: p, method, headers: { 'content-type': 'application/json' } }, res => {
      let text = ''
      res.on('data', c => (text += c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text === '' ? undefined : JSON.parse(text) }))
    })
    req.on('error', reject)
    if (body !== undefined) req.write(JSON.stringify(body))
    req.end()
  })
}

before(async () => {
  // a window that is gone left these behind
  fs.mkdirSync(run, { recursive: true })
  fs.writeFileSync(path.join(run, '999999999.json'), '{}')
  fs.writeFileSync(path.join(run, '999999999.sock'), '')
  await server.start(['/r'])
})

after(async () => {
  await server.stop()
  fs.rmSync(folder, { recursive: true, force: true })
})

test('the folder and socket are private, the window file names the window, leftovers are swept', () => {
  assert.equal(fs.statSync(run).mode & 0o777, 0o700)
  assert.equal(fs.statSync(server.socket).mode & 0o777, 0o600)
  const info = JSON.parse(fs.readFileSync(path.join(run, `${process.pid}.json`), 'utf8'))
  assert.deepEqual(info, { v: PROTOCOL, pid: process.pid, folders: ['/r'], extensionVersion: '0.37.0' })
  assert.equal(fs.existsSync(path.join(run, '999999999.json')), false)
  assert.equal(fs.existsSync(path.join(run, '999999999.sock')), false)
})

test('a symlinked run folder is refused', () => {
  const link = path.join(folder, 'link')
  fs.symlinkSync(run, link)
  assert.throws(() => private_folder(link))
})

test('hello, state in order, activity, bye', async () => {
  assert.equal((await call('POST', '/state', { v: PROTOCOL, session: 's1', seq: 1, pane: {} })).status, 404)

  const hello = await call('POST', '/hello', { v: PROTOCOL, session: 's1', pluginVersion: '0.37.0', cwd: '/r/x' })
  assert.deepEqual(hello.body, { v: PROTOCOL, extensionVersion: '0.37.0' })

  const pane = { tasks: { items: [{ id: 't1' }], roots: 1, counters: {}, notes: [] } }
  assert.equal((await call('POST', '/state', { v: PROTOCOL, session: 's1', seq: 2, pane })).body.kept, true)
  assert.equal((await call('POST', '/state', { v: PROTOCOL, session: 's1', seq: 1, pane: {} })).body.kept, false)
  assert.equal(server.sessions.get('s1')?.seq, 2)

  await call('POST', '/activity', { v: PROTOCOL, session: 's1', at: 5, kind: 'prompt' })
  assert.deepEqual(server.sessions.get('s1')?.activity, { at: 5, kind: 'prompt' })

  assert.equal((await call('POST', '/hello', { v: 99, session: 's1' })).status, 409)

  await call('POST', '/bye', { v: PROTOCOL, session: 's1' })
  assert.equal(server.sessions.has('s1'), false)
})

test('actions: a long poll answers when one is queued, holds otherwise, and each is sent once', async () => {
  await call('POST', '/hello', { v: PROTOCOL, session: 's2', pluginVersion: '', cwd: '/r' })

  const empty = await call('GET', '/actions?session=s2&after=0')
  assert.deepEqual(empty.body, { v: PROTOCOL, next: 0, actions: [] })

  const waiting = call('GET', '/actions?session=s2&after=0')
  setTimeout(() => server.queue('s2', { type: 'compact' }), 50)
  const got = await waiting
  assert.deepEqual(got.body, { v: PROTOCOL, next: 1, actions: [{ type: 'compact' }] })

  // asked again with the same `after` (the answer was lost): sent again
  assert.deepEqual((await call('GET', '/actions?session=s2&after=0')).body.actions, [{ type: 'compact' }])

  server.queue('s2', { type: 'bar', name: 'sync' })
  const next = await call('GET', '/actions?session=s2&after=1')
  assert.deepEqual(next.body, { v: PROTOCOL, next: 2, actions: [{ type: 'bar', name: 'sync' }] })
  assert.deepEqual(server.sessions.get('s2')?.actions, [{ type: 'bar', name: 'sync' }])
})

test('a click the plugin has taken is held until its new pane comes, so the view does not undo it', async () => {
  await call('POST', '/hello', { v: PROTOCOL, session: 's9', pluginVersion: '', cwd: '/r' })
  const s = () => server.sessions.get('s9')!

  server.queue('s9', { type: 'fold', id: 'T.1', on: true })
  assert.equal(unsettled(s()), 1)
  assert.equal(unsent(s()), 1)
  await call('GET', '/actions?session=s9&after=0')
  // the plugin has it, and asks for the next ones before its new pane is posted
  const polling = call('GET', '/actions?session=s9&after=1')
  await new Promise(r => setTimeout(r, 20))
  assert.equal(unsent(s()), 0, 'no longer waiting on the plugin')
  assert.equal(unsettled(s()), 1, 'still held: no newer pane yet')

  await call('POST', '/state', { v: PROTOCOL, session: 's9', seq: 1, pane: { tasks: { items: [] } } })
  assert.equal(unsettled(s()), 0, 'the new pane settles it')

  // a click that sends no pane stops being held after a while
  server.queue('s9', { type: 'ref', id: 'T.1' })
  await polling
  assert.equal(unsettled(s()), 1)
  assert.equal(unsettled(s(), Date.now() + SETTLE_MS + 1), 0)
})

test('a pane read before the plugin applied a click does not settle it; one that says it took it does', async () => {
  await call('POST', '/hello', { v: PROTOCOL, session: 's10', pluginVersion: '', cwd: '/r' })
  const s = () => server.sessions.get('s10')!

  server.queue('s10', { type: 'expand', id: 'T.1', on: false })
  await call('GET', '/actions?session=s10&after=0')
  assert.equal(unsettled(s()), 1)

  // a push read before the click was applied (taken 0 of 1): the view keeps laying the click over it
  await call('POST', '/state', { v: PROTOCOL, session: 's10', seq: 1, pane: { tasks: { items: [] } }, taken: 0 })
  assert.equal(unsettled(s()), 1, 'still held: that pane predates the click')

  await call('POST', '/state', { v: PROTOCOL, session: 's10', seq: 2, pane: { tasks: { items: [] } }, taken: 1 })
  assert.equal(unsettled(s()), 0, 'the pane that took it settles it')
})

test('open asks the window for a sibling tab with the prompt, and says when it cannot', async () => {
  assert.equal((await call('POST', '/open', { v: PROTOCOL, session: 'o1', prompt: 'x' })).status, 404)
  await call('POST', '/hello', { v: PROTOCOL, session: 'o1', pluginVersion: '0.57.0', cwd: '/r' })

  assert.deepEqual((await call('POST', '/open', { v: PROTOCOL, session: 'o1', prompt: 'x' })).body, { v: PROTOCOL, opened: false, error: 'this window cannot open tabs' })

  const asked: string[] = []
  server.onOpen = async prompt => (asked.push(prompt), true)
  assert.deepEqual((await call('POST', '/open', { v: PROTOCOL, session: 'o1', prompt: 'do it\n\n[handoff h-0123456789]' })).body, { v: PROTOCOL, opened: true })
  assert.deepEqual(asked, ['do it\n\n[handoff h-0123456789]'])

  server.onOpen = async () => {
    throw new Error('no Claude Code')
  }
  assert.deepEqual((await call('POST', '/open', { v: PROTOCOL, session: 'o1', prompt: 'x' })).body, { v: PROTOCOL, opened: false, error: 'no Claude Code' })
  assert.equal((await call('POST', '/open', { v: PROTOCOL, session: 'o1' })).status, 400)
  server.onOpen = undefined
  await call('POST', '/bye', { v: PROTOCOL, session: 'o1' })
})
