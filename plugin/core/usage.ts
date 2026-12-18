export const USAGE_OPTIONS = ['Reduce token usage', 'Halt and resume at reset', 'Stop and wait for instructions']
// Where the host switches MCP servers, a usage question also offers switching them all off (and
// compacting, so their tools leave the context) on top of working leaner
export const USAGE_MCP_OFF = 'Switch off MCP servers and reduce token usage'
export function usage_options(mcp: boolean): string[] {
  return mcp ? [...USAGE_OPTIONS, USAGE_MCP_OFF] : USAGE_OPTIONS
}

export const RESET_OPTIONS = ['Resume where it stopped', 'Wait for my instructions']

export const LEAN_MODE_INSTRUCTION =
  'Work leaner from here: shorter replies, fewer and narrower tool calls and reads, no subagents or wide searches, and finish the current task before starting another.'

export const RESUME_PROMPT =
  'The pause is over (the usage limit has reset, or the time the person set has come). Resume the work in the conversation pane where it stopped.'

export function pause_prompt(resumeAtMs: number): string {
  const timeLabel = new Date(resumeAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return `Finish only the step in progress, leave its state committed or noted in the pane, and stop; the pane will resume this conversation at ${timeLabel}.`
}

export const ANSWERS = 'usage-answers'
export const FOLLOW_MS = 30_000

// Which Ask-at threshold a window is held to: the weekly windows share one, the rest use the session's
export function threshold_kind(kind: string): 'session' | 'weekly' {
  return kind.startsWith('seven_day') ? 'weekly' : 'session'
}

export function usage_label(kind: string): string {
  if (kind === 'five_hour') return 'Session'
  if (kind === 'seven_day') return 'Weekly'
  if (kind === 'spend_limit') return 'Spend limit'

  const model = kind.match(/^seven_day_(\w+)$/)?.[1]
  if (model !== undefined) return `Weekly ${model[0]?.toUpperCase() ?? ''}${model.slice(1)}`

  return kind.replace(/_/g, ' ')
}

// session first, then weekly, then the per-model and other windows
export function usage_order(kind: string): number {
  return kind === 'five_hour' ? 0 : kind === 'seven_day' ? 1 : 2
}

export function until(resetsAt: string | undefined, now: number): string {
  const at = resetsAt === undefined ? NaN : Date.parse(resetsAt)

  if (Number.isNaN(at)) return ''

  const minutes = Math.max(0, Math.round((at - now) / 60_000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)

  return days > 0 ? `resets in ${days}d ${hours}h` : hours > 0 ? `resets in ${hours}h ${minutes % 60}m` : `resets in ${minutes}m`
}

// Lean mode reaches the model as a message in the conversation, not the system prompt: a plugin
// seated ahead of this one can send prompt.compose past its hook
export function lean_message(on: boolean): string {
  return on
    ? `The person turned Lean mode ON in the conversation pane. ${LEAN_MODE_INSTRUCTION} This holds until they turn it off.`
    : 'The person turned Lean mode OFF in the conversation pane: work as usual again.'
}

// After a compaction the summary may drop that message, so it is said again while Lean mode is on
export const LEAN_MODE_REMINDER = `Lean mode is still ON in the conversation pane. ${LEAN_MODE_INSTRUCTION}`
