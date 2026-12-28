// What enforcement refuses, and how a guard counts its own errors. Pure: no engine, Node or DOM imports.
// hooks/enforcement.ts runs the guards.

import type { Unlock } from './types.ts'

// ---------------------------------------------------------------- the setting

export const ENFORCEMENT_KEY = 'vscode-llm-manager.enforcement'

// What a view shows of it; absent from a host that enforces nothing
export type EnforcementPane = {
  is_on: boolean
  // since when the main session is unlocked, in milliseconds
  unlocked_at?: number
  // the guards that are switched off
  guards_off: GuardOff[]
}

export type GuardOff = Pick<Guard, 'name' | 'stops'>

// ---------------------------------------------------------------- a guard

// A tool call as a guard reads it: the tool's name with its arguments beside it, and the agent it runs in
export type GuardedCall = { tool: string; agentId?: string; [argument: string]: unknown }

export type Guard = {
  name: string
  // what goes through once the guard is switched off
  stops: string
  // whether the owner's unlock lifts it
  is_lifted_by_unlock: boolean
  // whether the call is any of its business; raised_by is the plugin that made the call, or engine
  concerns: (call: GuardedCall, raised_by: string) => boolean
  // why the call is refused, or undefined to let it through
  judge: (call: GuardedCall) => string | undefined | Promise<string | undefined>
}

// This many errors of its own in a row switch a guard off
export const MOST_FAILURES = 3

export function is_switched_off(failures: number): boolean {
  return failures >= MOST_FAILURES
}

// ---------------------------------------------------------------- tools that edit or run commands

export const EDIT_TOOLS = ['Edit', 'Write', 'NotebookEdit'] as const
export const SHELL_TOOLS = ['Bash', 'Monitor'] as const
// Not among the tools of every system, so the declarations do not always list it
export const POWERSHELL = /^PowerShell$/
// The MCP tools worth a look, by the tool's own name after the server's; work_of() decides
export const MCP_WORK = /^mcp__.+?__.*(?:bash|shell|zsh|terminal|command|exec|run|eval|process|edit|write|patch|file|director|folder|notebook|cell|symbol|replace|(?<![a-z])s?sh(?![a-z]))/i

const READING_WORDS = new Set(['get', 'list', 'read', 'search', 'find', 'show', 'view', 'describe', 'fetch', 'check', 'wait'])
const SHELL_WORDS = new Set(['bash', 'sh', 'shell', 'zsh', 'powershell', 'terminal', 'command', 'commands', 'exec'])
const RUNNING_WORDS = new Set(['run', 'execute', 'eval', 'start', 'spawn', 'interact'])
const PROGRAM_WORDS = new Set(['code', 'script', 'python', 'node', 'process', 'program', 'cell', 'container'])
const EDITING_WORDS = new Set(['write', 'edit', 'create', 'update', 'delete', 'remove', 'move', 'rename', 'copy', 'append', 'insert', 'replace', 'modify', 'save', 'overwrite', 'push', 'apply', 'patch'])
const FILE_WORDS = new Set(['file', 'files', 'directory', 'folder', 'notebook', 'cell', 'patch', 'symbol'])
// What a replacement works on when no file is named
const TEXT_WORDS = new Set(['str', 'string', 'text', 'regex', 'content', 'lines'])
// The words that say enough when they are the whole name
const WHOLE_NAMES: Record<string, RefusedWork> = { run: 'shell', execute: 'shell', eval: 'shell', ssh: 'shell', write: 'edit', edit: 'edit', patch: 'edit', replace: 'edit' }

function words_of(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(word => word !== '')
}

function work_in(words: readonly string[]): RefusedWork | undefined {
  const [first = ''] = words
  const has = (set: ReadonlySet<string>) => words.some(word => set.has(word))
  if (words.length === 1 && WHOLE_NAMES[first] !== undefined) return WHOLE_NAMES[first]
  if (READING_WORDS.has(first)) return undefined
  const runs_program = words.some((word, i) => RUNNING_WORDS.has(word) && (i === 0 ? has(PROGRAM_WORDS) : PROGRAM_WORDS.has(words[i + 1] ?? '')))
  // a tool for the keys of ssh opens no shell
  const opens_ssh = words.includes('ssh') && !words.includes('key') && !words.includes('keys')
  if (has(SHELL_WORDS) || opens_ssh || runs_program) return 'shell'
  if ((has(EDITING_WORDS) && has(FILE_WORDS)) || (words.includes('replace') && has(TEXT_WORDS))) return 'edit'
  return undefined
}

// An MCP server says nothing a plugin can read about what its tool does, so the tool's name decides, each part of it
// that an "and" joins
function mcp_work_of(tool: string): RefusedWork | undefined {
  if (!MCP_WORK.test(tool)) return undefined
  const parts = tool.replace(/^mcp__.+?__/, '').split(/[_-]and[_-]|And(?=[A-Z])/)
  return parts.map(part => work_in(words_of(part))).find(work => work !== undefined)
}

export type RefusedWork = 'edit' | 'shell'

// Whether a call edits files or runs a command
export function work_of(call: GuardedCall): RefusedWork | undefined {
  if ((EDIT_TOOLS as readonly string[]).includes(call.tool)) return 'edit'
  // a watch on a web socket runs no command
  if (call.tool === 'Monitor' && call.command === undefined) return undefined
  if ((SHELL_TOOLS as readonly string[]).includes(call.tool) || POWERSHELL.test(call.tool)) return 'shell'
  return call.tool.startsWith('mcp__') ? mcp_work_of(call.tool) : undefined
}

