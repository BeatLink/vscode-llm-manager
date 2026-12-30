// Unified role table and role-scoped enforcement rules (docs/agent-architecture.md section 1).
// Pure: no engine, Node or DOM imports.

import type { GuardedCall } from './guards.ts'

export type RoleName = 'coordinator' | 'researcher' | 'builder' | 'checker' | 'lander'
export type WritePolicy = 'none' | 'scratch_only' | 'scratch_and_screenshots' | 'worktree'

export type RoleSpec = {
  name: RoleName
  defaultModel: string
  allowedModels: readonly string[]
  writePolicy: WritePolicy
  allowsLandingScript: boolean
  allowsPushPrMerge: boolean
  isSpawnable: boolean
  summary: string
}

export const ROLE_TABLE: Readonly<Record<RoleName, RoleSpec>> = {
  coordinator: {
    name: 'coordinator',
    defaultModel: 'opus',
    allowedModels: ['opus', 'sonnet', 'haiku', 'fable'],
    writePolicy: 'none',
    allowsLandingScript: false,
    allowsPushPrMerge: false,
    isSpawnable: false,
    summary: 'Main session: coordinates, plans, reviews, updates pane; no edit or shell calls.',
  },
  researcher: {
    name: 'researcher',
    defaultModel: 'sonnet',
    allowedModels: ['sonnet', 'opus', 'haiku'],
    writePolicy: 'scratch_only',
    allowsLandingScript: false,
    allowsPushPrMerge: false,
    isSpawnable: true,
    summary: 'Reads codebase and web; writes only inside the session scratch folder.',
  },
  builder: {
    name: 'builder',
    defaultModel: 'opus',
    allowedModels: ['opus', 'sonnet', 'haiku'],
    writePolicy: 'worktree',
    allowsLandingScript: false,
    allowsPushPrMerge: false,
    isSpawnable: true,
    summary: 'Implements changes in its task worktree; no shared-checkout tracked edits or push/PR/merge.',
  },
  checker: {
    name: 'checker',
    defaultModel: 'opus',
    allowedModels: ['opus', 'sonnet', 'haiku'],
    writePolicy: 'scratch_and_screenshots',
    allowsLandingScript: false,
    allowsPushPrMerge: false,
    isSpawnable: true,
    summary: 'Verifies work independently; writes only in scratch and screenshot folders outside any repo.',
  },
  lander: {
    name: 'lander',
    defaultModel: 'haiku',
    allowedModels: ['haiku', 'sonnet', 'opus'],
    writePolicy: 'scratch_only',
    allowsLandingScript: true,
    allowsPushPrMerge: true,
    isSpawnable: true,
    summary: 'Lands verified work through the landing script only.',
  },
} as const

export const SPAWNABLE_ROLES: readonly RoleName[] = ['researcher', 'builder', 'checker', 'lander']

export function role_of(name: string | undefined): RoleSpec | undefined {
  if (typeof name !== 'string') return undefined
  const key = name.trim().toLowerCase() as RoleName
  return Object.prototype.hasOwnProperty.call(ROLE_TABLE, key) ? ROLE_TABLE[key] : undefined
}

export function is_fable_model(model: string | undefined): boolean {
  return typeof model === 'string' && /\bfable\b/i.test(model)
}

// Refuses disallowed agent spawns when enforcement is on:
// - Fable is never allowed for any subagent.
// - Non-role subagents are refused once the role files and lander exist on the machine.
export function spawn_refusal(subagentType: string | undefined, model: string | undefined, roleFilesPresent: boolean): string | undefined {
  if (is_fable_model(model)) {
    return `Refused: enforcement is on, and no subagent may run on Fable (requested "${model}").`
  }
  if (!roleFilesPresent) return undefined
  const role = role_of(subagentType)
  if (role === undefined || !role.isSpawnable) {
    return `Refused: enforcement is on, and only role agents (${SPAWNABLE_ROLES.join(', ')}) may be started (requested "${subagentType ?? ''}").`
  }
  return undefined
}

// ---------------------------------------------------------------- path helpers (pure POSIX)

function normalize_path(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '')
  return trimmed === '' ? '/' : trimmed
}

export function is_inside_dir(target: string, dir: string | undefined): boolean {
  if (dir === undefined || dir.trim() === '') return false
  const t = normalize_path(target)
  const d = normalize_path(dir)
  return t === d || t.startsWith(`${d}/`)
}

export function same_path(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined || a.trim() === '' || b.trim() === '') return false
  return normalize_path(a) === normalize_path(b)
}

export function parent_dir_of(path: string): string {
  const clean = normalize_path(path)
  const slash = clean.lastIndexOf('/')
  if (slash <= 0) return '/'
  return clean.slice(0, slash)
}

