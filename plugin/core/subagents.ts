// The note a subagent's run leaves under its task: the agent's type and model, its status, its tokens and its report.
// Pure: no engine, Node or DOM imports.

export type TokenUsage = {
  input?: number
  cacheCreate5m?: number
  cacheCreate1h?: number
  cacheCreate?: number
  cacheRead?: number
  output?: number
}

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

// ---------------------------------------------------------------- the task a prompt names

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

// ---------------------------------------------------------------- run notes

export function run_note_title(type: string, model: string, state: string, rawTokens = 0, oieTokens = 0): string {
  const parts = [type || 'agent', short_model(model), state]
  if (rawTokens > 0) parts.push(oieTokens > 0 ? `${format_tokens(rawTokens)} (${format_tokens(oieTokens)} OIE)` : format_tokens(rawTokens))
  return parts.join(' · ')
}

export function run_note_body(type: string, model: string, status: string, report: string, rawTokens = 0, oieTokens = 0): string {
  const stats = [
    `Agent: ${type || 'agent'}`,
    `Model: ${model || 'unknown'}`,
    `Status: ${status}`,
    ...(rawTokens > 0 ? [`Tokens: ${rawTokens.toLocaleString()} raw (${oieTokens.toLocaleString()} OIE)`] : []),
  ].join(' | ')
  const clean = report.trim()
  return clean === '' ? stats : `${stats}\n\n${clean}`
}