// ---------------------------------------------------------------- the main session's guard

const REFUSED: Record<RefusedWork, string> = {
  edit: 'Refused: enforcement is on, and the main session edits no files. Hand this to an agent in the builder role.',
  shell:
    'Refused: enforcement is on, and the main session runs no commands. Hand this to an agent: a builder for a change, a researcher to look something up, a checker to test.',
}

export const MAIN_SESSION_GUARD: Guard = {
  name: 'main session',
  stops: "the main session's edit and shell calls",
  is_lifted_by_unlock: true,
  concerns: (call, raised_by) => call.agentId === undefined && raised_by === 'engine' && work_of(call) !== undefined,
  judge: call => REFUSED[work_of(call) ?? 'shell'],
}

// ---------------------------------------------------------------- what is said

export function guard_error_text(guard: Guard, reason: string): string {
  return `Refused: the guard "${guard.name}" failed with an error of its own (${reason}), so nobody judged this call.`
}

export function guard_failed_notice(guard: Guard, reason: string, failures: number): string {
  if (is_switched_off(failures)) return `The guard "${guard.name}" failed ${failures} times in a row and is switched off for this session. It no longer stops ${guard.stops}. Last error: ${reason}`
  return `The guard "${guard.name}" failed and refused a call: ${reason}. After ${MOST_FAILURES} failures in a row it is switched off (now ${failures}).`
}

export function guard_off_text({ name, stops }: GuardOff): string {
  return `The guard "${name}" failed ${MOST_FAILURES} times in a row and is switched off for this session: ${stops} go through. Turn enforcement off and on again to put it back to work.`
}

export const UNLOCKED_MESSAGE = 'The person unlocked this session: until it ends, enforcement no longer refuses its own edit and shell calls.'

export function switched_message(is_on: boolean): string {
  return is_on
    ? "The person turned enforcement on: the main session's edit and shell calls are refused from the next call. Hand such work to agents."
    : "The person turned enforcement off: the main session's edit and shell calls go through again."
}

const ENFORCED_LABEL = "Enforcement is on: this session's own edit and shell calls are refused."

// The day is said when it is not today
export function time_text(at: number, now: number): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return date.toDateString() === new Date(now).toDateString() ? time : `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`
}

function unlocked_label(at: number, now: number): string {
  return `Unlocked since ${time_text(at, now)}: this session's own edit and shell calls go through until it ends.`
}

function is_main_guard_off(enforcement: EnforcementPane): boolean {
  return enforcement.guards_off.some(guard => guard.name === MAIN_SESSION_GUARD.name)
}

// How a session stands, a line each; every view and the command say this
export type EnforcementLine = { kind: 'off' | 'refusing' | 'unlocked' | 'guard_off'; text: string }

export function enforcement_lines(enforcement: EnforcementPane, now: number): EnforcementLine[] {
  const { is_on, unlocked_at, guards_off } = enforcement
  if (!is_on) return [{ kind: 'off', text: 'Enforcement is off.' }]
  const lines: EnforcementLine[] = guards_off.map(guard => ({ kind: 'guard_off', text: guard_off_text(guard) }))
  if (unlocked_at !== undefined) return [{ kind: 'unlocked', text: unlocked_label(unlocked_at, now) }, ...lines]
  return is_main_guard_off(enforcement) ? lines : [{ kind: 'refusing', text: ENFORCED_LABEL }, ...lines]
}

// Whether there is a refusal that an unlock would lift
export function can_unlock(enforcement: EnforcementPane): boolean {
  return enforcement.is_on && enforcement.unlocked_at === undefined && !is_main_guard_off(enforcement)
}

// Each recorded unlock, the last one first; empty without any
export function unlocks_text(unlocks: readonly Unlock[], now: number): string {
  return [...unlocks]
    .reverse()
    .map(unlock => time_text(unlock.at, now))
    .join(', ')
}

export const COMMAND_USE = '/enforcement on or off sets it for this machine; /enforcement unlock lets this session edit and run commands until it ends.'
export const NOT_THE_PERSON = 'Not done: only the person can do this, by typing it, or with a press in the conversation pane.'
export const NOTHING_TO_UNLOCK = 'Enforcement is off, so there is nothing to unlock.'
export const OTHER_WAYS_OUT = 'It can also be set in /config, or by hand as "enforcement" under pluginConfigs in the settings file.'

export function unreadable_setting_text(is_on: boolean): string {
  return `The enforcement setting could not be read. Until it can be, this session goes on as it was: enforcement ${is_on ? 'on' : 'off'}.`
}

// The settings menu's rows are named without regard to case
export function names_enforcement(args: string): boolean {
  return /enforcement/i.test(args)
}

// ---------------------------------------------------------------- the owner's own typing

// What the engine says of where a command or a change of a setting came from
export type TypedFrom = { kind: string }

// The engine stamps composer on the person's own Enter. In VS Code the editor hands their typing over as the SDK's
// host does; no message from the model or from another session is stamped with either.
export function is_typed_by_person(from: TypedFrom | undefined, surfaces: readonly string[]): boolean {
  return from?.kind === 'composer' || (from?.kind === 'sdk' && surfaces.includes('vscode'))
}
