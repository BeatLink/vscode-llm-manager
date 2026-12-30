// Disposable one-shot subagent lifecycle, cumulative + OIE token accounting, automatic run notes,
// and per-run / 2-round build↔check circuit breakers. Pure: no engine, Node or DOM imports.

import type { AddOp, Item } from './types.ts'

export const MAX_SUBAGENT_TOOL_CALLS = 45
export const SOFT_SUBAGENT_TOOL_CALLS = 35
export const MAX_CHECK_FAIL_ROUNDS = 2

export type TokenUsage = {
  input?: number
  cacheCreate5m?: number
  cacheCreate1h?: number
  cacheCreate?: number
  cacheRead?: number
  output?: number
}

export type SealedSubagent = {
  role: string
  model?: string
  taskId?: string
  noteUid?: number
  toolCalls?: number
  endedAt: number
}

export type ActiveSubagent = {
  agentId: string
  role: string
  model: string
  taskId?: string
  noteUid?: number
  worktreeTop?: string
  startedAt: number
  toolCalls: number
  rawTokens: number
  oieTokens: number
}

export type CheckerVerdict = 'pass' | 'fail' | 'unknown'

// ---------------------------------------------------------------- OIE & token formatting

export function model_scale(model: string): number {
  const lower = model.toLowerCase()
  if (lower.includes('haiku')) return 0.2
  if (lower.includes('sonnet')) return 0.6
  return 1.0
}

export function oie_tokens(model: string, usage: TokenUsage): { raw: number; oie: number } {
  const input = Math.max(0, usage.input ?? 0)
  const cc5 = Math.max(0, usage.cacheCreate5m ?? (usage.cacheCreate1h === undefined ? (usage.cacheCreate ?? 0) : 0))
  const cc1h = Math.max(0, usage.cacheCreate1h ?? 0)
  const cacheRead = Math.max(0, usage.cacheRead ?? 0)
  const output = Math.max(0, usage.output ?? 0)
  const raw = input + cc5 + cc1h + cacheRead + output
  const oie = Math.round(model_scale(model) * (input + 1.25 * cc5 + 2.0 * cc1h + 0.1 * cacheRead + 5.0 * output))
  return { raw, oie }
}

export function format_tokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  if (count >= 1_000) return `${Math.round(count / 1_000)}k`
  return String(count)
}

export function short_model(model: string): string {
  const lower = model.toLowerCase()
  if (lower.includes('opus')) return 'Opus'
  if (lower.includes('sonnet')) return 'Sonnet'
  if (lower.includes('haiku')) return 'Haiku'
  if (lower.includes('fable')) return 'Fable'
  return model || 'unknown'
}

// ---------------------------------------------------------------- parsing prompts, reports & tool args

const TASK_ID_LINE = /\b(T(?:\.\d+)+)\b/

export function task_id_from_prompt(prompt: string): string | undefined {
  const lines = prompt
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('[Conversation pane]'))
  for (const line of lines.slice(0, 6)) {
    const matched = line.match(TASK_ID_LINE)
    if (matched !== null) return matched[1]
  }
  return undefined
}

