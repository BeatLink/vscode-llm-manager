// Enforcement in a session (core/guards.ts has the rules): the setting, the owner's unlock, and the one place that runs
// a guard, refuses when it fails, counts its failures and switches it off.
//
// The unlock in force is held in memory only. The pane's file keeps when each one was made, and nothing written there
// unlocks a session.

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { ENFORCEMENT_KEY, NOTHING_TO_UNLOCK, NOT_THE_PERSON, OTHER_WAYS_OUT, UNLOCKED_MESSAGE, guard_error_text, guard_failed_notice, is_switched_off, is_typed_by_person, names_enforcement, switched_message, unreadable_setting_text } from '../core/guards.ts'
import type { EnforcementPane, Guard, GuardedCall, TypedFrom } from '../core/guards.ts'
import type { Unlock } from '../core/types.ts'
import { dbg } from './debug.ts'

// the setting as last read here, for what is drawn
const enforced = atom({ plugin: 'vscode-llm-manager', key: 'enforced' } as const, false)
const unlocked = atom({ plugin: 'vscode-llm-manager', key: 'unlocked' } as const, { session: '', at: 0 })
const unlocks = atom({ plugin: 'vscode-llm-manager', key: 'unlocks' } as const, [] as Unlock[])
// how often each guard failed in a row
const guardFailures = atom({ plugin: 'vscode-llm-manager', key: 'guardFailures' } as const, {} as Record<string, number>)
export const ENFORCEMENT_UNSAVED = ['enforced', 'unlocked', 'guardFailures']

const OWN = 'vscode-llm-manager'

function reason_of(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// ---------------------------------------------------------------- the setting

// The setting as last known. A load starts with what Claude Code hands the plugin from the settings, off when nothing was
// ever set, so a session whose settings can never be read behaves as the settings said when the plugin was loaded.
let lastEnforced = false
let isUnreadableTold = false

export function load_enforcement(options: Readonly<Record<string, unknown>>): void {
  lastEnforced = options.enforcement === true
}

export function is_enforcement_on(): boolean {
  return lastEnforced
}

// How long one answer is waited for, so a call never hangs on the settings
const ANSWER_WAIT_MS = 2_000

// The answer, or undefined when it takes too long
export async function in_time<T>($: EngineInterface, answer: Promise<T>): Promise<T | undefined> {
  const wait = new AbortController()
  // without a clock only the answer itself ends the wait
  const over = $.clock.sleep(ANSWER_WAIT_MS, { signal: wait.signal }).then(
    () => undefined,
    () => new Promise<undefined>(() => undefined),
  )
  try {
    return await Promise.race([answer, over])
  } finally {
    wait.abort()
  }
}

// Asked anew each time, so a change made in another window or by hand counts from the next call. What cannot be read
// leaves the last known value as it is, and is told once until it can be read again.
async function read_setting($: EngineInterface): Promise<void> {
  const rows = await in_time($, $.config.list()).catch(() => undefined)
  const row = rows?.find(setting => setting.key === ENFORCEMENT_KEY)
  if (row !== undefined) {
    isUnreadableTold = false
    lastEnforced = row.value === true
    return
  }
  if (isUnreadableTold) return
  isUnreadableTold = true
  const text = unreadable_setting_text(lastEnforced)
  dbg($, 'guard', text)
  $.ui.toast(text, { timeoutMs: 30_000 })
}

// Reads the setting for the guards and the views, which draw again only when it changed
export async function refresh_enforcement($: EngineInterface): Promise<void> {
  await read_setting($)
  await show_setting($)
}

async function show_setting($: EngineInterface): Promise<void> {
  // a guard that was switched off is back once enforcement is turned on again
  if (!lastEnforced) await forget_failures($)
  if ((await read($, enforced)) !== lastEnforced) await update($, enforced, () => lastEnforced)
}

// The person changed the setting in this session
export async function setting_changed($: EngineInterface, value: unknown): Promise<void> {
  lastEnforced = value === true
  await forget_failures($)
  await show_setting($)
}

// When the check of a change to the setting fails: the person's own Enter still counts, anything else is refused
type FailedChange<E, R> = ((e: E) => Promise<R>) & { called: boolean; origin: { plugin: string } }

export async function config_set_failed<E extends { origin?: TypedFrom }, R>(e: E, next: FailedChange<E, R>): Promise<R | { deny: string }> {
  return next.called || next.origin.plugin === OWN || is_typed_by_person(e.origin, []) ? next(e) : { deny: NOT_THE_PERSON }
}

export async function config_command_failed<E extends { args: string; origin?: TypedFrom }, R>(e: E, next: FailedChange<E, R>): Promise<R | { text: string }> {
  return next.called || !names_enforcement(e.args) || is_typed_by_person(e.origin, []) ? next(e) : { text: NOT_THE_PERSON }
}

async function tell_model($: EngineInterface, text: string): Promise<void> {
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } }).catch(error => dbg($, 'guard', `not told: ${reason_of(error)}`))
}

