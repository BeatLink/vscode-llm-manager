// The cleanup tasks in panes saved by 0.61, against real repositories: an origin, a clone, worktrees and branches
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { apply, is_cleanup, settle_cleanup } from '../../plugin/core/index.ts'
import type { Change, Op, RunCommand, Tasks } from '../../plugin/core/index.ts'
import { run_command } from '../server/pane.ts'

function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cleanup-')))
  const root = join(dir, 'r')
  const sh = (command: string) => execFileSync('sh', ['-ec', command], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  execFileSync('sh', ['-ec', 'git init -q --bare -b main o.git && git clone -q o.git r 2>/dev/null && cd r && git config user.name t && git config user.email t@t.invalid && git config commit.gpgsign false && git checkout -q -B main && git commit -q --allow-empty -m first && git push -q origin main && git remote set-head origin main'], { cwd: dir })

  let state: Tasks = apply({ items: [], roots: 0, counters: {} }, [{ op: 'add', title: 'Work', status: 'active' }]).state
  let prs = '[]'
  const run: RunCommand = async (argv, cwd) => (argv[0] === 'gh' ? { exitCode: prs === '' ? 1 : 0, stdout: prs, stderr: '' } : run_command(argv, cwd))
  const change: Change = async c => {
    const done = c(state)
    state = done.state
    return done.lines
  }
  const settle = () => settle_cleanup(run, state.items, change)
  const does = async (command: string) => {
    sh(command)
    return settle()
  }
  // the item 0.61 added for a new worktree or branch, with its cleanup tasks
  const has = (branch: string, isTree: boolean) => {
    const child = (title: string, ref: string): Op => ({ op: 'add', parent: 'T.1.1', title, status: 'open', ref })
    const done = apply(state, [
      { op: 'add', parent: 'T.1', title: isTree ? `Worktree ${branch}` : `Branch ${branch}`, status: 'active', ref: isTree ? `worktree:${branch}` : `branch:${branch}` },
      child(`Land ${branch} on main`, `land:${branch}`),
      child('Fast-forward local main', `pull:${branch}`),
      ...(isTree ? [child(`Remove worktree ${branch}`, `rmtree:${branch}`)] : []),
      child(`Delete branch ${branch}, here and on origin`, `rmbranch:${branch}`),
    ]).state
    const work = { root, base: 'main', hasRemote: true, branch, ...(isTree ? { path: join(root, 'wt', branch) } : {}) }
    state = { ...done, items: done.items.map(i => (i.id === 'T.1.1' ? { ...i, work } : i)) }
  }
  const chores = () => state.items.filter(is_cleanup).map(i => `${i.title}: ${i.status}`)
  const top = () => state.items.find(i => i.work !== undefined)
  return { sh, does, has, settle, chores, top, pr: (json: string) => (prs = json) }
}
const commit = (at: string, file: string) => `cd ${at} && echo ${file} > ${file} && git add . && git commit -q -m ${file}`

describe('cleanup tasks', () => {
  it('the four of a worktree close as git shows each done', async () => {
    const t = setup()
    t.has('fix', true)
    await t.does('git worktree add -q -b fix wt/fix main')
    assert.deepEqual(t.chores(), ['Land fix on main: open', 'Fast-forward local main: open', 'Remove worktree fix: open', 'Delete branch fix, here and on origin: open'])
    assert.equal(t.top()?.title, 'Worktree fix')
    await t.does(commit('wt/fix', 'a'))
    assert.ok(t.chores().every(c => c.endsWith('open')))
    // rebased onto a main that moved, then landed: the commit has another id there
    await t.does('git -C wt/fix push -q origin fix && git commit -q --allow-empty -m other && git cherry-pick fix >/dev/null && git push -q origin main && git reset -q --hard HEAD~2')
    assert.deepEqual(t.chores().map(c => c.split(': ')[1]), ['done', 'open', 'open', 'open'])
    await t.does('git merge -q --ff-only origin/main')
    assert.equal(t.chores()[1], 'Fast-forward local main: done')
    await t.does('git worktree remove wt/fix && git branch -q -D fix')
    assert.deepEqual(t.chores().map(c => c.split(': ')[1]), ['done', 'done', 'done', 'open'])
    assert.equal(t.top()?.status, 'active')
    await t.does('git push -q origin --delete fix')
    assert.equal(t.top()?.status, 'done')
    assert.equal(t.top()?.note, 'landed')
  })

  it('a branch without work, or one that only follows main, has landed nothing', async () => {
    const t = setup()
    t.has('topic', false)
    await t.does('git switch -q -c topic')
    assert.deepEqual(t.chores(), ['Land topic on main: open', 'Fast-forward local main: open', 'Delete branch topic, here and on origin: open'])
    await t.does('git switch -q main && git commit -q --allow-empty -m next && git push -q origin main && git switch -q topic && git merge -q --ff-only main')
    assert.equal(t.chores()[0], 'Land topic on main: open')
    await t.does('git switch -q main && git branch -q -D topic')
    assert.deepEqual(t.chores().map(c => c.split(': ')[1]), ['dropped', 'dropped', 'done'])
    assert.equal(t.top()?.note, 'cleaned up')
  })

  it('a squash merged on GitHub counts only for the very commit that was merged', async () => {
    const t = setup()
    t.has('sq', true)
    await t.does('git worktree add -q -b sq wt/sq main')
    await t.does(`${commit('wt/sq', 'a')} && echo b > b && git add . && git commit -q -m b && git push -q origin sq`)
    t.pr('[{"headRefOid":"0000000","mergeCommit":{"oid":"0000000"}}]')
    await t.settle()
    assert.equal(t.chores()[0], 'Land sq on main: open')
    const tip = t.sh('git rev-parse sq')
    t.sh('git merge -q --squash sq >/dev/null && git commit -q -m squashed && git push -q origin main && git reset -q --hard HEAD~1')
    t.pr(JSON.stringify([{ headRefOid: tip, mergeCommit: { oid: t.sh('git rev-parse origin/main') } }]))
    assert.deepEqual((await t.settle()).map(l => l.replace(/^\S+ /, '')), ['(Land sq on main) is now done: on main.'])
    t.sh('git merge -q --ff-only origin/main')
    await t.settle()
    assert.equal(t.chores()[1], 'Fast-forward local main: done')
  })

  it('a deleted branch whose work was not seen on main is dropped, not landed, once GitHub could be asked', async () => {
    const t = setup()
    t.has('lost', true)
    await t.does('git worktree add -q -b lost wt/lost main')
    await t.does(commit('wt/lost', 'a'))
    t.pr('')
    await t.does('git worktree remove wt/lost && git branch -q -D lost')
    assert.equal(t.chores()[0], 'Land lost on main: open')
    t.pr('[]')
    await t.settle()
    assert.equal(t.chores()[0], 'Land lost on main: dropped')
  })
})