export function send_message_target(call: Record<string, unknown>): string | undefined {
  // Never read top-level `agentId` — on a `tool.call` event that field is the *caller's* subagent id.
  for (const key of ['to', 'recipient', 'target', 'agent_id']) {
    const value = call[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  if (typeof call.input === 'object' && call.input !== null) {
    const input = call.input as Record<string, unknown>
    for (const key of ['to', 'recipient', 'target', 'agent_id', 'agentId']) {
      const value = input[key]
      if (typeof value === 'string' && value.trim() !== '') return value.trim()
    }
  }
  return undefined
}

export function checker_verdict(report: string): CheckerVerdict {
  const text = report.trim()
  if (text === '') return 'unknown'
  const lower = text.toLowerCase()
  if (/\b(?:verdict\s*[:\-]\s*(?:fail|not ready|do not land|blocked)|blocking findings|must-fix|not ready to land)\b/.test(lower)) return 'fail'
  if (/\b(?:verdict\s*[:\-]\s*(?:pass|yes|ready|may land|clean)|all checks passed|passed with no findings)\b/.test(lower)) return 'pass'
  // numbered findings section with non-empty items indicates fail
  const findings = text.match(/(?:^|\n)(?:#+\s*|\*\*)?findings(?:\*\*)?\s*:?\s*\n([\s\S]{1,400})/i)
  if (findings !== null) {
    const body = findings[1]!.trim().toLowerCase()
    if (/^(?:none|no findings|0\b|clean\b)/.test(body)) return 'pass'
    if (/^\s*1[.)]\s+\S/.test(findings[1]!)) return 'fail'
  }
  return 'unknown'
}

export function extract_out_of_scope(report: string): string | undefined {
  const matched = report.match(/(?:^|\n)(?:#+\s*|\*\*|-\s*\*\*)?out-of-scope discoveries(?:\*\*)?\s*:?\s*\n?([\s\S]*?)(?=\n(?:#+\s|\*\*[A-Z]|-\s*\*\*[A-Z])|$)/i)
  if (matched === null) return undefined
  const body = matched[1]!.trim()
  if (body === '' || /^none\.?$/i.test(body)) return undefined
  return body
}

// ---------------------------------------------------------------- run notes & refusal texts

export function run_note_title(role: string, model: string, state: string, rawTokens = 0, oieTokens = 0): string {
  const parts = [role || 'agent', short_model(model), state]
  if (rawTokens > 0) parts.push(oieTokens > 0 ? `${format_tokens(rawTokens)} (${format_tokens(oieTokens)} OIE)` : format_tokens(rawTokens))
  return parts.join(' · ')
}

export function run_note_body(role: string, model: string, status: string, report: string, toolCalls: number, rawTokens: number, oieTokens: number): string {
  const stats = [
    `Role: ${role || 'agent'}`,
    `Model: ${model || 'unknown'}`,
    `Status: ${status}`,
    `Tool calls: ${toolCalls}`,
    ...(rawTokens > 0 ? [`Tokens: ${rawTokens.toLocaleString()} raw (${oieTokens.toLocaleString()} OIE)`] : []),
  ].join(' | ')
  const clean = report.trim()
  return clean === '' ? stats : `${stats}\n\n${clean}`
}

export function sealed_refusal_text(agentId: string, sealed: SealedSubagent): string {
  const taskPart = sealed.taskId !== undefined ? ` on ${sealed.taskId}` : ''
  return `Refused: subagent ${agentId} (${sealed.role}${taskPart}) already finished and is sealed. Subagents are strictly disposable one-shot runs (5-minute prompt cache); start a fresh Agent pointing at the task id, worktree and pane note.`
}

export function budget_refusal_text(agentId: string, toolCalls: number, maxCalls: number = MAX_SUBAGENT_TOOL_CALLS): string {
  return `Refused: subagent ${agentId} reached the ${maxCalls}-tool-call budget (${toolCalls} calls). Call SubagentHandback now with your current commit, evidence and remaining work so a fresh run can continue cleanly.`
}

export function builder_blocked_text(taskId: string, decisionId: string): string {
  return `Refused: ${taskId} hit the ${MAX_CHECK_FAIL_ROUNDS}-round build↔check circuit breaker (${decisionId} is waiting on the owner). Wait for the owner's decision before starting another builder run.`
}

export function circuit_breaker_decision(taskId: string, rounds: number, noteIds: readonly string[]): AddOp {
  const refs = noteIds.length > 0 ? ` See checker run notes: ${noteIds.join(', ')}.` : ''
  return {
    op: 'add',
    parent: taskId,
    kind: 'decision',
    status: 'waiting',
    title: `Circuit breaker: ${taskId} failed ${rounds} check rounds`,
    options: ['Grant 1 more fix round with guidance', 'Override and land as-is', 'Split or drop this task'],
    explanation: `Task ${taskId} failed ${rounds} consecutive checker rounds, tripping the ${MAX_CHECK_FAIL_ROUNDS}-round ping-pong circuit breaker to prevent runaway token burn.${refs}\n\nChoose how to proceed: grant one more targeted fix round with guidance, override the gate and land, or split/drop the task.`,
  }
}

export function has_open_circuit_breaker(items: readonly Item[], taskId: string): Item | undefined {
  return items.find(i => i.kind === 'decision' && i.parent === taskId && i.status === 'waiting' && i.title.startsWith(`Circuit breaker: ${taskId} `))
}
