import assert from 'node:assert/strict'
import { test } from 'node:test'

import { filtered_rows, notes_under, status_rows } from '../../plugin/core/filters.ts'
import type { FilteredRow, KindFilter } from '../../plugin/core/filters.ts'
import { to_lists } from '../../plugin/core/saved.ts'
import { apply, rolled, tree_of } from '../../plugin/core/tree.ts'
import { EMPTY_TASKS } from '../../plugin/core/types.ts'
import type { Item, Note, Op, Tasks } from '../../plugin/core/types.ts'
import { line_items } from '../src/view/lines.ts'

// ---------------------------------------------------------------- setup

// Each list is one call, since the ops of a call name items by the ids from before it
function pane_of(...calls: Op[][]): Tasks {
  return calls.reduce((state, ops) => apply(state, ops).state, EMPTY_TASKS)
}

const PANE = pane_of(
  [
    { op: 'add', title: 'Shipped', status: 'done' },
    { op: 'add', title: 'Live', status: 'active' },
  ],
  [
    { op: 'note', parent: 'T.1', title: 'A finding', text: '' },
    { op: 'add', parent: 'T.2', title: 'Step', status: 'done' },
    { op: 'note', parent: 'T.2', title: 'A cause', text: '' },
    { op: 'add', parent: 'T.2', kind: 'decision', title: 'Which one?', options: ['a', 'b'] },
    { op: 'add', parent: 'T.2', kind: 'decision', title: 'Which colour?', status: 'done', note: 'blue' },
  ],
  [
    { op: 'note', parent: 'N.2.2', title: 'More on it', text: '' },
    { op: 'add', parent: 'N.2.2', kind: 'decision', title: 'Does it hold?' },
  ],
)

const nodes_of = (tasks: Tasks) => tree_of(line_items(tasks))

// The rows a filter leaves, indented by level; an item that only says where a match belongs is in brackets
function drawn(rows: FilteredRow[], level = 0): string[] {
  return rows.flatMap(row => [`${'  '.repeat(level)}${row.is_match ? row.node.id : `(${row.node.id})`}`, ...drawn(row.children, level + 1)])
}
const filtered = (filter: KindFilter) => drawn(filtered_rows(nodes_of(PANE), filter))

const old_item = (id: string, title: string, more: Partial<Item> = {}): Item => ({ id, parent: null, kind: 'task', title, description: '', status: 'open', note: '', options: [], ...more })

// ---------------------------------------------------------------- the lines

test('the lines are the tree of the plugin, in its order and with its ids', () => {
  const lines = line_items(to_lists(PANE))
  const places = (items: Item[]) => items.map(item => [item.id, item.parent, item.kind, item.title, item.uid])
  assert.deepEqual(places(lines), places(PANE.items))
})

test('the mark of an item added later reaches the lines', () => {
  const started = { ...PANE, counters: { ...PANE.counters, agents: 1 } }
  const later = apply(started, [{ op: 'add', parent: 'T.2', title: 'Later' }]).state
  assert.equal(line_items(to_lists(later)).find(line => line.title === 'Later')?.late, true)
})

test('notes of a plugin before 0.62 keep their ids and stand under the task they name, else under the first', () => {
  const notes: Note[] = [
    { id: 'N.2', kind: 'note', title: 'About T.2', text: '' },
    { id: 'N.1', kind: 'note', text: 'For the whole session' },
    { id: 'N.1.1', kind: 'note', text: 'Under the first note' },
    { id: 'N.3', kind: 'decision', title: 'Keep the format', text: 'Nobody asked' },
  ]
  const lines = line_items({ items: [old_item('T.1', 'One'), old_item('T.2', 'Two')], roots: 2, counters: {}, notes })
  assert.deepEqual(
    lines.map(line => [line.id, line.parent, line.kind, line.is_record === true]),
    [
      ['T.1', null, 'task', false],
      ['T.2', null, 'task', false],
      ['N.1', 'T.1', 'note', false],
      ['N.1.1', 'N.1', 'note', false],
      ['N.2', 'T.2', 'note', false],
      ['N.3', 'T.1', 'note', true],
    ],
  )
})

test('notes without any task stand at the top', () => {
  const lines = line_items({ items: [], roots: 0, counters: {}, notes: [{ id: 'N.1', kind: 'note', text: 'Alone' }] })
  assert.deepEqual(lines.map(line => [line.id, line.parent]), [['N.1', null]])
})