export function write_target_path(call: GuardedCall): string | undefined {
  const nested = typeof call.input === 'object' && call.input !== null ? (call.input as Record<string, unknown>) : undefined
  for (const source of [call, nested]) {
    if (source === undefined) continue
    for (const key of ['file_path', 'notebook_path', 'path']) {
      const value = source[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
  }
  return undefined
}

export function shell_command_of(call: GuardedCall): string | undefined {
  const nested = typeof call.input === 'object' && call.input !== null ? (call.input as Record<string, unknown>) : undefined
  for (const source of [call, nested]) {
    if (source === undefined) continue
    if (typeof source.command === 'string' && source.command.trim() !== '') return source.command
  }
  return undefined
}

// Extracts an explicit worktree path from a builder brief (e.g. ".../.claude/worktrees/my-task").
export function worktree_from_prompt(prompt: string): string | undefined {
  const match = prompt.match(/(\/[^\s"'`<>]+\/\.claude\/worktrees\/[A-Za-z0-9._-]+)/)
  return match?.[1]
}

// ---------------------------------------------------------------- rule delivery & task metadata (#29)

export const DELIVERED_RULES_HEADER = '## Rules for this run (delivered by the session manager)'

export function format_delivered_rules(rulesText: string): string {
  const trimmed = rulesText.trim()
  if (trimmed === '') return ''
  return `${DELIVERED_RULES_HEADER}\n\n${trimmed}`
}

// Reads the task id named on the first non-empty line of an agent's prompt (e.g. "Task: T.2.1" or "T.2.1: ...").
export function first_line_task_id(prompt: string): string | undefined {
  const firstLine = prompt
    .split('\n')
    .map(line => line.trim())
    .find(line => line !== '')
  if (firstLine === undefined) return undefined
  const match = firstLine.match(/^(?:task\s*[:#-]\s*)?([TD]\.\d+(?:\.\d+)*)\b/i)
  return match?.[1]?.toUpperCase()
}

// Parses `WORKTREE=<path>` from start-work.py stdout.
export function parse_start_work_output(stdout: string): { worktree?: string; branch?: string; base?: string; status?: string } {
  const out: { worktree?: string; branch?: string; base?: string; status?: string } = {}
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('WORKTREE=')) out.worktree = trimmed.slice('WORKTREE='.length).trim()
    else if (trimmed.startsWith('BRANCH=')) out.branch = trimmed.slice('BRANCH='.length).trim()
    else if (trimmed.startsWith('BASE=')) out.base = trimmed.slice('BASE='.length).trim()
    else if (trimmed.startsWith('STATUS=')) out.status = trimmed.slice('STATUS='.length).trim()
  }
  return out
}

// Walks from taskId up through ancestors to find the nearest configured repository.
export function task_repository(items: readonly { id: string; parent: string | null; repository?: string }[], taskId: string | undefined): string | undefined {
  let cursor = taskId
  const seen = new Set<string>()
  while (cursor !== undefined && cursor !== null && !seen.has(cursor)) {
    seen.add(cursor)
    const item = items.find(i => i.id === cursor)
    if (item === undefined) break
    if (typeof item.repository === 'string' && item.repository.trim() !== '') return item.repository.trim()
    cursor = item.parent ?? undefined
  }
  return undefined
}

// Walks from taskId up through ancestors to find the nearest non-empty ruleSections list.
export function task_rule_sections(items: readonly { id: string; parent: string | null; ruleSections?: string[] }[], taskId: string | undefined): string[] {
  let cursor = taskId
  const seen = new Set<string>()
  while (cursor !== undefined && cursor !== null && !seen.has(cursor)) {
    seen.add(cursor)
    const item = items.find(i => i.id === cursor)
    if (item === undefined) break
    if (Array.isArray(item.ruleSections) && item.ruleSections.length > 0) return item.ruleSections
    cursor = item.parent ?? undefined
  }
  return []
}

// Builds a safe git worktree slug from a task id and title (matches start-work.py SLUG_PATTERN).
export function worktree_slug(taskId: string, title: string): string {
  const cleanId = taskId.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  const cleanTitle = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  const slug = cleanTitle === '' ? cleanId : `${cleanId}-${cleanTitle}`
  return slug.replace(/^-+|-+$/g, '').slice(0, 63) || 'task'
}

// ---------------------------------------------------------------- write order (section 1)

export type WriteContext = {
  scratchDir?: string
  screenshotDirs?: readonly string[]
  isGitIgnored?: boolean
  targetGitTop?: string
  worktreeTop?: string
}

// Decides whether `role` may write `targetPath` in the exact 6-step order of docs/agent-architecture.md:
// 1. Inside the session scratch folder -> allowed for every agent.
// 2. Researcher and lander -> all other writes refused.
// 3. Checker -> allowed in a configured screenshot folder outside any repository; all other writes refused.
// 4. Builder -> git-ignored paths allowed (checked from the target's own folder).
// 5. Builder -> paths outside any repository (no git top level) allowed.
// 6. Builder -> paths whose git top level matches the builder's task worktree allowed; shared checkout or other worktrees refused.
export function judge_write_path(role: RoleSpec, targetPath: string, ctx: WriteContext): string | undefined {
  // 1. Scratch folder is allowed for every agent
  if (is_inside_dir(targetPath, ctx.scratchDir)) return undefined

  // 2. Researcher and lander change nothing outside scratch
  if (role.writePolicy === 'scratch_only') {
    return `Refused: ${role.name} may only write inside the session scratch folder (${targetPath}).`
  }

  // 3. Checker may also write in a screenshot folder outside any repository
  if (role.writePolicy === 'scratch_and_screenshots') {
    const inScreenshots = (ctx.screenshotDirs ?? []).some(dir => is_inside_dir(targetPath, dir))
    if (inScreenshots && ctx.targetGitTop === undefined) return undefined
    return `Refused: checker may only write in the session scratch folder or a screenshot folder outside any repository (${targetPath}).`
  }

  // Coordinator cannot write anywhere
  if (role.writePolicy === 'none') {
    return `Refused: ${role.name} may not write files (${targetPath}).`
  }

  // 4. Builder: git-ignored path allowed
  if (ctx.isGitIgnored === true) return undefined

  // 5. Builder: path outside any repository allowed
  if (ctx.targetGitTop === undefined) return undefined

  // 6. Builder: path inside its task worktree allowed; shared checkout or another worktree refused
  if (ctx.worktreeTop !== undefined && same_path(ctx.targetGitTop, ctx.worktreeTop)) return undefined
  return `Refused: builder may not edit tracked files in a shared checkout or another worktree (${targetPath}); work in its task worktree.`
}

// ---------------------------------------------------------------- shell command guards (section 1)

// Splits a shell command into top-level segments separated by &&, ||, ;, | or newline, ignoring quoted strings.
function command_segments(command: string): string[] {
  const segments: string[] = []
  let current = ''
  let quote: "'" | '"' | null = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (quote !== null) {
      current += ch
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        current += command[++i]!
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }
    if (ch === ';' || ch === '\n') {
      if (current.trim() !== '') segments.push(current.trim())
      current = ''
      continue
    }
    if ((ch === '&' && command[i + 1] === '&') || (ch === '|' && command[i + 1] === '|')) {
      if (current.trim() !== '') segments.push(current.trim())
      current = ''
      i += 1
      continue
    }
    if (ch === '|') {
      if (current.trim() !== '') segments.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim() !== '') segments.push(current.trim())
  return segments
}

const PUSH_PR_MERGE_RE = /^(?:(?:env\s+[\w=]+\s+)*)?(?:git\s+(?:-[A-Za-z]\s+\S+\s+)*push\b|gh\s+(?:pr\s+(?:create|merge)|release\s+create)\b)/
const LANDING_SCRIPT_RE = /^(?:(?:env\s+[\w=]+\s+)*)?(?:python3?\s+)?(?:\S*\/)?land\.py(?:\s|$)/
const BRANCH_MOVE_RE =
  /^(?:(?:env\s+[\w=]+\s+)*)?git\s+(?:-[A-Za-z]\s+\S+\s+)*(?:checkout\b|switch\b|merge\b|rebase\b|reset\b|cherry-pick\b|pull\b|branch\s+(?:-[fFmMdD]|--move|--delete|--force)\b)/

export function is_push_pr_merge_command(command: string): boolean {
  return command_segments(command).some(seg => PUSH_PR_MERGE_RE.test(seg))
}

export function is_landing_script_command(command: string): boolean {
  const segs = command_segments(command)
  return segs.length > 0 && segs.every(seg => LANDING_SCRIPT_RE.test(seg) || /^cd\s+/.test(seg))
}

export function is_branch_move_command(command: string): boolean {
  return command_segments(command).some(seg => BRANCH_MOVE_RE.test(seg))
}

export function judge_shell_command(
  role: RoleSpec,
  command: string,
  inSharedCheckout: boolean,
  landingScriptAvailable: boolean,
): string | undefined {
  if (is_push_pr_merge_command(command)) {
    if (!landingScriptAvailable) return undefined
    if (role.allowsLandingScript && is_landing_script_command(command)) return undefined
    return `Refused: ${role.name} may not run push, pull-request, or merge commands; hand landing to the lander role through land.py.`
  }
  if (inSharedCheckout && is_branch_move_command(command)) {
    if (role.allowsLandingScript && is_landing_script_command(command)) return undefined
    return `Refused: ${role.name} may not move branches in a shared checkout; work in a task worktree or hand landing to the lander role.`
  }
  return undefined
}
