import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RowPresses, SLIP_IN_MILLISECONDS } from '../../plugin/core/presses.ts'
import { Drafts } from '../src/view/memory.ts'

const spot = { x: 400, y: 200 }

test('a draft shows only in the conversation it was typed in', () => {
  const drafts = new Drafts()
  drafts.set('a', 'reply-8', 'Redis')
  assert.equal(drafts.get('b', 'reply-8'), '')
  assert.equal(drafts.get('a', 'reply-8'), 'Redis')
  drafts.set('a', 'reply-8', '')
  assert.equal(drafts.get('a', 'reply-8'), '')
})

test('the second half of a double press takes no other row, however late the rows move', () => {
  const presses = new RowPresses()
  presses.takes_away({ item: 'one', at: 1000, ...spot })
  assert.equal(presses.accepts({ item: 'two', at: 1200, ...spot }), false)
  presses.drawn(new Set(['two']), 5000)
  assert.equal(presses.accepts({ item: 'two', at: 5100, ...spot }), false)
  // later redraws do not hold it back any longer
  presses.drawn(new Set(['two']), 5500)
  assert.equal(presses.accepts({ item: 'two', at: 5000 + SLIP_IN_MILLISECONDS, ...spot }), true)
})

test('a press elsewhere, on the same row, or by keyboard counts at once', () => {
  const presses = new RowPresses()
  assert.equal(presses.accepts({ item: 'one', at: 1000, ...spot }), true)
  presses.takes_away({ item: 'one', at: 1000, ...spot })
  assert.equal(presses.accepts({ item: 'two', at: 1100, x: 400, y: 232 }), true)
  assert.equal(presses.accepts({ item: 'one', at: 1100, ...spot }), true)
  assert.equal(presses.accepts({ item: 'two', at: 1100 }), true)
})
