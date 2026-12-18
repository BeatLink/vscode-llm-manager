// The plugin's debug log (core/debug.ts): each line goes to Claude Code's debug log (`claude --debug`)
// and to ~/.claude/plugins/logs/vscode-llm-manager/<session>.log, written at most every
// DEBUG_FLUSH_MS with the last DEBUG_LINES lines.

import type { EngineInterface } from 'claude-code'

import { DEBUG_FLUSH_MS, debug_add, debug_line, debug_path } from '../core/debug.ts'
import type { DebugLog } from '../core/debug.ts'

const log: DebugLog = { lines: [] }
let file: string | undefined
let due = false
let wroteAt = 0

export function dbg($: EngineInterface, area: string, text: string): void {
  const line = debug_line(Date.now(), area, text)
  debug_add(log, line)
  try {
    $.ui.log(`vscode-llm-manager ${line}`, { to: 'debug' })
  } catch {
    // a log line never stops the work it describes
  }
  // written now when the last write is old enough, else by a timer; a refused timer leaves the lines
  // for the next write
  const now = Date.now()
  if (now - wroteAt >= DEBUG_FLUSH_MS) {
    void flush($)
    return
  }
  if (due) return
  due = true
  try {
    $.clock.after(DEBUG_FLUSH_MS, () => void flush($))
  } catch {
    due = false
  }
}

async function flush($: EngineInterface): Promise<void> {
  due = false
  wroteAt = Date.now()
  try {
    if (file === undefined) {
      const home = (await $.process.run(['sh', '-c', 'printf %s "$HOME"'])).stdout
      if (home === '') return
      file = debug_path(home, await $.session.id().catch(() => ''))
    }
    await $.fs.write(file, `${log.lines.join('\n')}\n`)
  } catch {
    // unwritable: the lines stay in memory and in the debug log
  }
}

export function debug_file(): string | undefined {
  return file
}
