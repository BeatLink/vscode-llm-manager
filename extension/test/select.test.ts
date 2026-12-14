import assert from 'node:assert/strict'
import { test } from 'node:test'

import { choose, same_title, session_for_label, tab_entries } from '../src/select.ts'
import type { Seen } from '../src/select.ts'

const base: Seen = {
  sessions: new Map([
    ['a', 0],
    ['b', 0],
  ]),
  tab: undefined,
  tabIsConversation: false,
  lastTab: undefined,
  picked: undefined,
  tabKey: 'k1',
}

test('the conversation tab in front wins', () => {
  assert.deepEqual(choose({ ...base, tab: 'b', tabIsConversation: true, sessions: new Map([['a', 99], ['b', 0]]) }), { session: 'b', via: 'tab' })
})

test('without a tab, where the person last worked; a newer tab beats older activity', () => {
  assert.deepEqual(choose({ ...base, sessions: new Map([['a', 5], ['b', 9]]) }), { session: 'b', via: 'active' })
  assert.deepEqual(choose({ ...base, sessions: new Map([['a', 5], ['b', 9]]), lastTab: { session: 'a', at: 20 } }), { session: 'a', via: 'tab' })
  assert.deepEqual(choose({ ...base, sessions: new Map([['a', 25], ['b', 9]]), lastTab: { session: 'b', at: 20 } }), { session: 'a', via: 'active' })
})

test('a pick holds until the tab changes; a gone session is never chosen', () => {
  const picked = { session: 'a', tabKey: 'k1' }
  assert.deepEqual(choose({ ...base, tab: 'b', tabIsConversation: true, picked }), { session: 'a', via: 'picked' })
  assert.deepEqual(choose({ ...base, tab: 'b', tabIsConversation: true, picked, tabKey: 'k2' }), { session: 'b', via: 'tab' })
  assert.deepEqual(choose({ ...base, tab: 'z', tabIsConversation: true }), { session: undefined, via: 'none' })
})

test('the picker is the failsafe: one session shows itself, several wait for a pick', () => {
  assert.deepEqual(choose({ ...base, sessions: new Map([['a', 0]]) }), { session: 'a', via: 'only' })
  assert.deepEqual(choose(base), { session: undefined, via: 'none' })
})

test('tab titles match whole or by their shortened form', () => {
  assert.equal(same_title('Conversation plugin comm…', 'Conversation plugin comm…'), true)
  assert.equal(same_title('Conversation plugin comments', 'Conversation plugin comm…'), true)
  assert.equal(same_title('Conversation plugin', 'Conversation plugin comm…'), false)
  assert.equal(same_title('', 'x'), false)
})

test('the tab list is used only in the shape expected, and only an unambiguous match counts', () => {
  const entries = tab_entries({ panelTabSessions: [{ sessionId: 'a', title: 'Fix the bug' }, { sessionId: 'b', title: 'Fix the bug' }, { sessionId: 'c', title: 'Docs' }] })
  assert.ok(entries)
  assert.equal(session_for_label(entries, 'Docs', new Set(['a', 'b', 'c'])), 'c')
  assert.equal(session_for_label(entries, 'Fix the bug', new Set(['a', 'b'])), undefined)
  assert.equal(session_for_label(entries, 'Fix the bug', new Set(['a'])), 'a')
  assert.equal(tab_entries({ panelTabSessions: [{ sessionId: 1, title: 'x' }] }), undefined)
  assert.equal(tab_entries({ other: [] }), undefined)
})
