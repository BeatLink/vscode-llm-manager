import { apply, by_ref, is_closed } from './tree.ts'
import type { Item, ItemStatus, Op, Tasks } from './types.ts'

export function words(command: string): string[] {
  return (command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map(w => w.replace(/^["']|["']$/g, ''))
}

export function base_name(path: string): string {
  return path.replace(/\/+$/, '').replace(/^.*\//, '')
}

// The deepest active item kept by the agent, the latest when several
export function focus_of(items: Item[]): string | undefined {
  const depth = (i: Item): number =>
    i.parent === null ? 0 : 1 + depth(items.find(p => p.id === i.parent) ?? { ...i, parent: null })
  const active = items.filter(i => i.status === 'active' && (i.ref === undefined || i.ref.startsWith('issue:')))

  return active.sort((a, b) => depth(b) - depth(a) || items.indexOf(b) - items.indexOf(a))[0]?.id
}

// The open worktree item a command runs in, named by its path in the command
export function worktree_in(items: Item[], command: string): Item | undefined {
  return [...items]
    .reverse()
    .find(i => i.ref?.startsWith('worktree:') === true && !is_closed(i.status) && command.includes(`/${i.ref.slice(9)}`))
}

// One command of a chain; separators inside quotes stay in the command
const SEGMENT = /(?:"[^"]*"|'[^']*'|[^;&|\n"'])+/g

// Drops each heredoc's body, keeping the rest of the line that opens it
export function without_heredocs(command: string): string {
  return command.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, ' $3')
}

// One command of a chain: its words, the directory it ran in, and where
// git or gh stands in it (-1 when the command runs neither)
export type Step = { w: string[]; cwd: string; git: number; gh: number }

export function resolve_path(cwd: string, home: string, path: string): string {
  const full =
    path === '~' || path.startsWith('~/')
      ? home + path.slice(1)
      : path.startsWith('/')
        ? path
        : `${cwd}/${path}`
  const parts: string[] = []

  for (const part of full.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }

  return `/${parts.join('/')}`
}

// Splits a command into its steps, following cd so each knows its directory
export function steps_of(command: string, cwd: string, home: string): Step[] {
  let at = cwd
  // R=/path; cd $R: a variable the command set itself, where a word starts with it
  const vars = new Map<string, string>()
  const known = (word: string) => word.replace(/^\$(?:\{(\w+)\}|(\w+))/, (all, a, b) => vars.get(a ?? b) ?? all)

  return (without_heredocs(command).match(SEGMENT) ?? []).map(segment => {
    const w = words(segment).map(known)

    // only a segment that runs git or gh counts, not one that mentions them
    const first = w.findIndex(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word))
    if (first < 0) for (const word of w) vars.set(word.slice(0, word.indexOf('=')), known(word.slice(word.indexOf('=') + 1).replace(/^["']|["']$/g, '')))
    const runs = (tool: string) => first >= 0 && (w[first] === tool || w[first]?.endsWith(`/${tool}`) === true)
    const step = { w, cwd: at, git: runs('git') ? first : -1, gh: runs('gh') ? first : -1 }

    if (w[first] === 'cd') {
      at = resolve_path(at, home, w[first + 1] ?? home)
    }

    return step
  })
}

export function worktree_path(step: Step, home: string, verb: 'add' | 'remove'): string {
  const rest = step.w.slice(step.w.indexOf(verb) + 1)
  const plain: string[] = []

  for (let i = 0; i < rest.length; i++) {
    const word = rest[i] ?? ''
    if (word === '-b' || word === '-B') i++
    else if (!word.startsWith('-')) plain.push(word)
  }

  return plain[0] === undefined ? '' : resolve_path(step.cwd, home, plain[0])
}

// A git push (git -c ... push too), not a stash push
export function is_push(step: Step): boolean {
  return step.git >= 0 && step.w.includes('push') && !step.w.includes('stash')
}

// A gh release create, and the repository its --repo/-R names, if any
export function release_repo(step: Step): string | undefined {
  const w = step.w
  const at = w.findIndex(x => x === '--repo' || x === '-R')
  return at >= 0 ? w[at + 1] : undefined
}

export function is_release(step: Step): boolean {
  return step.gh >= 0 && step.w[step.gh + 1] === 'release' && step.w[step.gh + 2] === 'create'
}

// The message of -m, or of a flag cluster ending in m such as -qm or -am
export function commit_message(step: Step): string {
  const m = step.w.findIndex(word => /^-[a-zA-Z]*m$/.test(word))
  return m >= 0 ? (step.w[m + 1] ?? '') : ''
}

// What each step left behind, looked up after the call: whether a worktree's
// .git exists, and a commit's hash from git log where it ran
// For a push or a release: the GitHub repository, the commit pushed, and whether it has workflows
export type Fact = { exists?: boolean; hash?: string; repo?: string; sha?: string; workflows?: boolean }

// Applies each command of a chain in turn, so a later one (a worktree removed
// after its commit) sees what the earlier ones added. After a failed call a
// step counts only with evidence it ran: its worktree there or gone, its
// commit in git log, its PR's URL in the output
export function track(start: Tasks, steps: Step[], output: string, facts: Fact[], hasFailed: boolean): Tasks {
  let state = start
  const focus = focus_of(start.items)
  const under = (parent: string | undefined) => (parent === undefined ? {} : { parent })
  const command = steps.map(s => s.w.join(' ')).join(' ')

  for (const [index, step] of steps.entries()) {
    const items = state.items
    const ops: Op[] = []
    const { w, git, gh } = step
    const fact = facts[index] ?? {}

    if (git >= 0 && w.includes('worktree') && w.includes('add')) {
      const rest = w.slice(w.indexOf('add') + 1)
      let branch = ''
      const plain: string[] = []

      for (let i = 0; i < rest.length; i++) {
        const word = rest[i] ?? ''
        if (word === '-b' || word === '-B') branch = rest[++i] ?? ''
        else if (!word.startsWith('-')) plain.push(word)
      }

      const name = base_name(plain[0] ?? '')
      if (name !== '' && by_ref(items, `worktree:${name}`) === undefined && (!hasFailed || fact.exists === true)) {
        ops.push({
          op: 'add',
          ...under(focus),
          title: `Worktree ${name}`,
          status: 'active',
          note: branch,
          ref: `worktree:${name}`,
        })
      }
    } else if (git >= 0 && w.includes('worktree') && w.includes('remove')) {
      const path = w.slice(w.indexOf('remove') + 1).find(x => !x.startsWith('-')) ?? ''
      const item = by_ref(items, `worktree:${base_name(path)}`)

      // one with cleanup tasks closes when they are all done (cleanup.ts)
      if (item !== undefined && item.work === undefined && (!hasFailed || fact.exists === false)) {
        ops.push({ op: 'update', id: item.id, status: 'done', note: 'landed' })
        for (const c of items.filter(i => i.parent === item.id && !is_closed(i.status))) {
          ops.push({ op: 'update', id: c.id, status: 'done' })
        }
      }
    } else if (git >= 0 && w.includes('commit')) {
      const message = commit_message(step)
      const head = output.match(/^\[([^\]\s]+)[^\]]*?\s([0-9a-f]{7,})\]\s*(.*)$/m)
      const hash = fact.hash ?? head?.[2] ?? ''
      const subject = message !== '' ? message : (head?.[3] ?? '')
      const tree = worktree_in(items, command)

      // nothing to show for it: no message we could read and no hash (it made no commit)
      if ((hasFailed && fact.hash === undefined) || (subject === '' && hash === '')) {
        state = apply(state, ops).state
        continue
      }

      // a commit is a record of work done, not work to do: it goes in as done, so nobody has to
      // close it; its first line is its title (the hash when the message could not be read)
      const first = subject.split('\n')[0]?.trim() ?? ''
      ops.push({
        op: 'add',
        ...under(tree?.id ?? focus),
        title: `Commit ${first !== '' ? first : hash}`,
        status: 'done',
        note: hash,
      })
    } else if (git >= 0 && is_push(step) && !hasFailed && fact.repo !== undefined && fact.sha !== undefined && fact.workflows === true) {
      // a push starts the repository's CI on that commit: watch it
      const ref = `ci:${fact.repo}@${fact.sha}`
      if (by_ref(items, ref) === undefined) {
        ops.push({ op: 'add', ...under(worktree_in(items, command)?.id ?? focus), title: `CI for push ${fact.sha.slice(0, 7)}`, status: 'waiting', note: 'waiting for CI to start', ref })
      }
    } else if (gh >= 0 && w[gh + 1] === 'release' && w[gh + 2] === 'create' && !hasFailed && fact.repo !== undefined && fact.workflows === true) {
      // a release starts the workflows that run on it (a publish, say): watch the runs on its tag
      const tag = w.slice(gh + 3).find(x => !x.startsWith('-'))
      const ref = tag === undefined ? undefined : `ci:${fact.repo}@${tag}`
      if (ref !== undefined && by_ref(items, ref) === undefined) {
        ops.push({ op: 'add', ...under(worktree_in(items, command)?.id ?? focus), title: `CI for release ${tag}`, status: 'waiting', note: 'waiting for CI to start', ref })
      }
    } else if (gh >= 0 && w[gh + 1] === 'pr' && w[gh + 2] === 'create') {
      const url = output.match(/https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/)
      const t = w.indexOf('--title')

      if (url !== null) {
        ops.push({
          op: 'add',
          ...under(worktree_in(items, command)?.id ?? focus),
          title: `PR #${url[2]}${t >= 0 ? ` ${w[t + 1] ?? ''}` : ''}`,
          status: 'waiting',
          note: 'CI and merge',
          ref: `pr:${url[1]}#${url[2]}`,
        })
      }
    } else if (gh >= 0 && w[gh + 1] === 'pr' && w[gh + 2] === 'merge' && !hasFailed) {
      const n = (w[gh + 3] ?? '').match(/(\d+)$/)?.[1]
      const item = n === undefined ? undefined : [...items].reverse().find(i => i.ref?.startsWith('pr:') === true && i.ref.endsWith(`#${n}`))

      // --auto only asks GitHub to merge once the checks pass: the poll sees the merge itself
      if (item !== undefined && w.includes('--auto')) {
        ops.push({ op: 'update', id: item.id, status: 'waiting', note: 'auto-merge on: merges when CI passes' })
      } else if (item !== undefined) {
        ops.push({ op: 'update', id: item.id, status: 'done', note: 'merged' })
      }
    }

    state = apply(state, ops).state
  }

  return state
}

// Open PR items are checked with gh every POLL_MS
export const POLL_MS = 60_000

const FAILED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])
const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])

export type Check = { conclusion?: string | null; status?: string | null; state?: string | null }
export type PrView = { state: string; reviewDecision?: string | null; statusCheckRollup?: Check[] | null }

export function pr_status(pr: PrView): { status: ItemStatus; note: string } {
  if (pr.state === 'MERGED') {
    return { status: 'done', note: 'merged' }
  }

  if (pr.state === 'CLOSED') {
    return { status: 'dropped', note: 'closed' }
  }

  const results = (pr.statusCheckRollup ?? []).map(c => (c.conclusion ?? c.state ?? c.status ?? '').toUpperCase())
  const ci =
    results.length === 0
      ? 'no checks'
      : results.some(r => FAILED.has(r))
        ? 'CI failing'
        : results.every(r => PASSED.has(r))
          ? 'CI passed'
          : 'CI running'
  const review =
    pr.reviewDecision === 'APPROVED'
      ? 'approved'
      : pr.reviewDecision === 'CHANGES_REQUESTED'
        ? 'changes requested'
        : pr.reviewDecision === 'REVIEW_REQUIRED'
          ? 'review required'
          : ''
  const needsWork = ci === 'CI failing' || review === 'changes requested'

  return { status: needsWork ? 'open' : 'waiting', note: [ci, review].filter(x => x !== '').join(', ') }
}