// Turns the setting on or off for the machine; answers why it could not
export async function set_enforcement($: EngineInterface, is_on: boolean): Promise<string | undefined> {
  const done = await $.config.set({ key: ENFORCEMENT_KEY, value: is_on }).catch((error: unknown) => ({ deny: reason_of(error) }))
  if (done.deny !== undefined) {
    dbg($, 'guard', `the setting was not changed: ${done.deny}`)
    return `Enforcement could not be turned ${is_on ? 'on' : 'off'}: ${done.deny} ${OTHER_WAYS_OUT}`
  }
  // the change can load the plugin anew, so nothing that matters comes after it
  dbg($, 'guard', `enforcement turned ${is_on ? 'on' : 'off'}`)
  await setting_changed($, is_on).catch(error => dbg($, 'guard', `not drawn: ${reason_of(error)}`))
  await tell_model($, switched_message(is_on))
  return undefined
}

// ---------------------------------------------------------------- the owner's unlock

async function unlocked_since($: EngineInterface): Promise<number | undefined> {
  const { session, at } = await read($, unlocked)
  return at > 0 && session === (await $.session.id()) ? at : undefined
}

// Lets the main session's own calls through from the next one on. for_session is the conversation the press was made on
export async function unlock($: EngineInterface, for_session: string): Promise<string | undefined> {
  const session = await $.session.id()
  if (for_session !== session) return 'The pane showed another conversation, so this one was not unlocked. Press again to unlock it.'
  await refresh_enforcement($)
  if (!lastEnforced) return NOTHING_TO_UNLOCK
  if ((await unlocked_since($)) !== undefined) return undefined
  const at = await $.clock.now().catch(() => Date.now())
  await update($, unlocked, () => ({ session, at }))
  await update($, unlocks, list => [...list, { at }]).catch(error => dbg($, 'guard', `the unlock was not recorded: ${reason_of(error)}`))
  dbg($, 'guard', `unlocked session ${session}`)
  await tell_model($, UNLOCKED_MESSAGE)
  return undefined
}

// Every unlock made in the conversation whose pane is in memory
export async function unlocks_made($: EngineInterface): Promise<Unlock[]> {
  return read($, unlocks)
}

// Takes over the record of the conversation whose pane was just brought in, with the unlock in force where memory took it
// before that
export async function load_unlocks($: EngineInterface, saved: readonly Unlock[]): Promise<void> {
  const { session, at } = await read($, unlocked)
  const is_missing = at > 0 && session === (await $.session.id()) && !saved.some(unlock => unlock.at === at)
  await update($, unlocks, () => (is_missing ? [...saved, { at }] : [...saved]))
}

// The end of a session ends its unlock and what its guards counted
export async function end_enforcement($: EngineInterface): Promise<void> {
  await update($, unlocked, () => ({ session: '', at: 0 }))
  await forget_failures($)
}

