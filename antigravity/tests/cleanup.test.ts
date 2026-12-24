// The cleanup tasks against real repositories: an origin, a clone, worktrees and branches
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { add_cleanup, apply, created_by, follow_created, is_cleanup, settle_cleanup, steps_of } from '../../plugin/core/index.ts'
import type { Change, RunCommand, Tasks } from '../../plugin/core/index.ts'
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
  // runs a command as the hook sees it
  const does = async (command: string) => {
    sh(command)
    await follow_created(run, created_by(steps_of(command, root, '/home/u'), '/home/u'), change)
    return settle()
  }
  const chores = () => state.items.filter(is_cleanup).map(i => `${i.title}: ${i.status}`)
  const top = () => state.items.find(i => i.work !== undefined)
  return { sh, does, settle, chores, top, pr: (json: string) => (prs = json) }
}
const commit = (at: string, file: string) => `cd ${at} && echo ${file} > ${file} && git add . && git commit -q -m ${file}`

describe('cleanup tasks', () => {
  it('a new worktree gets four, and each closes as git shows it done', async () => {
    const t = setup()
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
    await t.does('git worktree add -q -b lost wt/lost main')
    await t.does(commit('wt/lost', 'a'))
    t.pr('')
    await t.does('git worktree remove wt/lost && git branch -q -D lost')
    assert.equal(t.chores()[0], 'Land lost on main: open')
    t.pr('[]')
    await t.settle()
    assert.equal(t.chores()[0], 'Land lost on main: dropped')
  })

  it("someone's existing branch is only un-checked-out, and the same worktree is added once", async () => {
    const t = setup()
    t.sh('git branch old && git switch -q old && git commit -q --allow-empty -m theirs && git switch -q main')
    await t.does('git worktree add -q wt/old old')
    assert.deepEqual(t.chores(), ['Remove worktree old: open'])
    const s: Tasks = { items: [t.top()!], roots: 1, counters: { uid: 99 } }
    assert.equal(add_cleanup(s, t.top()!.work!).state, s)
  })

  it('reads -C, and what creates nothing', () => {
    const made = (c: string) => created_by(steps_of(c, '/r', '/h'), '/h')
    assert.deepEqual(made('git -C /x worktree add -b b wt main'), [{ dir: '/x/wt', isNew: true }])
    assert.deepEqual(made('git -C /x checkout -q -b b'), [{ dir: '/x', branch: 'b', isNew: true }])
    assert.deepEqual(made('R=/x; W=$R/wt; cd $R && git worktree add -q $W -b b main'), [{ dir: '/x/wt', isNew: true }])
    assert.deepEqual(made('git branch -D b; git branch; git switch main; git worktree list; git checkout -- f'), [])
  })
})
