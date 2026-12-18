// The plugin's debug log: the last lines of what it did (watch polls, settles, pushes to the VS Code
// view, saves, the link, the view's clicks), kept in memory and written to a file per session, so a
// stall can be read after the fact. Pure: no engine, Node or DOM imports.

export const DEBUG_LINES = 2000
// how long after a line the file is written; a burst of lines goes as one write
export const DEBUG_FLUSH_MS = 2_000

export type DebugLog = { lines: string[] }

export function debug_line(at: number, area: string, text: string): string {
  return `${new Date(at).toISOString()} ${area.padEnd(6)} ${text.replace(/\s*\n\s*/g, ' ⏎ ')}`
}

// Adds a line, keeping the last `max`
export function debug_add(log: DebugLog, line: string, max = DEBUG_LINES): void {
  log.lines.push(line)
  if (log.lines.length > max) log.lines.splice(0, log.lines.length - max)
}

// The session's log file: ~/.claude/plugins/logs/vscode-llm-manager/<session>.log
export function debug_path(home: string, session: string): string {
  return `${home}/.claude/plugins/logs/vscode-llm-manager/${session === '' ? 'session' : session}.log`
}

// A watch's last check, as the pane shows it on the watched item
export type WatchCheck = { at: number; error?: string }

export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 90) return `${s} s ago`
  const m = Math.round(s / 60)
  return m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`
}

export function check_label(check: WatchCheck | undefined, now: number): string {
  if (check === undefined) return 'not checked yet'
  return check.error === undefined ? `checked ${ago(now - check.at)}` : `check failed ${ago(now - check.at)}: ${check.error}`
}

// Whether the poll looks stopped: no tick for two periods
export function poll_stalled(lastTick: number, now: number, period: number): boolean {
  return now - lastTick > 2 * period
}
