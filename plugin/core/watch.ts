// Watches: an item's ref names something outside that the plugin checks on its own and reports in the
// item's status and note, so a task waiting on CI, a merge or a long command closes when it ends, from
// what GitHub or the process says, not from the agent's guess.
//
//   pr:owner/repo#12          a pull request: CI, review, merged or closed
//   run:owner/repo/123456     one GitHub Actions run
//   ci:owner/repo@<sha|tag>   every Actions run for a commit or a tag (a push, a release)
//   issue:owner/repo#12       an issue: closed as completed or not planned (issues.ts)
//   bg:<task id>              a background command of this session; its notification closes it
//
// The agent sets one with the tasks tool's watch field; the plugin's hooks set them for git push,
// gh pr create, gh release create and a command run in the background.

import type { ItemStatus } from './types.ts'

export type WatchResult = { status: ItemStatus; note: string }

const REPO = '[\\w.-]+/[\\w.-]+'

// A watch as given (a ref, or a GitHub URL for a pull request or a run), as its ref; undefined when
// it names nothing the plugin can watch
export function parse_watch(given: string): string | undefined {
  const s = given.trim()
  const url = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues|actions\/runs)\/(\d+)/.exec(s)
  if (url !== null && url[2] === 'issues') return `issue:${url[1]}#${url[3]}`
  if (url !== null) return url[2] === 'pull' ? `pr:${url[1]}#${url[3]}` : `run:${url[1]}/${url[3]}`
  if (new RegExp(`^(?:pr|issue):${REPO}#\\d+$`).test(s)) return s
  if (new RegExp(`^run:${REPO}/\\d+$`).test(s)) return s
  if (new RegExp(`^ci:${REPO}@[\\w./-]+$`).test(s)) return s
  if (/^bg:[\w-]+$/.test(s)) return s
  return undefined
}

export function is_polled(ref: string | undefined): boolean {
  return ref !== undefined && /^(pr|run|ci|issue):/.test(ref)
}

// The gh command that reads a polled watch
export function watch_query(ref: string): string[] | undefined {
  const pr = new RegExp(`^pr:(${REPO})#(\\d+)$`).exec(ref)
  if (pr !== null) return ['gh', 'pr', 'view', pr[2]!, '--repo', pr[1]!, '--json', 'state,reviewDecision,statusCheckRollup']
  const issue = new RegExp(`^issue:(${REPO})#(\\d+)$`).exec(ref)
  if (issue !== null) return ['gh', 'issue', 'view', issue[2]!, '--repo', issue[1]!, '--json', 'state,stateReason']
  const run = new RegExp(`^run:(${REPO})/(\\d+)$`).exec(ref)
  if (run !== null) return ['gh', 'run', 'view', run[2]!, '--repo', run[1]!, '--json', 'status,conclusion,workflowName']
  const ci = new RegExp(`^ci:(${REPO})@(.+)$`).exec(ref)
  if (ci !== null) {
    return ['gh', 'run', 'list', '--repo', ci[1]!, '--limit', '30', '--json', 'databaseId,status,conclusion,headSha,headBranch,workflowName']
  }
  return undefined
}

export type Run = { status?: string; conclusion?: string | null; headSha?: string; headBranch?: string; workflowName?: string }

const FAILED = new Set(['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale'])

// A finished run's word, or undefined while it runs
function run_end(r: Run): 'passed' | 'failed' | undefined {
  if ((r.status ?? '').toLowerCase() !== 'completed') return undefined
  return FAILED.has((r.conclusion ?? '').toLowerCase()) ? 'failed' : 'passed'
}

// How long a ci watch waits for its first run before it decides there is none
export const CI_GRACE_MS = 10 * 60_000

// What a polled watch's answer means for its item; undefined to leave it as it is
export function watch_answer(ref: string, json: unknown, ageMs: number, pr: (v: never) => WatchResult): WatchResult | undefined {
  if (ref.startsWith('pr:')) return pr(json as never)
  if (ref.startsWith('issue:')) {
    const i = json as { state?: string; stateReason?: string | null }
    if ((i.state ?? '').toUpperCase() !== 'CLOSED') return undefined
    const name = ref.slice('issue:'.length)
    const reason = (i.stateReason ?? '').toUpperCase()
    if (reason === 'NOT_PLANNED' || reason === 'DUPLICATE') return { status: 'dropped', note: `${name} closed as ${reason === 'DUPLICATE' ? 'a duplicate' : 'not planned'}` }
    return { status: 'done', note: `${name} closed` }
  }
  if (ref.startsWith('run:')) {
    const r = json as Run
    const end = run_end(r)
    const name = r.workflowName ?? 'run'
    if (end === undefined) return { status: 'waiting', note: `${name} running` }
    return end === 'passed' ? { status: 'done', note: `${name} passed` } : { status: 'open', note: `${name} failed (${r.conclusion})` }
  }
  if (ref.startsWith('ci:')) {
    const at = ref.slice(ref.indexOf('@') + 1)
    const runs = (json as Run[]).filter(r => r.headSha === at || (r.headSha ?? '').startsWith(at) || r.headBranch === at)
    if (runs.length === 0) return ageMs > CI_GRACE_MS ? { status: 'done', note: 'no CI runs' } : { status: 'waiting', note: 'waiting for CI to start' }
    const failed = runs.filter(r => run_end(r) === 'failed')
    const running = runs.filter(r => run_end(r) === undefined)
    if (failed.length > 0 && running.length === 0) {
      return { status: 'open', note: `CI failed: ${failed.map(r => r.workflowName ?? 'run').join(', ')}` }
    }
    if (running.length > 0) return { status: 'waiting', note: `CI running (${runs.length - running.length}/${runs.length} done)` }
    return { status: 'done', note: `CI passed (${runs.map(r => r.workflowName ?? 'run').join(', ')})` }
  }
  return undefined
}

// A background task's notification: its id, and what its end means for the item that watches it
export function notification_result(text: string): { id: string; result: WatchResult } | undefined {
  if (!text.includes('<task-notification>')) return undefined
  const id = /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1]
  const status = /<status>([^<]+)<\/status>/.exec(text)?.[1]?.trim()
  if (id === undefined || status === undefined) return undefined
  const code = /exit code (\d+)/.exec(text)?.[1]
  if (status === 'killed') return { id, result: { status: 'dropped', note: 'stopped' } }
  if (status === 'failed' || (code !== undefined && code !== '0')) {
    return { id, result: { status: 'open', note: `failed${code === undefined ? '' : ` (exit ${code})`}` } }
  }
  if (status === 'completed') return { id, result: { status: 'done', note: code === undefined ? 'finished' : 'exit 0' } }
  return undefined
}
