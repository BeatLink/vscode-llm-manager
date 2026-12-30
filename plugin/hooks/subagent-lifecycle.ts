// In-memory subagent lifecycle tracking per session:
// - seals completed subagent IDs (on SubagentHandback and agent.report) so SendMessage/resume is hard-refused
// - enforces the per-run tool-call budget (MAX_SUBAGENT_TOOL_CALLS)
// - tracks consecutive checker failures per task for the 2-round build↔check circuit breaker

import type { ActiveSubagent, SealedSubagent, TokenUsage } from '../core/subagents.ts'
import {
  MAX_CHECK_FAIL_ROUNDS,
  MAX_SUBAGENT_TOOL_CALLS,
  budget_refusal_text,
  oie_tokens,
  sealed_refusal_text,
  send_message_target,
} from '../core/subagents.ts'

type CheckFailRecord = { count: number; noteIds: string[] }

type SessionBucket = {
  active: Map<string, ActiveSubagent>
  sealed: Map<string, SealedSubagent>
  checkFails: Map<string, CheckFailRecord>
  sessionRawTokens: number
  sessionOieTokens: number
}

const sessions = new Map<string, SessionBucket>()

function bucket_of(sessionId: string): SessionBucket {
  const key = sessionId || 'default'
  let bucket = sessions.get(key)
  if (bucket === undefined) {
    bucket = { active: new Map(), sealed: new Map(), checkFails: new Map(), sessionRawTokens: 0, sessionOieTokens: 0 }
    sessions.set(key, bucket)
  }
  return bucket
}

export function clear_session_subagents(sessionId: string): void {
  sessions.delete(sessionId || 'default')
}

export function register_subagent(sessionId: string, run: ActiveSubagent): void {
  const bucket = bucket_of(sessionId)
  bucket.sealed.delete(run.agentId)
  bucket.active.set(run.agentId, run)
}

export function active_subagent(sessionId: string, agentId: string): ActiveSubagent | undefined {
  return bucket_of(sessionId).active.get(agentId)
}

export function seal_subagent(sessionId: string, agentId: string, now: number, fallbackRole = 'subagent', fallbackTaskId?: string): SealedSubagent {
  const bucket = bucket_of(sessionId)
  const run = bucket.active.get(agentId)
  bucket.active.delete(agentId)
  const existing = bucket.sealed.get(agentId)
  if (existing !== undefined) return existing
  const sealed: SealedSubagent = {
    role: run?.role ?? fallbackRole,
    model: run?.model,
    taskId: run?.taskId ?? fallbackTaskId,
    noteUid: run?.noteUid,
    toolCalls: run?.toolCalls ?? 0,
    endedAt: now,
  }
  bucket.sealed.set(agentId, sealed)
  return sealed
}

export function sealed_info(sessionId: string, agentId: string): SealedSubagent | undefined {
  return bucket_of(sessionId).sealed.get(agentId)
}

export function check_send_message(sessionId: string, call: Record<string, unknown>): string | undefined {
  const target = send_message_target(call)
  if (target === undefined) return undefined
  const sealed = bucket_of(sessionId).sealed.get(target)
  return sealed === undefined ? undefined : sealed_refusal_text(target, sealed)
}

export function check_resume(sessionId: string, resumeId: string | undefined): string | undefined {
  if (resumeId === undefined || resumeId === '') return undefined
  const sealed = bucket_of(sessionId).sealed.get(resumeId)
  return sealed === undefined ? undefined : sealed_refusal_text(resumeId, sealed)
}

export function count_subagent_tool_call(sessionId: string, agentId: string, tool: string): string | undefined {
  if (tool === 'SubagentHandback') return undefined
  const run = bucket_of(sessionId).active.get(agentId)
  if (run === undefined) return undefined
  run.toolCalls += 1
  if (run.toolCalls > MAX_SUBAGENT_TOOL_CALLS) {
    return budget_refusal_text(agentId, run.toolCalls, MAX_SUBAGENT_TOOL_CALLS)
  }
  return undefined
}

export function record_subagent_tokens(sessionId: string, model: string, usage?: TokenUsage, fallbackRawTokens?: number): { raw: number; oie: number } {
  const bucket = bucket_of(sessionId)
  const computed = usage !== undefined ? oie_tokens(model, usage) : { raw: Math.max(0, fallbackRawTokens ?? 0), oie: 0 }
  bucket.sessionRawTokens += computed.raw
  bucket.sessionOieTokens += computed.oie
  return computed
}

export function record_checker_outcome(sessionId: string, taskId: string, verdict: 'pass' | 'fail' | 'unknown', noteId?: string): { tripped: boolean; count: number; noteIds: string[] } {
  const bucket = bucket_of(sessionId)
  if (verdict === 'pass') {
    bucket.checkFails.delete(taskId)
    return { tripped: false, count: 0, noteIds: [] }
  }
  if (verdict !== 'fail') return { tripped: false, count: 0, noteIds: [] }
  const current = bucket.checkFails.get(taskId) ?? { count: 0, noteIds: [] }
  current.count += 1
  if (noteId !== undefined && noteId !== '') current.noteIds.push(noteId)
  bucket.checkFails.set(taskId, current)
  return { tripped: current.count >= MAX_CHECK_FAIL_ROUNDS, count: current.count, noteIds: [...current.noteIds] }
}

export function session_token_totals(sessionId: string): { raw: number; oie: number } {
  const bucket = bucket_of(sessionId)
  return { raw: bucket.sessionRawTokens, oie: bucket.sessionOieTokens }
}