test('no line is left out where parents are missing or form a circle', () => {
  const items = [old_item('T.1', 'One', { parent: 'T.9' }), old_item('T.2', 'Two', { parent: 'T.3' }), old_item('T.3', 'Three', { parent: 'T.2' })]
  const count = (nodes: ReturnType<typeof tree_of>): number => nodes.reduce((sum, node) => sum + 1 + count(node.children), 0)
  assert.equal(count(nodes_of({ items, roots: 1, counters: {} })), 3)
})

// ---------------------------------------------------------------- the kind filter

test('only notes: each under the items it belongs to', () => {
  assert.deepEqual(filtered('notes'), ['(T.1)', '  N.1.1', '(T.2)', '  N.2.2', '    N.2.2.1'])
})

test('only open decisions: the settled ones and the notes are left out, one under a note is found', () => {
  assert.deepEqual(filtered('open_decisions'), ['(T.2)', '  (N.2.2)', '    D.2.2.2', '  D.2.3'])
})

test('only decisions: the settled ones too', () => {
  assert.deepEqual(filtered('decisions'), ['(T.2)', '  (N.2.2)', '    D.2.2.2', '  D.2.3', '  D.2.4'])
})

test('a decision that an earlier plugin keeps as a note counts as a decision and as a note', () => {
  const nodes = nodes_of({ items: [old_item('T.1', 'One')], roots: 1, counters: {}, notes: [{ id: 'N.1', kind: 'decision', text: 'Settled' }] })
  assert.deepEqual(drawn(filtered_rows(nodes, 'decisions')), ['(T.1)', '  N.1'])
  assert.deepEqual(drawn(filtered_rows(nodes, 'notes')), ['(T.1)', '  N.1'])
  assert.deepEqual(filtered_rows(nodes, 'open_decisions'), [])
})

test('everything leaves everything, and a filter that finds nothing leaves nothing', () => {
  assert.equal(filtered('everything').length, PANE.items.length)
  assert.deepEqual(filtered_rows(nodes_of(pane_of([{ op: 'add', title: 'Alone' }])), 'notes'), [])
})

test('a row that only says where a match belongs keeps its whole item', () => {
  const live = filtered_rows(nodes_of(PANE), 'notes')[1]!
  assert.deepEqual(live.children.map(row => row.node.id), ['N.2.2'])
  assert.equal(live.node.children.length, 4)
  // the open decision that the filter leaves out still counts
  assert.equal(rolled(live.node), 'decision')
})

test('a note says how many notes go with it, whatever a filter shows of them', () => {
  const nested = pane_of([{ op: 'add', title: 'One' }], [{ op: 'note', parent: 'T.1', title: 'a', text: '' }], [{ op: 'note', parent: 'N.1.1', title: 'b', text: '' }, { op: 'add', parent: 'N.1.1', kind: 'decision', title: 'Which?' }], [{ op: 'note', parent: 'N.1.1.1', title: 'c', text: '' }, { op: 'note', parent: 'D.1.1.2', title: 'stays', text: '' }])
  const [task] = filtered_rows(nodes_of(nested), 'open_decisions')
  assert.equal(notes_under(task!.children[0]!.node), 2)
})

// ---------------------------------------------------------------- the status filter

const ids = (rows: { id: string }[]) => rows.map(row => row.id)

test('a hidden status takes the notes under its items along, and counts the items', () => {
  const top = status_rows(nodes_of(PANE), new Set(['done', 'dropped']))
  assert.deepEqual(ids(top.rows), ['T.2'])
  assert.deepEqual(top.hidden, [{ status: 'done', count: 1 }])

  const below = status_rows(top.rows[0]!.children, new Set(['done', 'dropped']))
  assert.deepEqual(ids(below.rows), ['N.2.2', 'D.2.3'])
  assert.deepEqual(below.hidden, [{ status: 'done', count: 2 }])
})

test('a decision that waits on the person stays, with what it lies under, whatever is hidden', () => {
  const all = new Set(['active', 'open', 'waiting', 'done', 'dropped'])
  const top = status_rows(nodes_of(PANE), all)
  assert.deepEqual(ids(top.rows), ['T.2'])
  assert.deepEqual(ids(status_rows(top.rows[0]!.children, all).rows), ['N.2.2', 'D.2.3'])
})
