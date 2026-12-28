// Panes saved by 0.61 hold an item per worktree and branch with cleanup tasks under it: land its work on the
// default branch, bring the local default branch up to date, remove the worktree, delete the branch. The pane
// adds no such tasks; it closes these from what git (and GitHub, for a merged pull request) says. Nothing here
// changes a repository. The hosts give the `run` that runs git and gh.

import type { Change, RunCommand } from './issues.ts'
import { apply, is_cleanup, is_closed } from './tree.ts'
import type { Item, Op, Tasks, Work } from './types.ts'

// ---------------------------------------------------------------- git

async function out(run: RunCommand, argv: string[], cwd?: string): Promise<string | undefined> {
  try {
    const ran = await run(argv, cwd)
    return ran.exitCode === 0 ? ran.stdout.trim() : undefined
  } catch {
    return undefined
  }
}

function git(run: RunCommand, root: string, ...args: string[]): Promise<string | undefined> {
  return out(run, ['git', '-C', root, ...args])
}

type Tree = { path: string; branch: string }

function trees_of(porcelain: string): Tree[] {
  return porcelain
    .split(/\n\n+/)
    .map(block => ({ path: /^worktree (.+)$/m.exec(block)?.[1] ?? '', branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? '' }))
    .filter(t => t.path !== '')
}

// ---------------------------------------------------------------- closing them

// what the ref of each cleanup task starts with
const LAND = 'land:'
const PULL = 'pull:'
const TREE = 'rmtree:'
const BRANCH = 'rmbranch:'

type Found = { work: Work; landed: boolean; pulled: boolean; treeGone: boolean; localGone: boolean; remoteGone: boolean; isSure: boolean }

// Where a worktree and its branch stand now; undefined when the repository cannot be read
async function look(run: RunCommand, was: Work, committed: boolean): Promise<Found | undefined> {
  const listed = await git(run, was.root, 'worktree', 'list', '--porcelain')
  if (listed === undefined || trees_of(listed).length === 0) return undefined
  const treeGone = was.path === undefined || !trees_of(listed).some(t => t.path === was.path)
  const found: Found = { work: was, landed: false, pulled: false, treeGone, localGone: true, remoteGone: true, isSure: true }
  const { branch, base } = was
  if (branch === undefined) return found

  const now = await git(run, was.root, 'rev-parse', '-q', '--verify', `refs/heads/${branch}`)
  found.localGone = now === undefined
  found.remoteGone = (await git(run, was.root, 'rev-parse', '-q', '--verify', `refs/remotes/origin/${branch}`)) === undefined
  const target = was.hasRemote === true ? `origin/${base}` : base

  // The branch has work of its own once it was seen ahead of the base, or a commit was made in it: one
  // that only followed the base has landed nothing
  const ahead = now === undefined ? undefined : await git(run, was.root, 'rev-list', '--count', `${target}..${now}`)
  const tip = now !== undefined && (committed || was.tip !== undefined || Number(ahead ?? 0) > 0) ? now : was.tip
  if (tip === undefined) return found
  let work: Work = { ...was, tip }

  // every commit is there, as it was or rebased
  const holds = async (at: string) => {
    const left = await git(run, was.root, 'cherry', at, tip)
    return left !== undefined && !/^\+/m.test(left)
  }
  let landed = (was.landed !== undefined && was.tip === tip) || (await holds(target))
  if (!landed && was.hasRemote === true && (found.localGone || !found.remoteGone)) {
    // a squash, or a merge not fetched yet: GitHub says whether this very commit was merged
    const answer = await out(run, ['gh', 'pr', 'list', '--head', branch, '--state', 'merged', '--limit', '5', '--json', 'headRefOid,mergeCommit'], was.root)
    try {
      const prs = JSON.parse(answer ?? '') as { headRefOid?: string; mergeCommit?: { oid?: string } | null }[]
      const merged = prs.find(p => p.headRefOid === tip)
      if (merged !== undefined) {
        landed = true
        if (merged.mergeCommit?.oid !== undefined) work = { ...work, landed: merged.mergeCommit.oid }
      }
    } catch {
      found.isSure = false
    }
  }
  const pulled =
    landed && ((await holds(base)) || (work.landed !== undefined && (await git(run, was.root, 'merge-base', '--is-ancestor', work.landed, `refs/heads/${base}`)) !== undefined))
  return { ...found, work, landed, pulled }
}

function cleanup_ops(state: Tasks, item: Item, f: Found): Op[] {
  const { branch, base } = f.work
  const under = state.items.filter(i => i.parent === item.id)
  const open = (prefix: string) => under.find(i => i.ref?.startsWith(prefix) === true && !is_closed(i.status))
  const ops: Op[] = []
  const set = (prefix: string, status: 'done' | 'dropped' | 'open', note: string) => {
    const i = open(prefix)
    if (i !== undefined && (i.status !== status || i.note !== note)) ops.push({ op: 'update', id: i.id, status, note })
  }

  if (f.landed) set(LAND, 'done', `on ${base}`)
  if (f.pulled) set(PULL, 'done', 'up to date')
  if (f.treeGone) set(TREE, 'done', 'removed')
  if (f.localGone && f.remoteGone) set(BRANCH, 'done', 'deleted')
  else if (f.localGone) set(BRANCH, 'open', `deleted here; origin/${branch} is still there (git fetch --prune if GitHub deleted it)`)
  // nothing left to land: said as dropped, never as landed
  if (f.localGone && !f.landed && f.isSure) {
    const why = f.work.tip === undefined ? 'no commits were seen on it' : `branch deleted; ${f.work.tip.slice(0, 7)} was not seen on ${base}`
    set(LAND, 'dropped', why)
    set(PULL, 'dropped', 'nothing landed')
  }

  // the worktree's or branch's own item closes with the last of them
  const closing = new Set(ops.flatMap(o => (o.op === 'update' && o.status !== 'open' ? [o.id] : [])))
  if (under.filter(is_cleanup).every(i => is_closed(i.status) || closing.has(i.id))) {
    const landed = f.landed || under.some(i => i.ref?.startsWith(LAND) === true && i.status === 'done')
    ops.push({ op: 'update', id: item.id, status: 'done', note: landed ? 'landed' : 'cleaned up' })
  }
  return ops
}

export function to_clean(items: readonly Item[]): Item[] {
  return items.filter(i => i.work !== undefined && !is_closed(i.status))
}

// Closes every cleanup task whose work git shows done. Answers a line per task closed
export async function settle_cleanup(run: RunCommand, items: readonly Item[], change: Change): Promise<string[]> {
  const told: string[] = []
  for (const item of to_clean(items)) {
    const committed = items.some(i => i.parent === item.id && i.ref === undefined && i.title.startsWith('Commit '))
    const found = await look(run, item.work!, committed)
    if (found === undefined) continue
    told.push(
      ...(await change(s => {
        const now = s.items.find(i => i.uid === item.uid)
        if (now === undefined || is_closed(now.status)) return { state: s, lines: [] }
        const ops = cleanup_ops(s, now, found)
        const isSame = JSON.stringify(now.work) === JSON.stringify(found.work)
        if (ops.length === 0 && isSame) return { state: s, lines: [] }
        const done = apply(s, ops).state
        const lines = ops.flatMap(o => {
          const i = o.op === 'update' ? done.items.find(x => x.id === o.id) : undefined
          return i === undefined ? [] : [`${i.id} (${i.title}) is now ${i.status}: ${i.note}.`]
        })
        return { state: { ...done, items: done.items.map(i => (i.uid === item.uid ? { ...i, work: found.work } : i)) }, lines }
      })),
    )
  }
  return told
}