export async function enforcement_pane($: EngineInterface, guards: readonly Guard[]): Promise<EnforcementPane> {
  const since = await unlocked_since($).catch(() => undefined)
  const failures = await read($, guardFailures)
  return {
    is_on: await read($, enforced),
    ...(since === undefined ? {} : { unlocked_at: since }),
    guards_off: guards.filter(guard => is_switched_off(failures[guard.name] ?? 0)).map(({ name, stops }) => ({ name, stops })),
  }
}

// ---------------------------------------------------------------- running a guard
//
// A guard is registered as
//   on(<event>, <matcher>, ($, e, next) => run_guard(GUARD, $, e, next)).catch(($, e, next) => guard_failed(GUARD, $, e, next))

type Next<E, R> = ((e: E) => Promise<R>) & { origin: { plugin: string } }
type FailedNext<E, R> = ((e: E) => Promise<R>) & { called: boolean; error: { kind: string; message?: string } }

// also counted here, so a guard is switched off even when the shared state is what fails
const failuresHere = new Map<string, number>()

async function failures_of($: EngineInterface, guard: Guard): Promise<number> {
  const shared = await read($, guardFailures).catch(() => ({}) as Record<string, number>)
  return Math.max(shared[guard.name] ?? 0, failuresHere.get(guard.name) ?? 0)
}

// Counted at once, so calls that fail at the same moment each count
async function add_failure($: EngineInterface, guard: Guard): Promise<number> {
  const failures = (await failures_of($, guard)) + 1
  failuresHere.set(guard.name, failures)
  await share_failures($, guard)
  return failures
}

// Writes the count as it is by then, whatever was counted meanwhile
async function share_failures($: EngineInterface, guard: Guard): Promise<void> {
  await update($, guardFailures, all => ({ ...all, [guard.name]: failuresHere.get(guard.name) ?? 0 })).catch(error => dbg($, 'guard', `failures not shared: ${reason_of(error)}`))
}

async function forget_failures($: EngineInterface): Promise<void> {
  failuresHere.clear()
  if (Object.keys(await read($, guardFailures)).length > 0) await update($, guardFailures, () => ({}))
}

async function refusal_of($: EngineInterface, guard: Guard, call: GuardedCall): Promise<string | undefined> {
  await refresh_enforcement($)
  if (!lastEnforced) return undefined
  const failures = await failures_of($, guard)
  if (is_switched_off(failures)) return undefined
  const is_lifted = guard.is_lifted_by_unlock && (await unlocked_since($)) !== undefined
  const refusal = is_lifted ? undefined : await guard.judge(call)
  // only failures in a row count
  if (failures > 0) {
    failuresHere.set(guard.name, 0)
    await share_failures($, guard)
  }
  return refusal
}

export async function run_guard<E extends object, R>(guard: Guard, $: EngineInterface, e: E, next: Next<E, R>): Promise<R | { deny: string }> {
  const call = e as unknown as GuardedCall
  if (!guard.concerns(call, next.origin.plugin)) return next(e)
  const refusal = await refusal_of($, guard, call)
  if (refusal === undefined) return next(e)
  dbg($, 'guard', `${guard.name}: refused ${call.tool}`)
  return { deny: refusal }
}

export async function guard_failed<E extends object, R>(guard: Guard, $: EngineInterface, e: E, next: FailedNext<E, R>): Promise<R | { deny: string }> {
  // the guard had let the call through, so what failed came after it
  if (next.called || !lastEnforced) return next(e)
  if (is_switched_off(await failures_of($, guard))) return next(e)
  const failures = await add_failure($, guard)
  const reason = next.error.message ?? (next.error.kind === 'timeout' ? 'it took too long' : 'no reason given')
  const notice = guard_failed_notice(guard, reason, failures)
  dbg($, 'guard', notice)
  $.ui.toast(notice, { timeoutMs: 30_000 })
  return { deny: guard_error_text(guard, reason) }
}
