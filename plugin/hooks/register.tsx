import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import {
  ANSWERS,
  CLAUDE_CODE_HOST,
  COMPACT_AFTER_TASK,
  COMPACT_ASKED,
  COMPACT_BEFORE_CEILING,
  DECISION_ICON,
  DEFAULT_COMPACT_DEPTH,
  FOLLOW_MS,
  ICON,
  LEAN_MODE_INSTRUCTION,
  LEAN_MODE_REMINDER,
  POLL_MS,
  PRE_COMPACT_SAVE_PROMPT,
  PRE_COMPACT_SAVE_TOKENS,
  RESET_OPTIONS,
  RESUME_PROMPT,
  HANDOFF_PROMPT,
  PROCEED_PROMPT,
  SUMMARIZE_PROMPT,
  SYNC_PROMPT,
  TASK_BOUNDARY_MIN_TOKENS,
  TOOL_DESCRIPTION,
  TOOL_SCHEMA,
  USAGE_OPTIONS,
  apply,
  as_drawn,
  drawn_item,
  auto_fold_ids,
  auto_unfold_ids,
  FILTER_HINT,
  NOTHING_FOUND,
  RowPresses,
  answer_words,
  filter_options,
  filtered_rows,
  folded_by,
  gone_text,
  is_kind_filter,
  is_open_decision,
  lineage,
  by_id_of,
  matches,
  status_rows,
  awaits_decision,
  by_ref,
  cancel_delete,
  closed_at,
  confirm_delete,
  delete_request,
  deleted_text,
  is_push,
  is_release,
  release_repo,
  notification_result,
  watch_query,
  watch_answer,
  is_polled,
  check_label,
  poll_stalled,
  focus_of,
  count,
  descendants,
  file_refs,
  open_href,
  opened,
  is_picture,
  open_target,
  media_label,
  parts,
  finalize_rules,
  is_closed,
  import_sessions,
  is_earlier_pane,
  emptySaved,
  open_session,
  added_id,
  agent_started,
  builder_blocked_text,
  checker_verdict,
  circuit_breaker_decision,
  has_open_circuit_breaker,
  migrate,
  moved_notes_message,
  run_note_body,
  run_note_title,
  start_text,
  task_id_from_prompt,
  to_lists,
  working_item,
  pane_text,
  guide_lines,
  shown_notes,
  staged_uids,
  with_ids_after,
  with_ids_now,
  pane_act,
  COMMAND_USE,
  EDIT_TOOLS,
  ENFORCEMENT_KEY,
  MAIN_SESSION_GUARD,
  MCP_WORK,
  NOT_THE_PERSON,
  SHELL_TOOLS,
  is_typed_by_person,
  can_unlock,
  names_enforcement,
  enforcement_lines,
  POWERSHELL,
  unlocks_text,
  removed_text,
  renames_between,
  newly_asked,
  rolled,
  item_title,
  pr_status,
  restored_pane_message,
  compacted_pane_message,
  save_session,
  make_room,
  ask_about_copies,
  pane_path,
  pane_text_of,
  remove_dead_drafts,
  short,
  TITLE_MAX,
  steps_of,
  subagent_brief as core_subagent_brief,
  track,
  tree_of,
  until,
  threshold_kind,
  usage_label,
  usage_order,
  removed_worktree,
  MCP_SETTINGS_KEY,
  USAGE_MCP_OFF,
  mcp_off_message,
  mcp_on_message,
  mcp_status_label,
  off_names,
  settings_of,
  should_hold,
  sort_servers,
  upsert,
  usage_options,
  with_tools,
  without_off,
  HANDOFF_PREFIX,
  PREFILL_MAX,
  handoff_context,
  file_issues,
  mark_filed,
  names_issue,
  offered,
  ref_url,
  related_notes,
  run_file,
  run_import,
  watch_ops,
  settle_cleanup,
  to_clean,
  handoff_key,
  handoff_token,
  handoff_token_of,
  import_handoff,
  mark_handed,
  pick_handoff,
  prefill,
  sibling_url,
  stale_handoffs,
  first_line_task_id,
  format_delivered_rules,
  is_branch_move_command,
  judge_shell_command,
  judge_write_path,
  parent_dir_of,
  parse_start_work_output,
  role_of,
  shell_command_of,
  spawn_refusal,
  task_repository,
  task_rule_sections,
  top_task,
  work_of,
  worktree_from_prompt,
  worktree_slug,
  write_target_path,
} from '../core/index.ts'
import type { FileOp, Guard, GuardedCall, Handoff, HandoffOp, ImportOp, RunCommand, Tasks as TasksState } from '../core/index.ts'
import type { McpServer, McpSettings, McpStatus, TypedFrom, WatchCheck } from '../core/index.ts'
import { dbg } from './debug.ts'
import { ENFORCEMENT_UNSAVED, config_command_failed, config_set_failed, end_enforcement, enforcement_pane, guard_failed, is_enforcement_on, load_enforcement, in_time, load_unlocks, refresh_enforcement, run_guard, set_enforcement, setting_changed, unlock, unlocks_made } from './enforcement.ts'
import {
  active_subagent,
  check_resume,
  check_send_message,
  clear_session_subagents,
  count_subagent_tool_call,
  record_checker_outcome,
  record_subagent_tokens,
  register_subagent,
  seal_subagent,
} from './subagent-lifecycle.ts'
import type { TokenUsage } from '../core/subagents.ts'
import { drawn, home_now } from './media.ts'
import { engine_files, pane_folder } from './pane-files.ts'
import { bridge_actions, bridge_activity, bridge_bye, bridge_connect, bridge_extension_version, bridge_linked, bridge_open, bridge_post_state, bridge_taken, bridge_took } from './bridge.ts'
import { ASK_AT, COMPACT_DEPTHS, MAX_DEPTHS, EXTENSION_ID, RETRY_MS, compare_versions, same_release, vsix_url } from '../core/protocol.ts'
import type { Action, PaneState } from '../core/protocol.ts'
import { MAX_DEPTH } from '../core/types.ts'
import type { Applied, ContextFill, Effect, FilteredRow, KindFilter, Opened, Part, Fact, Item, ItemStatus, Node, NoteKind, Op, PrView, PaneFolder, Saved, Step, EarlierStore, Tasks, UpdateOp, UsageWindow } from '../core/index.ts'

const HOST = CLAUDE_CODE_HOST
const CAPS = HOST.capabilities
const FINALIZE_RULES = finalize_rules(HOST)

const tasks = atom({ plugin: 'vscode-llm-manager', key: 'tasks' } as const, { items: [], roots: 0, counters: {} } as Tasks)
const expanded = atom({ plugin: 'vscode-llm-manager', key: 'expanded' } as const, [] as string[])
const folded = atom({ plugin: 'vscode-llm-manager', key: 'folded' } as const, [] as string[])
// Halon's light-scheme surfaces (X-Themes/halon/tokens.json): a recessed
// frame with raised cards. The pane cannot tell the editor's scheme, so a dark
// theme gets these too
const HALON = { frame: '#f1f5f9', card: '#ffffff', border: '#e2e8f0' } as const

const askDelete = atom({ plugin: 'vscode-llm-manager', key: 'askDelete' } as const, false)
const showDone = atom({ plugin: 'vscode-llm-manager', key: 'showDone' } as const, true)
const hiddenStatuses = atom({ plugin: 'vscode-llm-manager', key: 'hiddenStatuses' } as const, [] as string[])
const shutSections = atom({ plugin: 'vscode-llm-manager', key: 'shutSections' } as const, [] as string[])
const autoClose = atom({ plugin: 'vscode-llm-manager', key: 'autoClose' } as const, true)
const autoCompact = atom({ plugin: 'vscode-llm-manager', key: 'autoCompact' } as const, false)
const compactDepth = atom({ plugin: 'vscode-llm-manager', key: 'compactDepth' } as const, DEFAULT_COMPACT_DEPTH)
const compactDue = atom({ plugin: 'vscode-llm-manager', key: 'compactDue' } as const, false)
const usage = atom({ plugin: 'vscode-llm-manager', key: 'usage' } as const, [] as UsageWindow[])
const threshold = atom({ plugin: 'vscode-llm-manager', key: 'threshold' } as const, 80)
const weeklyThreshold = atom({ plugin: 'vscode-llm-manager', key: 'weeklyThreshold' } as const, 80)
const context = atom({ plugin: 'vscode-llm-manager', key: 'context' } as const, { window: 0 } as ContextFill)
const asked = atom({ plugin: 'vscode-llm-manager', key: 'asked' } as const, [] as string[])
const resumeAt = atom({ plugin: 'vscode-llm-manager', key: 'resumeAt' } as const, 0)
const leanMode = atom({ plugin: 'vscode-llm-manager', key: 'leanMode' } as const, false)
const autoResume = atom({ plugin: 'vscode-llm-manager', key: 'autoResume' } as const, true)
const noteKind = atom({ plugin: 'vscode-llm-manager', key: 'noteKind' } as const, 'note' as NoteKind)
// which kinds of item the tree here shows, for the conversation it was set in
const kindFilter = atom({ plugin: 'vscode-llm-manager', key: 'kindFilter' } as const, 'everything' as KindFilter)
const companion = atom({ plugin: 'vscode-llm-manager', key: 'companion' } as const, { linked: false, extensionVersion: '' })
const showHere = atom({ plugin: 'vscode-llm-manager', key: 'showHere' } as const, false)
const offerExtension = atom({ plugin: 'vscode-llm-manager', key: 'offerExtension' } as const, false)
// the session's MCP servers as the plugin has seen them, and the person's choices (kept in the store)
const mcpServers = atom({ plugin: 'vscode-llm-manager', key: 'mcpServers' } as const, [] as McpServer[])
const mcpSettings = atom({ plugin: 'vscode-llm-manager', key: 'mcpSettings' } as const, { offAtStart: true, startOn: [] } as McpSettings)
// each open watch's last check, by ref: live, not part of the saved pane
const watchChecks = atom({ plugin: 'vscode-llm-manager', key: 'watchChecks' } as const, {} as Record<string, WatchCheck>)
// whose pane is in memory and what of it is in its file; it outlives a reload of the plugin, as the pane does
const held = atom({ plugin: 'vscode-llm-manager', key: 'held' } as const, { session: '', known: [] as string[], memory: '', unread: false, loading: false })
// words the person wrote for an item that was gone when the prompt box could not be filled; kept until copied or put away
const undelivered = atom({ plugin: 'vscode-llm-manager', key: 'undelivered' } as const, [] as Array<{ id: string; text: string; said: string }>)
// the atoms the saved pane leaves out: a write to one saves nothing
const UNSAVED = new Set(['mcpServers', 'mcpSettings', 'watchChecks', 'held', 'kindFilter', 'undelivered', ...ENFORCEMENT_UNSAVED])

const PANE = 'conversation-pane'
const TOOL = 'tasks'

// what the keys of the enforcement buttons start with
const ENFORCEMENT_KEYS = 'enforcement-'

const NOTE_ICON = '•'
const SETTLED_ICON = '◆'

const COLOR: Record<ItemStatus, string> = {
  active: 'suggestion',
  open: 'text',
  waiting: 'warning',
  done: 'success',
  dropped: 'inactive',
}

// the guide leaves each session has been shown since its last compaction
const GUIDES_SEEN = new Map<string, Set<string>>()
async function guides_seen($: { session: { id(): Promise<string> } }): Promise<Set<string>> {
  const id = await $.session.id().catch(() => '')
  let seen = GUIDES_SEEN.get(id)
  if (seen === undefined) GUIDES_SEEN.set(id, (seen = new Set()))
  return seen
}

export function subagent_brief(state: Tasks): string {
  return core_subagent_brief(state, HOST)
}

// ---------------------------------------------------------------- store

async function panes_of($: EngineInterface): Promise<PaneFolder> {
  return pane_folder($, await home_of($))
}

// Each saving problem is said once, until saving works again
const toldProblems = new Set<string>()

function tell_problem($: EngineInterface, text: string): void {
  dbg($, 'save', text)
  if (toldProblems.has(text)) return
  toldProblems.add(text)
  void $.ui.toast(text)
}

function reason_of(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

async function saved_now($: EngineInterface): Promise<Saved> {
  const unlocks = await unlocks_made($)
  return {
    tasks: await read($, tasks),
    expanded: await read($, expanded),
    folded: await read($, folded),
    showDone: await read($, showDone),
    hidden: await read($, hiddenStatuses),
    autoClose: await read($, autoClose),
    shutSections: await read($, shutSections),
    autoCompact: await read($, autoCompact),
    compactDepth: await read($, compactDepth),
    threshold: await read($, threshold),
    weeklyThreshold: await read($, weeklyThreshold),
    asked: await read($, asked),
    resumeAt: await read($, resumeAt),
    leanMode: await read($, leanMode),
    autoResume: await read($, autoResume),
    noteKind: await read($, noteKind),
    ...(unlocks.length === 0 ? {} : { unlocks }),
  }
}

async function digest_of(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

// Loading a pane, changing its tasks and notes, and writing a pane file happen only in a turn, one turn at a time.
// The reads of one dispatch all answer from one moment, so work outside a turn can hold a pane that others changed since.
let lastTurn: Promise<unknown> = Promise.resolve()
let isTurnRunning = false
let changedInTurn = false

function in_turn<T>($: EngineInterface, work: () => Promise<T>): Promise<T> {
  const turn = lastTurn.then(async () => {
    isTurnRunning = true
    try {
      // an own write moves the moment that this dispatch reads from to now
      await update($, held, now => now)
      return await work()
    } finally {
      isTurnRunning = false
    }
  })
  lastTurn = turn.catch(() => undefined)
  return turn.finally(() => save_changed($))
}

// What a turn changed is saved after it, since a save is a turn of its own
async function save_changed($: EngineInterface): Promise<void> {
  if (!changedInTurn) return
  changedInTurn = false
  await save_soon($)
}

// In a turn: writes the pane in memory to the file of the conversation it belongs to, when it changed since
async function write_pane($: EngineInterface): Promise<void> {
  const { session, known, memory } = await read($, held)
  if (session === '') return
  const saved = await saved_now($)
  const digest = await digest_of(pane_text_of(saved))
  if (digest === memory) return
  // known before it is written, so a stop between the two leaves no file that looks foreign
  await update($, held, () => ({ session, known: [...new Set([...known.slice(0, 1), ...known.slice(-1), digest])], memory, unread: false, loading: false }))
  await save_session(await panes_of($), session, saved)
  await update($, held, () => ({ session, known: [digest], memory: digest, unread: false, loading: false }))
}

async function save($: EngineInterface): Promise<void> {
  await in_turn($, async () => {
    // the saved pane is read before the first save, so a save never replaces one nobody has seen
    await bring_in($)
    await write_pane($)
  })
}

// A burst of changes saves once or twice, not once per change: a tasks call or a poll sets many
// atoms in a row, and each save writes the whole pane. A change while a save
// runs asks for one more after it, which reads the pane then. No timer: a refused one would lose it.
let saving: Promise<void> | undefined
let saveDue = false
let saveFailed = false

async function save_soon($: EngineInterface): Promise<void> {
  if (saving !== undefined) {
    saveDue = true
    return
  }
  saving = (async () => {
    do {
      saveDue = false
      const t0 = Date.now()
      try {
        await save($)
        const ms = Date.now() - t0
        if (ms > 250) dbg($, 'save', `slow: ${ms} ms`)
        saveFailed = false
        toldProblems.clear()
      } catch (e) {
        saveFailed = true
        tell_problem($, `The pane could not be saved: ${reason_of(e)}. The next change tries again.`)
      }
    } while (saveDue)
    // cleared with the last check of saveDue, so no change can ask a loop that is over
    saving = undefined
  })()
  await saving
}

// The save still running finishes before the session ends, then what is not saved yet is saved.
// No other pane is loaded here: all hooks on the end share a short time, and one cut off half way would mix two panes.
async function save_at_end($: EngineInterface, ending: string): Promise<void> {
  await saving?.catch(() => undefined)
  if ((await read($, held)).session !== ending) {
    if (saveFailed) await save_soon($)
    return
  }
  await in_turn($, async () => {
    if ((await read($, held)).session === ending) await write_pane($)
  }).catch((e: unknown) => tell_problem($, `The pane could not be saved: ${reason_of(e)}.`))
}

// What the companion extension's view draws: the saved pane, and the usage and context it shows.
async function pane_state($: EngineInterface): Promise<PaneState> {
  const id = CAPS.sessionIds ? await $.session.id().catch(() => '') : ''
  const peer = id !== '' ? await peer_of($, id, await $.clock.now()).catch(() => ({ name: '', address: '' })) : { name: '', address: '' }
  const saved = await saved_now($)
  return {
    ...saved,
    // the view draws the notes from a list, whatever its version
    tasks: to_lists(saved.tasks),
    usage: await read($, usage),
    context: await read($, context),
    ...(id === '' ? {} : { session: { id, ...(await session_paths($)), peerName: peer.name, peerAddress: peer.address } }),
    host: { id: HOST.id, agent: HOST.agentName, capabilities: HOST.capabilities },
    ...(CAPS.mcpControl === true ? { mcp: { ...(await read($, mcpSettings)), servers: sort_servers(await read($, mcpServers)) } } : {}),
    enforcement: await enforcement_pane($, GUARDS),
    ...(CAPS.prPolling ? { checks: await read($, watchChecks), now: await $.clock.now().catch(() => Date.now()) } : {}),
  }
}

// the transcript file and scratchpad folder the Session card shows (empty where the session keeps none)
async function session_paths($: EngineInterface): Promise<{ transcript: string; scratchpad: string }> {
  const info = await $.session.info().catch(() => undefined)
  return { transcript: info?.transcriptPath ?? '', scratchpad: info?.scratchpadDir ?? '' }
}

function set_in(list: string[], id: string, on: boolean): string[] {
  return on ? (list.includes(id) ? list : [...list, id]) : list.filter(x => x !== id)
}

// Runs what a click on the drawn pane does, then shows it in the VS Code view and saves it: the state.set hook does not hear what is changed there
async function save_after<T>($: EngineInterface, click: () => Promise<T>): Promise<T> {
  const done = await click()
  push_state($)
  await save_soon($)
  return done
}

// Whether the role agent files and landing script exist on this machine (prerequisite for role-only spawns and push refusal)
async function has_role_files($: EngineInterface): Promise<boolean> {
  const home = await home_of($).catch(() => '')
  if (home === '') return false
  const [hasLander, hasLandScript] = await Promise.all([
    $.fs.exists(`${home}/.claude/agents/lander.md`).catch(() => false),
    $.fs.exists(`${home}/.claude/scripts/land.py`).catch(() => false),
  ])
  return hasLander && hasLandScript
}

const lastCoordinatorRepo = new Map<string, string>()

async function resolve_agent_rules($: EngineInterface, role: string, repoPath: string, sections: readonly string[]): Promise<string> {
  const home = await home_of($).catch(() => '')
  if (home === '') return ''
  const script = `${home}/.claude/scripts/agent_rules.py`
  if (!(await $.fs.exists(script).catch(() => false))) return ''
  const ran = await $.process.run(['python3', '-I', script, role, repoPath, ...sections], { timeoutMs: 5_000 }).catch(() => undefined)
  if (ran === undefined || ran.exitCode !== 0) return ''
  return ran.stdout.trim()
}

async function mark_rules_delivered($: EngineInterface, sid: string): Promise<void> {
  if (sid === '') return
  const home = await home_of($).catch(() => '')
  if (home === '') return
  await $.fs.write(`${home}/.claude/state/rules-delivered/${sid}`, '1\n').catch(() => undefined)
}

async function prepare_builder_worktree($: EngineInterface, repoPath: string, taskId: string, title: string): Promise<string | undefined> {
  const home = await home_of($).catch(() => '')
  if (home === '') return undefined
  const script = `${home}/.claude/scripts/start-work.py`
  if (!(await $.fs.exists(script).catch(() => false))) return undefined
  const ran = await $.process.run(['python3', '-I', script, repoPath, worktree_slug(taskId, title)], { timeoutMs: 15_000 }).catch(() => undefined)
  if (ran === undefined || ran.exitCode !== 0) return undefined
  return parse_start_work_output(ran.stdout).worktree
}

async function git_top_level($: EngineInterface, dir: string): Promise<string | undefined> {
  const ran = await $.process.run(['git', '-C', dir, 'rev-parse', '--show-toplevel'], { timeoutMs: 3_000 }).catch(() => undefined)
  if (ran === undefined || ran.exitCode !== 0) return undefined
  const top = ran.stdout.trim()
  return top === '' ? undefined : top
}

async function is_git_ignored($: EngineInterface, dir: string, targetPath: string): Promise<boolean> {
  const ran = await $.process.run(['git', '-C', dir, 'check-ignore', targetPath], { timeoutMs: 3_000 }).catch(() => undefined)
  return ran !== undefined && ran.exitCode === 0
}

async function is_linked_worktree($: EngineInterface, dir: string): Promise<boolean> {
  const ran = await $.process.run(['git', '-C', dir, 'rev-parse', '--git-dir', '--git-common-dir'], { timeoutMs: 3_000 }).catch(() => undefined)
  if (ran === undefined || ran.exitCode !== 0) return false
  const [gitDir = '', commonDir = ''] = ran.stdout.trim().split('\n')
  return gitDir !== '' && commonDir !== '' && gitDir !== commonDir
}

async function judge_role_tool_call($: EngineInterface, call: GuardedCall): Promise<string | undefined> {
  const agentId = call.agentId
  if (agentId === undefined) return undefined
  const sid = await $.session.id().catch(() => '')
  const run = active_subagent(sid, agentId)
  let roleName = run?.role
  if (roleName === undefined) {
    const listed = await $.agent.list().catch(() => [])
    const entry = Array.isArray(listed) ? listed.find((a: any) => a?.agentId === agentId || a?.id === agentId) : undefined
    if (typeof (entry as any)?.subagentType === 'string') roleName = String((entry as any).subagentType)
    else if (typeof (entry as any)?.type === 'string') roleName = String((entry as any).type)
  }
  const spec = role_of(roleName)
  if (spec === undefined) return undefined

  if ((EDIT_TOOLS as readonly string[]).includes(call.tool)) {
    const target = write_target_path(call)
    if (target === undefined) return undefined
    const info = await $.session.info().catch(() => undefined)
    const scratchDir = typeof (info as { scratchpadDir?: unknown } | undefined)?.scratchpadDir === 'string'
      ? String((info as { scratchpadDir?: string }).scratchpadDir)
      : undefined
    if (spec.writePolicy === 'scratch_only' || spec.writePolicy === 'none') {
      return judge_write_path(spec, target, { scratchDir })
    }
    const dir = parent_dir_of(target)
    const targetGitTop = await git_top_level($, dir)
    const ignored = spec.writePolicy === 'worktree' && targetGitTop !== undefined ? await is_git_ignored($, dir, target) : false
    let worktreeTop = run?.worktreeTop
    if (worktreeTop === undefined && targetGitTop !== undefined && (await is_linked_worktree($, dir))) {
      worktreeTop = targetGitTop
    }
    return judge_write_path(spec, target, { scratchDir, isGitIgnored: ignored, targetGitTop, worktreeTop })
  }

  if ((SHELL_TOOLS as readonly string[]).includes(call.tool) || POWERSHELL.test(call.tool)) {
    const command = shell_command_of(call)
    if (command === undefined) return undefined
    const landingAvailable = await has_role_files($)
    let inSharedCheckout = false
    if (is_branch_move_command(command) && run?.worktreeTop === undefined) {
      const cwd = await $.session.cwd().catch(() => '')
      if (cwd !== '') {
        const top = await git_top_level($, cwd)
        inSharedCheckout = top !== undefined && !(await is_linked_worktree($, cwd))
      }
    }
    return judge_shell_command(spec, command, inSharedCheckout, landingAvailable)
  }

  return undefined
}

const ROLE_GUARD_META: Guard = {
  name: 'agent roles',
  stops: 'agent writes and commands outside their role',
  is_lifted_by_unlock: false,
  concerns: () => false,
  judge: () => undefined,
}

function role_tool_guard($: EngineInterface): Guard {
  return {
    ...ROLE_GUARD_META,
    concerns: (call, raised_by) => call.agentId !== undefined && raised_by === 'engine' && work_of(call) !== undefined,
    judge: call => judge_role_tool_call($, call),
  }
}

// The guards that can refuse a call in this session
const GUARDS = [MAIN_SESSION_GUARD, ROLE_GUARD_META]

// The owner's presses that turn enforcement on or off or unlock the session. They need no pane, so they work while its
// file cannot be read
async function switch_enforcement($: EngineInterface, is_on: boolean): Promise<void> {
  const problem = await set_enforcement($, is_on)
  $.ui.toast(problem ?? `Enforcement is ${is_on ? 'on' : 'off'}, in every session on this machine.`, { timeoutMs: problem === undefined ? 8_000 : 30_000 })
}

async function unlock_session($: EngineInterface, for_session: string): Promise<void> {
  const problem = await unlock($, for_session).catch(reason_of)
  if (problem !== undefined) $.ui.toast(problem, { timeoutMs: 30_000 })
}

// Whether a click in the VS Code view was one of those
async function act_on_enforcement($: EngineInterface, action: Action): Promise<boolean> {
  if (action.type === 'enforcement') await switch_enforcement($, action.on)
  else if (action.type === 'unlock') await unlock_session($, action.session)
  else return false
  void save_soon($)
  return true
}

async function is_typed($: EngineInterface, from: TypedFrom | undefined): Promise<boolean> {
  if (is_typed_by_person(from, [])) return true
  return is_typed_by_person(from, (await in_time($, $.session.surfaces()).catch(() => undefined)) ?? [])
}

// What /enforcement does and answers
async function enforcement_command($: EngineInterface, args: string, from: TypedFrom | undefined): Promise<string> {
  const word = args.trim().toLowerCase()
  if (!['on', 'off', 'unlock'].includes(word)) {
    await refresh_enforcement($)
    const now = await $.clock.now().catch(() => Date.now())
    return [...enforcement_lines(await enforcement_pane($, GUARDS), now).map(line => line.text), COMMAND_USE].join('\n')
  }
  if (!(await is_typed($, from))) return NOT_THE_PERSON
  const problem = word === 'unlock' ? await unlock($, await $.session.id()).catch(reason_of) : await set_enforcement($, word === 'on')
  void save_soon($)
  push_state($)
  return problem ?? (word === 'unlock' ? 'This session is unlocked until it ends.' : `Enforcement is ${word}, in every session on this machine.`)
}

// A click in the companion view (docs/companion.md): core's pane_act decides it, the same way the
// Antigravity adapter does, and this carries out its effects.
async function act($: EngineInterface, action: Action): Promise<void> {
  // an answer to a usage question also sets what the plugin does at the limit
  if (action.type === 'answer') {
    const it = drawn_item((await read($, tasks)).items, action)
    if (it !== undefined && CAPS.usageBars && (it.ref?.startsWith('usage:') === true || it.ref?.startsWith('reset:') === true)) {
      await answer($, it, action.text)
      return
    }
  }

  switch (action.type) {
    case 'mcp':
      await mcp_switch($, action.server, action.on)
      return
    case 'mcpAllOff':
      await mcp_all_off($, false)
      return
    case 'mcpOffAtStart':
      await mcp_settings_set($, s => ({ ...s, offAtStart: action.on }))
      return
    case 'mcpStartOn':
      await mcp_settings_set($, s => ({ ...s, startOn: action.on ? [...new Set([...s.startOn, action.server])] : s.startOn.filter(x => x !== action.server) }))
      return
  }

  const effects = await in_turn($, async () => {
    await bring_in_or_throw($)
    const before = { ...(await saved_now($)), compactDue: await read($, compactDue) }
    const done = pane_act(before, action, HOST)
    await write_saved($, before, done.saved)
    return done.effects
  })
  await save_soon($)

  // the pane shows the click now; what it sends Claude waits its turn (a prompt submitted mid-turn
  // waits for the turn to end), in order, without holding up the next click
  effectsDone = effectsDone.then(() => run_effects($, effects)).catch(() => undefined)
}

let effectsDone: Promise<void> = Promise.resolve()

async function run_effects($: EngineInterface, effects: Effect[]): Promise<void> {
  for (const effect of effects) {
    switch (effect.type) {
      case 'submit':
        await $.prompt.submit({ text: effect.text })
        break
      case 'tell':
        await tell($, effect.text)
        break
      case 'fill':
        await $.prompt.fill({ text: effect.text, mode: 'insert' })
        break
      case 'undelivered':
        await give_back($, effect.text, effect.said)
        break
      case 'compact':
        await compact_now($)
        break
      case 'deleteConversation':
        await delete_conversation($)
        break
      case 'fileIssues': {
        const said = await file_issues(run_in($), effect.repo, effect.drafts, (uid, ref) => write_tasks($, s => mark_filed(s, uid, ref)))
        await $.prompt.submit({ text: said })
        break
      }
      case 'importIssue': {
        const lines = await import_issue($, { op: 'import', issue: effect.issue, parent: '' })
        const id = lines[0]?.match(/^added (\S+)/)?.[1]
        if (id === undefined) await $.ui.toast(lines.join('; '))
        else await $.prompt.submit({ text: [`${id}: new task imported from a GitHub issue in the conversation pane.`, ...lines.slice(1)].join('\n') })
        break
      }
    }
  }
}

// Puts words that were not sent into the prompt box, or keeps them in the pane until copied or put away
let nextUndelivered = 0

async function give_back($: EngineInterface, text: string, said: string): Promise<void> {
  const { text: draft } = await $.prompt.read().catch(() => ({ text: '' }))
  const { isFilled } = await $.prompt.fill({ text: draft.trim() === '' ? text : `\n${text}`, mode: 'append' }).catch(() => ({ isFilled: false }))
  if (isFilled) {
    $.ui.toast(`${said} It is in the prompt box.`, { timeoutMs: 10_000 })
    return
  }
  const id = String(++nextUndelivered)
  await update($, undelivered, list => [...list, { id, text, said }])
  $.ui.toast(`${said} You wrote: ${text}`, { timeoutMs: 60_000 })
}

// gh, for core/issues.ts
function run_in($: EngineInterface): RunCommand {
  return (argv, cwd) => $.process.run(argv, { timeoutMs: 30_000, ...(cwd === undefined ? {} : { cwd }) })
}

// A change to the tree that also answers lines
async function change_tasks($: EngineInterface, change: (s: TasksState) => { state: TasksState; lines: string[] }): Promise<string[]> {
  let lines: string[] = []
  await write_tasks($, s => {
    const done = change(s)
    lines = done.lines
    return done.state
  })
  return lines
}

async function import_issue($: EngineInterface, op: ImportOp): Promise<string[]> {
  const cwd = await $.session.cwd().catch(() => '')
  return run_import(run_in($), cwd, op, c => change_tasks($, c), (s, ops) => apply(s, ops, HOST.defaultAuthor))
}

async function offer_to_file($: EngineInterface, op: FileOp): Promise<string[]> {
  return run_file(run_in($), await $.session.cwd().catch(() => ''), op, c => change_tasks($, c))
}

// Writes back each part of the pane pane_act changed.
async function write_saved($: EngineInterface, before: Saved, after: Saved): Promise<void> {
  if (after.tasks !== before.tasks) await update($, tasks, () => after.tasks)
  if (after.expanded !== before.expanded) await update($, expanded, () => after.expanded)
  if (after.folded !== before.folded) await update($, folded, () => after.folded ?? [])
  if (after.showDone !== before.showDone) await update($, showDone, () => after.showDone)
  if (after.hidden !== before.hidden) await update($, hiddenStatuses, () => after.hidden ?? [])
  if (after.autoClose !== before.autoClose) await update($, autoClose, () => after.autoClose ?? true)
  if (after.shutSections !== before.shutSections) await update($, shutSections, () => after.shutSections ?? [])
  if (after.autoCompact !== before.autoCompact) await update($, autoCompact, () => after.autoCompact ?? false)
  if (after.compactDepth !== before.compactDepth) await update($, compactDepth, () => after.compactDepth ?? DEFAULT_COMPACT_DEPTH)
  if (after.compactDue !== before.compactDue) await update($, compactDue, () => after.compactDue ?? false)
  if (after.threshold !== before.threshold && after.threshold !== undefined) await update($, threshold, () => after.threshold as number)
  if (after.weeklyThreshold !== before.weeklyThreshold && after.weeklyThreshold !== undefined) await update($, weeklyThreshold, () => after.weeklyThreshold as number)
  if (after.resumeAt !== before.resumeAt) {
    await update($, resumeAt, () => after.resumeAt ?? 0)
    if ((after.resumeAt ?? 0) > 0) arm_resume($, after.resumeAt ?? 0, await $.clock.now())
  }
  if (after.leanMode !== before.leanMode) await update($, leanMode, () => after.leanMode === true)
  if (after.autoResume !== before.autoResume) await update($, autoResume, () => after.autoResume !== false)
  if (after.noteKind !== before.noteKind && after.noteKind !== undefined) await update($, noteKind, () => after.noteKind as NoteKind)
}

// The companion link: look for the window now and every RETRY_MS while unlinked; once linked, post
// the pane and ask for actions until the link drops.
let bridgeStarted = false
let stateDue = false

function bridge_start($: EngineInterface): void {
  if (bridgeStarted) return
  bridgeStarted = true
  void link_up($)
  $.clock.every(RETRY_MS, () => {
    if (!bridge_linked()) void link_up($)
  })
}

async function link_up($: EngineInterface): Promise<void> {
  if (!(await bridge_connect($))) return
  dbg($, 'link', `linked to the VS Code view (extension ${bridge_extension_version()})`)
  await update($, companion, () => ({ linked: true, extensionVersion: bridge_extension_version() }))
  await update($, offerExtension, () => false)
  push_state($, 0)
  await place_pane($)
  for (;;) {
    const actions = await bridge_actions($)
    if (actions === undefined) break
    if (actions.length > 0) {
      dbg($, 'view', `clicks: ${actions.map(a => a.type).join(', ')}`)
      void ensure_polling($, 'view click')
    }
    // the view sends the clicks for the pane it was posted last, and they are refused together when another one took its place
    const shown = viewSwap
    for (const action of actions) {
      if (await act_on_enforcement($, action)) continue
      if (await refuses_click($, shown)) break
      await act($, as_drawn(action, viewTasks)).catch(e => dbg($, 'view', `${action.type} failed: ${String(e)}`))
    }
    if (actions.length > 0) {
      bridge_took()
      // answered even when the clicks changed nothing, so the view stops holding them
      push_state($)
    }
  }
  dbg($, 'link', 'the VS Code view link dropped')
  await update($, companion, () => ({ linked: false, extensionVersion: '' }))
  await place_pane($)
}

// While the VS Code view shows this session and VS Code is the only place the session draws, the
// pane closes; it opens again when the link drops, another surface attaches, or /pane asks for it.
let paneHidden = false

async function place_pane($: EngineInterface): Promise<void> {
  const link = await read($, companion)
  const here = await read($, showHere)
  const surfaces = await $.session.surfaces().catch(() => [] as string[])
  const onlyVscode = surfaces.length > 0 && surfaces.every(s => s === 'vscode')
  const hide = link.linked && !here && onlyVscode
  if (hide && !paneHidden) {
    paneHidden = true
    await $.ui.close({ id: PANE }).catch(() => undefined)
  } else if (!hide && paneHidden) {
    paneHidden = false
    await $.ui.open({ id: PANE, title: 'Conversation' }).catch(() => undefined)
  }
}

// In VS Code with no view linked after a while, offer the extension once; a "no" is remembered.
const OFFER_AFTER_MS = 20_000
const OFFER_KEY = 'extensionOffer'

async function maybe_offer($: EngineInterface): Promise<void> {
  if (bridge_linked()) return
  const surfaces = await $.session.surfaces().catch(() => [] as string[])
  if (!surfaces.includes('vscode')) return
  if ((await $.store.get(OFFER_KEY)) === 'declined') return
  await update($, offerExtension, () => true)
}

async function decline_extension($: EngineInterface): Promise<void> {
  await $.store.set(OFFER_KEY, 'declined')
  await update($, offerExtension, () => false)
}

async function install_extension($: EngineInterface): Promise<void> {
  $.ui.toast('Installing the LLM Manager extension…')
  const version = await plugin_version($)
  const pid = (await $.env.get('VSCODE_PID')) ?? ''
  const ran = await $.process
    .run(['sh', `${$.plugin.root}/scripts/install-extension.sh`, pid, EXTENSION_ID, vsix_url(version)], { timeoutMs: 180_000 })
    .catch((e: unknown) => ({ exitCode: 1, stdout: '', stderr: e instanceof Error ? e.message : String(e) }))
  $.ui.toast((ran.stdout || ran.stderr).trim() || (ran.exitCode === 0 ? 'Installed.' : 'Could not install.'))
  if (ran.exitCode === 0) {
    await update($, offerExtension, () => false)
    void link_up($)
  }
}

let ownVersion: string | undefined
async function plugin_version($: EngineInterface): Promise<string> {
  if (ownVersion !== undefined) return ownVersion
  try {
    ownVersion = (JSON.parse(String(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`))) as { version?: string }).version ?? ''
  } catch {
    ownVersion = ''
  }
  return ownVersion
}

// After a change; a burst of changes goes as one post. One push runs at a time, each reading the
// pane after the one before it posted, so a pane read before a click can never land after one read
// after it (the view would show the click undone).
let pushing = false

function push_state($: EngineInterface, delayMs = 100): void {
  if (!bridge_linked()) return
  stateDue = true
  if (pushing) return
  pushing = true
  $.clock.after(delayMs, () => {
    void (async () => {
      try {
        while (stateDue && bridge_linked()) {
          stateDue = false
          const took = bridge_taken()
          const t0 = Date.now()
          const swap = swaps
          const pane = await pane_state($)
          const sent = await bridge_post_state($, pane, took)
          if (sent) {
            viewSwap = swap
            viewTasks = pane.tasks
          }
          const ms = Date.now() - t0
          if (!sent || ms > 1_000) dbg($, 'push', `${sent ? 'sent' : 'NOT sent'} to the view in ${ms} ms`)
        }
      } catch (e) {
        // the pane could not be read or sent; the next change pushes again
        dbg($, 'push', `failed: ${String(e)}`)
      } finally {
        pushing = false
      }
    })()
  })
}

// the conversation whose pane is in memory, once its file was read; empty while that is not so
let restoredSession = ''
// how often another conversation's pane took the place of the one in memory, and how often it had when the pane was drawn here and posted to the view
let swaps = 0
let drawnSwap = 0
let viewSwap = 0
// the tree that was last posted to the view
let viewTasks: Tasks | undefined
// the conversation a /resume goes to, which does not go on with the pane that was left
let resumedInto = ''

// The pane that was left could not be saved, so it is still in memory
class LeaveError extends Error {}

// In a turn: brings the pane of the current conversation into memory, at the start and when the conversation changes inside this process
async function bring_in($: EngineInterface): Promise<void> {
  const id = await $.session.id()
  if (id === restoredSession) return
  restoredSession = ''
  try {
    await restore($, id)
    restoredSession = id
  } catch (e) {
    // what is added to an empty pane from here on was added without knowing the file
    if (!(await has_content($))) await update($, held, now => ({ ...now, unread: now.session === '' }))
    throw e
  }
}

// In a turn: brings the pane in and says so when it cannot, answering what is wrong; nothing is saved over a pane that was not read
async function bring_in_or_tell($: EngineInterface): Promise<string | undefined> {
  try {
    await bring_in($)
    return undefined
  } catch (e) {
    const problem = e instanceof LeaveError ? `${e.message}.` : `The saved pane could not be read: ${reason_of(e)}.`
    tell_problem($, `${problem} Nothing is saved until it can be.`)
    return problem
  }
}

// In a turn: brings the pane in, and answers why nothing may change while another conversation's pane is still in memory
async function bring_in_or_refuse($: EngineInterface): Promise<string | undefined> {
  const problem = await bring_in_or_tell($)
  if (problem === undefined) return undefined
  const { session } = await read($, held)
  const id = await $.session.id().catch(() => session)
  if (session === '' || session === id) return undefined
  return `Nothing was changed: the pane still holds another conversation. ${problem} Try again once that is solved.`
}

async function bring_in_or_throw($: EngineInterface): Promise<void> {
  const refusal = await bring_in_or_refuse($)
  if (refusal !== undefined) throw new Error(refusal)
}

async function is_brought_in($: EngineInterface): Promise<boolean> {
  return restoredSession !== '' && (await $.session.id().catch(() => '')) === restoredSession
}

async function restore_or_tell($: EngineInterface): Promise<void> {
  if (!(await is_brought_in($))) await in_turn($, () => bring_in_or_tell($))
}

async function restore_or_refuse($: EngineInterface): Promise<string | undefined> {
  return (await is_brought_in($)) ? undefined : in_turn($, () => bring_in_or_refuse($))
}

// A click counts only for the pane it was made on: shown is the count of swaps when that pane was drawn
async function refuses_click($: EngineInterface, shown: number): Promise<boolean> {
  const refusal = await restore_or_refuse($)
  if (refusal === undefined && swaps === shown) return false
  $.ui.toast(refusal ?? 'The pane showed another conversation, so this click changed nothing. It shows this conversation now.')
  return true
}

async function refuses_drawn_click($: EngineInterface): Promise<boolean> {
  if (!(await refuses_click($, drawnSwap))) return false
  drawnSwap = swaps
  return true
}

// Earlier versions kept panes in the plugin store, a file per plugin and marketplace:
// ~/.claude/plugins/store/<plugin>_<marketplace>-<hash>.json. A new install (the plugin renamed from
// conversation in 0.34, or installed from another marketplace) starts with an empty one, so the first
// time the most recently written store of an earlier install is read, once
const EARLIER_STORE = /^(conversation|vscode-llm-manager)_.*\.json$/
const EARLIER_INSTALL_READ = 'imported-conversation'

async function earlier_install($: EngineInterface): Promise<Record<string, unknown> | undefined> {
  if ((await $.store.get('saved')) !== undefined || (await $.store.get(EARLIER_INSTALL_READ)) !== undefined) return undefined
  const folder = `${await home_of($)}/.claude/plugins/store`
  const files = engine_files($)
  const entries = (await files.list(folder).catch(() => []))
    .filter(f => EARLIER_STORE.test(f.name))
    .sort((a, b) => b.modified_at - a.modified_at)
  for (const f of entries) {
    try {
      const old = JSON.parse((await files.read(`${folder}/${f.name}`)) ?? '') as Record<string, unknown>
      if (old.saved !== undefined) return old
    } catch {
      // unreadable: try the next
    }
  }
  return {}
}

// The settings go into this install's store; the panes go into files
async function import_settings($: EngineInterface, old: Record<string, unknown>): Promise<void> {
  for (const [key, value] of Object.entries(old)) {
    // the other install's own mark says nothing about this one
    if (!is_earlier_pane(key) && key !== EARLIER_INSTALL_READ && (await $.store.get(key)) === undefined) await $.store.set(key, value)
  }
}

async function import_panes($: EngineInterface, panes: PaneFolder, earlier: EarlierStore, isOtherInstall: boolean): Promise<void> {
  try {
    await remove_dead_drafts(panes, Date.now())
    const done = await import_sessions(panes, earlier)
    if (done.copied > 0 || done.refused.length > 0) dbg($, 'import', `${done.copied} saved panes copied into files; not panes: ${done.refused.join(', ') || 'none'}`)
    if (done.failed.length > 0) throw new Error(`${done.failed.length} failed, the first ${done.failed[0]}`)
    if (isOtherInstall) await $.store.set(EARLIER_INSTALL_READ, true)
  } catch (e) {
    tell_problem($, `Not every pane saved by an earlier version could be copied: ${reason_of(e)}. They stay in the plugin store, and the next session tries again.`)
  }
}

async function earlier_store($: EngineInterface): Promise<{ earlier: EarlierStore; isOtherInstall: boolean }> {
  const other = await earlier_install($)
  if (other === undefined) return { earlier: { get: key => $.store.get(key), keys: () => $.store.keys() }, isOtherInstall: false }
  await import_settings($, other)
  return { earlier: { get: async key => other[key], keys: async () => Object.keys(other) }, isOtherInstall: true }
}

async function has_content($: EngineInterface): Promise<boolean> {
  const now = await read($, tasks)
  // a pane from before a reload of the plugin can hold its notes as a list
  return now.items.length > 0 || (now.notes ?? []).length > 0
}

// Asks the person about copies of the pane that are not shown
async function ask_copies($: EngineInterface, panes: PaneFolder, id: string, copies: string[]): Promise<void> {
  const before = await read($, tasks)
  const asked_now = ask_about_copies(before, copies, pane_path(panes, id), HOST.defaultAuthor)
  if (asked_now === before) return
  await update($, tasks, () => asked_now)
  $.ui.toast(`There is another copy of this pane with other tasks or notes; the question is in the conversation pane. It is kept in ${copies.join(' and ')}.`)
}

// The pane in memory is this conversation's: after a reload of the plugin, or when its file could not be read before
async function keep_memory($: EngineInterface, panes: PaneFolder, id: string, earlier: EarlierStore): Promise<void> {
  await migrate_ids($)
  const { session, known, memory, unread } = await read($, held)
  // up to 0.61.0 there was no owner and the pane went into the store, so the copy taken over from there is known; 0.61.1 left no word of an unread file
  const has = { is_known: async (text: string) => known.includes(await digest_of(text)), is_import_known: session === '' && unread === false }
  const { is_known_file, other_copies: copies } = await make_room(panes, id, await saved_now($), has, earlier, text => tell_problem($, text))
  await update($, held, () => ({ session: id, known, memory: is_known_file ? memory : '', unread: false, loading: false }))
  await ask_copies($, panes, id, copies)
  await write_pane($)
}

// Saves what is in memory for the conversation that was left, without replacing a file it does not know
async function leave($: EngineInterface, panes: PaneFolder, earlier: EarlierStore): Promise<void> {
  if (await is_unsaved($)) await keep_memory($, panes, (await read($, held)).session, earlier)
}

async function is_unsaved($: EngineInterface): Promise<boolean> {
  const { memory } = await read($, held)
  return (await digest_of(pane_text_of(await saved_now($)))) !== memory
}

async function empty_memory($: EngineInterface): Promise<void> {
  await update($, held, () => ({ session: '', known: [], memory: '', unread: true, loading: true }))
  await update($, tasks, () => ({ items: [], roots: 0, counters: {} }))
  await update($, expanded, () => [])
  await update($, folded, () => [])
  await update($, held, () => ({ session: '', known: [], memory: '', unread: true, loading: false }))
}

// as a tasks call leaves it, so one that adds nothing gives no file to save
function empty_pane(): Saved {
  const saved = emptySaved()
  return { ...saved, tasks: apply(saved.tasks, [], HOST.defaultAuthor).state }
}

async function show_saved($: EngineInterface, file: Saved): Promise<void> {
  const { saved } = migrate(file)
  await update($, tasks, () => saved.tasks)
  await update($, kindFilter, () => 'everything')
  await update($, expanded, () => saved.expanded)
  await update($, folded, () => saved.folded ?? [])
  await update($, showDone, () => saved.showDone)
  await update($, hiddenStatuses, () => saved.hidden ?? (saved.showDone === false ? ['done', 'dropped'] : []))
  await update($, autoClose, () => saved.autoClose ?? true)
  await update($, shutSections, () => saved.shutSections ?? [])
  await update($, autoCompact, () => saved.autoCompact ?? false)
  await update($, compactDepth, () => saved.compactDepth ?? DEFAULT_COMPACT_DEPTH)
  await update($, threshold, () => saved.threshold ?? 80)
  await update($, weeklyThreshold, () => saved.weeklyThreshold ?? saved.threshold ?? 80)
  await update($, asked, () => saved.asked ?? [])
  await update($, resumeAt, () => saved.resumeAt ?? 0)
  await update($, leanMode, () => saved.leanMode ?? false)
  await update($, autoResume, () => saved.autoResume ?? true)
  await load_unlocks($, saved.unlocks ?? [])
}

async function restore($: EngineInterface, id: string): Promise<void> {
  const panes = await panes_of($)
  const { earlier, isOtherInstall } = await earlier_store($)
  const report = (text: string) => tell_problem($, text)
  const current = await read($, held)
  const isLoading = current.loading === true
  const owner = isLoading ? '' : current.session

  const isOther = owner !== '' && owner !== id

  if (isOther) {
    try {
      await leave($, panes, earlier)
    } catch (e) {
      throw new LeaveError(`The pane of the conversation that was left could not be saved: ${reason_of(e)}`)
    }
  } else if (!isLoading && ((await has_content($)) || (owner === id && (await is_unsaved($))))) {
    await keep_memory($, panes, id, earlier)
    $.clock.after(0, () => void import_panes($, panes, earlier, isOtherInstall))
    return
  }

  let opened: Opened | undefined
  try {
    opened = await open_session(panes, id, earlier, report)
  } catch (e) {
    // what is added until the file can be read belongs to this conversation, not to the one that was left
    if (isOther || isLoading) {
      swaps += 1
      await empty_memory($)
    }
    throw e
  }
  $.clock.after(0, () => void import_panes($, panes, earlier, isOtherInstall))

  // a conversation without a saved pane goes on with the pane in memory, as after /clear, unless it was resumed or interrupted mid-load
  const loaded = opened?.is_damaged === true ? undefined : opened
  const isEmpty = opened?.is_damaged === true || (opened === undefined && (isLoading || (isOther && id === resumedInto)))
  const shown = isEmpty ? empty_pane() : loaded?.saved
  if (shown !== undefined) {
    // mark memory as mid-load before writing any atom, so a reload at any point re-reads the file instead of saving half-written state
    await update($, held, () => ({ session: id, known: [], memory: '', unread: true, loading: true }))
    // counted before the pane is written, so what is drawn from here on counts as the new pane
    if (isOther) swaps += 1
    await show_saved($, shown)
    push_state($)
  } else if (isOther) {
    // the pane goes on in the new conversation, and the unlocks of the one that was left do not
    await load_unlocks($, [])
  }
  const digest = opened?.text === undefined ? '' : await digest_of(opened.text)
  // an unlock made before the pane was loaded is not in its file yet
  const hasNewUnlock = (await unlocks_made($)).length > (loaded?.saved.unlocks?.length ?? 0)
  const isUnsaved = hasNewUnlock || (loaded === undefined ? await has_content($) : loaded.text === undefined)
  // a pane that only got today's layout is not written back, so its file still reads as unchanged
  const memory = isUnsaved ? '' : await digest_of(pane_text_of(await saved_now($)))
  await update($, held, () => ({ session: id, known: digest === '' ? [] : [digest], memory, unread: false, loading: false }))
  if (isUnsaved) changedInTurn = true
  if (opened?.other_copy !== undefined) {
    await ask_copies($, panes, id, [opened.other_copy])
    changedInTurn = true
  }
  if (loaded !== undefined) {
    const moved = moved_notes_message(migrate(loaded.saved).renames)
    await tell($, [restored_pane_message(await read($, tasks)), ...(moved === undefined ? [] : [moved])].join('\n\n'))
  }
}

// ---------------------------------------------------------------- task writes & compact

// Per-session 150k pre-compaction save-turn state, reset after each compaction or session end.
const preCompactState = new Map<string, 'saving' | 'done'>()

// Runs /compact via $.command.run first (works in VS Code headless sessions where $.session.compact fails, #22),
// falling back to $.session.compact when the compact command is unavailable.
async function run_compact($: EngineInterface, instructions: string): Promise<void> {
  try {
    const ran = (await $.command.run({ command: 'compact', args: instructions })) as { deny?: string } | undefined
    if (ran?.deny === undefined) return
  } catch (error) {
    dbg($, 'compact', `/compact command unavailable, falling back to session.compact: ${reason_of(error)}`)
  }
  await $.session.compact({ instructions })
}

async function compact_if_due($: EngineInterface): Promise<void> {
  if (!CAPS.autoCompact || !(await read($, autoCompact))) return
  const sid = await $.session.id().catch(() => '')

  // If a 150k pre-compaction save turn just completed, compact now regardless of task-boundary threshold.
  if (preCompactState.get(sid) === 'saving') {
    preCompactState.set(sid, 'done')
    await update($, compactDue, () => false)
    try {
      await run_compact($, COMPACT_BEFORE_CEILING)
    } catch {
      preCompactState.delete(sid)
    }
    return
  }

  // Seen coming at turn end: context crossed 150k before the 180k ceiling; submit one quick save turn first.
  const tokens = (await read($, context)).tokens
  if (tokens !== undefined && tokens >= PRE_COMPACT_SAVE_TOKENS && !preCompactState.has(sid)) {
    preCompactState.set(sid, 'saving')
    try {
      await $.prompt.submit({ text: PRE_COMPACT_SAVE_PROMPT })
    } catch (error) {
      preCompactState.delete(sid)
      dbg($, 'compact', `pre-compact save not submitted: ${reason_of(error)}`)
    }
    return
  }

  if (!(await read($, compactDue))) return

  await update($, compactDue, () => false)
  // Task-Boundary /compact skips small contexts (< 60k) so trivial atomic tasks do not churn prompt cache.
  if (tokens !== undefined && tokens < TASK_BOUNDARY_MIN_TOKENS) return
  try {
    await run_compact($, COMPACT_AFTER_TASK)
  } catch {
    await update($, compactDue, () => true)
  }
}

// The person's Compact button: compact now, whatever auto-compact is set to
async function compact_now($: EngineInterface): Promise<void> {
  $.ui.toast('Compacting the conversation…')
  try {
    await run_compact($, COMPACT_ASKED)
  } catch (e) {
    $.ui.toast(`Could not compact: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function follow_renames($: EngineInterface, renames: ReadonlyMap<string, string>): Promise<void> {
  if (renames.size === 0) return
  const to = (list: string[]) => list.map(id => renames.get(id) ?? id)
  await update($, expanded, to)
  await update($, folded, to)
}

// Gives a pane in memory from before a reload of the plugin today's form and ids, once
async function migrate_ids($: EngineInterface): Promise<void> {
  const before = await saved_now($)
  const { saved, renames } = migrate(before)
  if (saved === before) return
  await update($, tasks, () => saved.tasks)
  await follow_renames($, renames)
  const moved = moved_notes_message(renames)
  if (moved !== undefined) await tell($, moved)
}

async function write_tasks($: EngineInterface, change: (state: Tasks) => Tasks): Promise<void> {
  await in_turn($, async () => {
    await bring_in_or_throw($)
    await change_in_turn($, change)
  })
  // a click can wait long for its prompt to be taken, so its change is shown in the view and saved before
  push_state($)
  await save_soon($)
}

async function change_in_turn($: EngineInterface, change: (state: Tasks) => Tasks): Promise<void> {
  const isAuto = await read($, autoClose)
  const before = (await read($, tasks)).items

  await update($, tasks, change)

  const afterItems = (await read($, tasks)).items
  const renames = renames_between(before, afterItems)
  await follow_renames($, renames)
  const start = with_ids_after(before, afterItems)

  if (CAPS.autoCompact && (await read($, autoCompact)) && closed_at(start, afterItems, await read($, compactDepth)).length > 0) {
    await update($, compactDue, () => true)
  }

  if (isAuto) {
    await update($, folded, current => auto_unfold_ids(start, afterItems, auto_fold_ids(start, afterItems, current, true)))
  }

  const asked = isAuto ? newly_asked(before, afterItems) : []
  if (asked.length > 0) await update($, expanded, current => [...new Set([...current, ...asked])])
}

// ---------------------------------------------------------------- git & PR host lookups

let home_dir: string | undefined

async function home_of($: EngineInterface): Promise<string> {
  if (home_dir === undefined || home_dir === '') {
    try {
      home_dir = (await $.process.run(['sh', '-c', 'printf %s "$HOME"'])).stdout
    } catch {
      home_dir = ''
    }
  }

  return home_dir
}

type PeerInfo = { name: string; address: string; at: number }
const peer_cache = new Map<string, PeerInfo>()
const PEER_TTL_MS = 15_000

async function peer_of($: EngineInterface, sessionId: string, now: number): Promise<{ name: string; address: string }> {
  const cached = peer_cache.get(sessionId)
  if (cached !== undefined && now - cached.at < PEER_TTL_MS) {
    return { name: cached.name, address: cached.address }
  }

  const home = await home_of($)
  if (home === '' || sessionId === '') {
    return { name: '', address: '' }
  }

  let info = { name: '', address: '' }
  try {
    const safeId = sessionId.replace(/[^a-zA-Z0-9._-]/g, '')
    const ran = await $.process.run([
      'sh',
      '-c',
      'for f in "$1"/.claude/sessions/*.json; do [ -f "$f" ] && grep -Fq "\\"sessionId\\":\\"$2\\"" "$f" && kill -0 "$(basename "$f" .json)" 2>/dev/null && cat "$f" && break; done',
      '--',
      home,
      safeId,
    ])
    if (ran.exitCode === 0 && ran.stdout.trim() !== '') {
      const meta = JSON.parse(ran.stdout) as {
        sessionId?: string
        name?: string
        pid?: number
        messagingSocketPath?: string
      }
      if (meta.sessionId === sessionId) {
        const name = typeof meta.name === 'string' ? meta.name : ''
        const address =
          typeof meta.messagingSocketPath === 'string' && meta.messagingSocketPath !== ''
            ? `uds:${meta.messagingSocketPath}`
            : typeof meta.pid === 'number'
              ? String(meta.pid)
              : ''
        info = { name, address }
      }
    }
  } catch {
    // peer registry unreadable or absent
  }

  peer_cache.set(sessionId, { ...info, at: now })
  return info
}

async function copy_text($: EngineInterface, text: string, label: string): Promise<void> {
  if (text === '') return
  const escaped = text.replace(/'/g, "'\\''")
  const cmd =
    `printf '%s' '${escaped}' | ` +
    `if command -v wl-copy >/dev/null 2>&1; then wl-copy` +
    `; elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard` +
    `; elif command -v xsel >/dev/null 2>&1; then xsel --clipboard --input` +
    `; elif command -v pbcopy >/dev/null 2>&1; then pbcopy` +
    `; elif command -v clip.exe >/dev/null 2>&1; then clip.exe` +
    `; else exit 1; fi`
  try {
    const ran = await $.process.run(['sh', '-c', cmd])
    if (ran.exitCode === 0) {
      await $.ui.toast(`Copied ${label}`)
      return
    }
  } catch {
    // fall through to prompt fill
  }
  await $.prompt.fill({ text, mode: 'insert' })
  await $.ui.toast(`Inserted ${label} into prompt`)
}

async function facts_of($: EngineInterface, steps: Step[], home: string): Promise<Fact[]> {
  return Promise.all(
    steps.map(async (step): Promise<Fact> => {
      try {
        if (step.git >= 0 && step.w.includes('worktree') && step.w.includes('remove')) {
          const path = removed_worktree(step, home)
          return path === '' ? {} : { exists: await $.fs.exists(`${path}/.git`) }
        }

        // a push or a release: which repository, which commit, and whether CI runs there at all
        if (is_push(step) || is_release(step)) {
          const named = is_release(step) ? release_repo(step) : undefined
          const repo =
            named ??
            (await $.process.run(['gh', 'repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], { cwd: step.cwd })).stdout.trim()
          if (repo === '') return {}
          const flows = await $.process.run(['gh', 'workflow', 'list', '--repo', repo, '--json', 'id', '-q', 'length'])
          const sha = is_push(step) ? (await $.process.run(['git', '-C', step.cwd, 'rev-parse', 'HEAD'])).stdout.trim() : undefined
          return { repo, workflows: Number(flows.stdout.trim()) > 0, ...(sha === undefined || sha === '' ? {} : { sha }) }
        }

      } catch {
        // a lookup that cannot run leaves the step on the output alone
      }

      return {}
    }),
  )
}

// Every watched item still open (a pull request, an Actions run, the runs on a commit or tag) is read
// with gh and its status and note set from the answer; the agent is told of each change.
//
// The poll runs on a `$.clock.every`, which ends for good when one period is refused and stops at a
// hot reload. So each prompt, turn, click in the pane or the view, and tasks call checks it is still
// ticking (ensure_polling) and arms it again, with a check at once, when two periods went by without one.
const firstPolled = new Map<string, number>()
let pollTimer: { cancel: () => void } | undefined
let lastTick = 0
let polling = false

function arm_poll($: EngineInterface, now: number): void {
  pollTimer?.cancel()
  lastTick = now
  pollTimer = $.clock.every(POLL_MS, () => void tick($))
}

async function tick($: EngineInterface): Promise<void> {
  lastTick = await $.clock.now().catch(() => Date.now())
  await poll_prs($)
}

export async function ensure_polling($: EngineInterface, why: string): Promise<void> {
  if (!CAPS.prPolling) return
  const now = await $.clock.now().catch(() => Date.now())
  if (pollTimer !== undefined && !poll_stalled(lastTick, now, POLL_MS)) return
  dbg($, 'poll', pollTimer === undefined ? `armed (${why})` : `stalled ${Math.round((now - lastTick) / 1000)} s; armed again (${why})`)
  try {
    arm_poll($, now)
  } catch (e) {
    dbg($, 'poll', `could not arm: ${String(e)}`)
    return
  }
  void poll_prs($)
}

async function poll_prs($: EngineInterface): Promise<void> {
  if (!CAPS.prPolling) return
  if (polling) {
    dbg($, 'poll', 'skipped: the last poll is still running')
    return
  }
  polling = true
  try {
    const items = (await read($, tasks)).items.filter(i => is_polled(i.ref) && !is_closed(i.status))
    const now = await $.clock.now()
    dbg($, 'poll', `tick: ${items.length} open watch${items.length === 1 ? '' : 'es'}`)
    const checks: Record<string, WatchCheck> = {}

    for (const item of items) {
      const ref = item.ref ?? ''
      const query = watch_query(ref)
      if (query === undefined) continue
      if (!firstPolled.has(ref)) firstPolled.set(ref, now)

      let read_back: unknown
      try {
        const ran = await $.process.run(query, { timeoutMs: 30_000 })
        if (ran.exitCode !== 0) {
          const error = (ran.stderr.trim().split('\n')[0] ?? '').slice(0, 200) || `gh exited ${ran.exitCode}`
          checks[ref] = { at: now, error }
          dbg($, 'watch', `${item.id} ${ref}: gh exit ${ran.exitCode}: ${error}`)
          continue
        }
        read_back = JSON.parse(ran.stdout)
      } catch (e) {
        const error = (e instanceof Error ? e.message : String(e)).slice(0, 200)
        checks[ref] = { at: now, error }
        dbg($, 'watch', `${item.id} ${ref}: ${error}`)
        continue
      }

      checks[ref] = { at: now }
      const next = watch_answer(ref, read_back, now - (firstPolled.get(ref) ?? now), pr_status as never)
      dbg($, 'watch', `${item.id} ${ref}: ${next === undefined ? 'no change' : `${next.status}: ${next.note}`}`)
      if (next !== undefined) await settle_watch($, ref, next)
    }
    await update($, watchChecks, () => checks)
    await clean($, true)
  } catch (e) {
    dbg($, 'poll', `failed: ${String(e)}`)
  } finally {
    polling = false
  }
}

// Closes the cleanup tasks that earlier versions added, as git shows each done (core/cleanup.ts).
// One pass at a time, so a poll and a command never both close one
let cleaning: Promise<unknown> = Promise.resolve()
function clean($: EngineInterface, isTold: boolean): Promise<void> {
  const pass = cleaning.then(async () => {
    const change = (c: Parameters<typeof change_tasks>[1]) => change_tasks($, c)
    const items = (await read($, tasks)).items
    if (to_clean(items).length === 0) return
    const lines = await settle_cleanup(run_in($), items, change)
    for (const line of lines) dbg($, 'cleanup', line)
    if (isTold && lines.length > 0) await tell($, lines.join('\n'))
  })
  cleaning = pass.catch(e => dbg($, 'cleanup', `failed: ${String(e)}`))
  return cleaning as Promise<void>
}

// Sets a watched item's status and note, once, and tells the agent
async function settle_watch($: EngineInterface, ref: string, next: { status: ItemStatus; note: string }): Promise<void> {
  const item = by_ref((await read($, tasks)).items, ref)
  if (item === undefined || is_closed(item.status) || (next.status === item.status && next.note === item.note)) return
  await write_tasks($, s => apply(s, watch_ops(s.items, item, next), HOST.defaultAuthor).state)
  dbg($, 'settle', `${item.id} ${ref} → ${next.status}: ${next.note}`)
  await tell($, `${item.id} (${item.title}) is now ${next.status}: ${next.note}.`)
}

// ---------------------------------------------------------------- usage (Claude Code only)

const watching = new Set<string>()

async function stored_answer($: EngineInterface, ref: string): Promise<string | undefined> {
  const all = ((await $.store.get(ANSWERS)) ?? {}) as Record<string, string>
  return all[ref]
}

async function store_answer($: EngineInterface, ref: string, reply: string): Promise<void> {
  const all = ((await $.store.get(ANSWERS)) ?? {}) as Record<string, string>
  const kept = Object.entries({ ...all, [ref]: reply }).filter(([k]) => k !== ref).slice(-49)
  await $.store.set(ANSWERS, Object.fromEntries([...kept, [ref, reply]]))
}

// Resumes the conversation at `at`, unless the pause was cancelled or moved by then.
function arm_resume($: EngineInterface, at: number, now: number): void {
  $.clock.after(Math.max(0, at - now), () => {
    void (async () => {
      if ((await read($, resumeAt)) !== at) return
      await update($, resumeAt, () => 0)
      await save_soon($)
      await $.prompt.submit({ text: RESUME_PROMPT })
    })()
  })
}

// A turn stopped at a usage limit: resume when the window that ran out resets (the fullest one,
// else the one resetting soonest), a minute after, unless the person turned it off or paused longer.
async function resume_after_limit($: EngineInterface): Promise<void> {
  if (!(await read($, autoResume))) return
  const now = await $.clock.now()
  const ahead = (await read($, usage)).filter(w => w.resetsAt !== undefined && Date.parse(w.resetsAt) > now)
  if (ahead.length === 0) return
  const full = ahead.filter(w => w.percentUsed >= 100)
  const pick = (full.length > 0 ? full : ahead).sort((a, b) => Date.parse(a.resetsAt ?? '') - Date.parse(b.resetsAt ?? ''))[0]
  if (pick?.resetsAt === undefined) return
  const at = Date.parse(pick.resetsAt) + 60_000
  if ((await read($, resumeAt)) >= at) return
  await update($, resumeAt, () => at)
  await save_soon($)
  arm_resume($, at, now)
  $.ui.toast(`${usage_label(pick.kind)} limit reached: resuming at ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`)
}

async function usage_reply($: EngineInterface, item: Item, reply: string): Promise<string> {
  if (reply === USAGE_MCP_OFF) {
    await update($, leanMode, () => true)
    const names = await mcp_all_off($, true)
    return `${reply}. ${names.length === 0 ? 'No MCP server was on.' : `MCP servers ${names.join(', ')} are off and the conversation is compacting so their tools leave the context; don't call them.`} ${LEAN_MODE_INSTRUCTION}`
  }

  if (reply === USAGE_OPTIONS[0]) {
    await update($, leanMode, () => true)
    return `${reply}. ${LEAN_MODE_INSTRUCTION}`
  }

  if (reply === USAGE_OPTIONS[1]) {
    const reset = item.ref?.match(/@(.+)$/)?.[1]
    const at = reset === undefined ? NaN : Date.parse(reset)

    if (!Number.isNaN(at)) {
      await update($, resumeAt, () => at)
      arm_resume($, at, await $.clock.now())
    }

    return `${reply}. Finish only the step in progress, leave its state committed or noted in the pane, and stop; the plugin resumes this conversation${Number.isNaN(at) ? ' when the limit resets' : ` at ${reset}`}.`
  }

  if (reply === USAGE_OPTIONS[2]) {
    return `${reply}. Stop after the step in progress, make sure the pane shows where everything stands, and wait for my updated instructions.`
  }

  return reply
}

async function adopt($: EngineInterface, id: string, reply: string): Promise<void> {
  const item = (await read($, tasks)).items.find(i => i.id === id)

  if (item === undefined || item.status !== 'waiting') {
    return
  }

  await write_tasks($, s => apply(s, [{ op: 'update', id, status: 'done', note: `${reply} (answered earlier)` }], HOST.defaultAuthor).state)

  if (item.ref?.startsWith('reset:') === true && reply === RESET_OPTIONS[0]) {
    await $.prompt.submit({ text: RESUME_PROMPT })
    return
  }

  const said = item.ref?.startsWith('usage:') === true ? await usage_reply($, item, reply) : reply
  await tell($, `${id} (${item.title}) was answered in another session: ${said}`)
}

function follow($: EngineInterface, id: string, ref: string): void {
  $.clock.after(FOLLOW_MS, () => {
    void (async () => {
      // by ref, since a move may have renumbered it since
      const item = by_ref((await read($, tasks)).items, ref) ?? (await read($, tasks)).items.find(i => i.id === id)

      if (item === undefined || item.status !== 'waiting') {
        return
      }

      const given = await stored_answer($, ref)

      if (given === undefined) {
        follow($, item.id, ref)
      } else {
        await adopt($, item.id, given)
      }
    })().catch(e => dbg($, 'usage', `the answer to ${id} was not taken over: ${reason_of(e)}`))
  })
}

function watch_reset($: EngineInterface, key: string, w: UsageWindow, now: number): void {
  const at = w.resetsAt === undefined ? NaN : Date.parse(w.resetsAt)

  if (Number.isNaN(at) || at <= now || watching.has(key)) {
    return
  }

  watching.add(key)
  $.clock.after(at - now, () => {
    void (async () => {
      const state = await read($, tasks)
      const asked_item = by_ref(state.items, `usage:${key}`)
      const halted =
        asked_item?.note.startsWith(USAGE_OPTIONS[1]) === true || (await stored_answer($, `usage:${key}`)) === USAGE_OPTIONS[1]

      if (halted || by_ref(state.items, `reset:${key}`) !== undefined) {
        return
      }

      const ref = `reset:${key}`
      const given = await stored_answer($, ref)
      let id = ''
      await write_tasks($, s => {
        const applied = apply(
          s,
          [
            {
              op: 'add',
              kind: 'decision',
              title: `${usage_label(w.kind)} limit has reset: go on?`,
              description: `The ${usage_label(w.kind).toLowerCase()} limit reset at ${w.resetsAt}. Resume picks the work up where it stopped; Wait leaves Claude idle until you say what to do.`,
              options: RESET_OPTIONS,
              ref,
            },
          ],
          HOST.defaultAuthor,
        )
        id = added_id(applied.lines)
        return applied.state
      })

      if (given !== undefined) {
        await adopt($, id, given)
        return
      }

      follow($, id, ref)
      $.ui.toast(`${usage_label(w.kind)} limit has reset; answer in the conversation pane to go on`)
    })().catch(e => dbg($, 'usage', `the question at the reset was not asked: ${reason_of(e)}`))
  })
}

function fill_of(c: { window: number; tokens?: number; percent?: number }): ContextFill {
  return { window: c.window, ...(c.tokens === undefined ? {} : { tokens: c.tokens }), ...(c.percent === undefined ? {} : { percent: c.percent }) }
}

const kilo = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))

async function take_usage($: EngineInterface, windows: readonly UsageWindow[]): Promise<void> {
  if (!CAPS.usageBars) return
  const list = windows
    .map(w => ({ kind: w.kind, percentUsed: w.percentUsed, ...(w.resetsAt === undefined ? {} : { resetsAt: w.resetsAt }) }))
    .sort((a, b) => usage_order(a.kind) - usage_order(b.kind))
  await update($, usage, () => list)

  const limits = { session: await read($, threshold), weekly: await read($, weeklyThreshold) }
  const done = await read($, asked)
  const now = await $.clock.now()

  for (const w of list) {
    const key = `${w.kind}@${w.resetsAt ?? ''}`
    const limit = limits[threshold_kind(w.kind)]

    if (w.percentUsed >= limit) {
      watch_reset($, key, w, now)
    }

    if (w.percentUsed < limit || done.includes(key)) {
      continue
    }

    await update($, asked, a => [...a, key])

    const ref = `usage:${key}`
    const given = await stored_answer($, ref)
    let id = ''
    await write_tasks($, s => {
      const applied = apply(
        s,
        [
          {
            op: 'add',
            kind: 'decision',
            title: `${usage_label(w.kind)} usage at ${w.percentUsed}%: how should Claude go on?`,
            description: `The ${usage_label(w.kind).toLowerCase()} limit passed the ${limit}% threshold${w.resetsAt === undefined ? '' : `; it resets at ${w.resetsAt}`}. Reduce keeps working leaner, Halt stops now and resumes at the reset, Stop waits for new instructions${CAPS.mcpControl === true ? ', Switch off MCP servers works leaner with every MCP server off and compacts so their tools leave the context' : ''}.`,
            options: usage_options(CAPS.mcpControl === true),
            ref,
          },
        ],
        HOST.defaultAuthor,
      )
      id = added_id(applied.lines)
      return applied.state
    })

    if (given !== undefined) {
      await adopt($, id, given)
      continue
    }

    follow($, id, ref)
    await tell(
      $,
      `Usage: the ${usage_label(w.kind).toLowerCase()} limit is at ${w.percentUsed}%, past the ${limit}% threshold. Decision ${id} asks the person how to go on; keep token use low until it is answered.`,
    )
  }
}

// ---------------------------------------------------------------- person's actions

// A press that takes a row away brings the next one to its place, where the second half of a double press would hit it
const row_presses = new RowPresses()

async function is_meant($: EngineInterface, drawn: Item, place: number, away: boolean, column = 0): Promise<boolean> {
  const press = { item: String(drawn.uid), at: await $.clock.now().catch(() => Date.now()), x: column * 100, y: place * 100 }
  if (!row_presses.accepts(press)) {
    $.ui.toast('Ignored a quick second press on a row that just moved here; press again if you meant it.')
    return false
  }
  if (away) row_presses.takes_away(press)
  return true
}

// Changes the item that was drawn, wherever it is by now, and answers it as it was before; undefined once it is gone. An
// item for which is_done holds stays as it is.
async function change_drawn(
  $: EngineInterface,
  drawn: Item,
  change: Omit<UpdateOp, 'op' | 'id'>,
  is_done: (item: Item) => boolean = () => false,
): Promise<{ item: Item; items: Item[] } | undefined> {
  let found: { item: Item; items: Item[] } | undefined
  await write_tasks($, s => {
    const item = drawn_item(s.items, drawn)
    if (item === undefined) return s
    found = { item, items: s.items }
    if (is_done(item)) return s
    return apply(s, [{ op: 'update', id: item.id, ...change }], HOST.defaultAuthor).state
  })
  return found
}

async function mark($: EngineInterface, drawn: Item, status: ItemStatus): Promise<void> {
  const found = await change_drawn($, drawn, { status })
  if (found !== undefined) await tell($, `The person marked ${found.item.id} (${found.item.title}) ${status} in the conversation pane.`)
}

async function run_task($: EngineInterface, drawn: Item): Promise<void> {
  const found = await change_drawn($, drawn, { status: 'active' })
  if (found !== undefined) await $.prompt.submit({ text: start_text(found.items, found.item) })
}

async function answer($: EngineInterface, drawn: Item, text: string): Promise<void> {
  const reply = text.trim()

  if (reply === '') {
    return
  }

  // the same answer pressed twice counts once
  const is_answered = (item: Item) => item.kind === 'decision' && is_closed(item.status) && item.note === reply
  const words = { comment: reply, by: 'person' } as const
  const found = await change_drawn($, drawn, drawn.kind === 'decision' ? { status: 'done', note: reply, ...words } : words, is_answered)
  if (found === undefined) {
    await give_back($, reply, gone_text(drawn.id))
    return
  }
  const { item } = found
  if (is_answered(item)) return

  if (CAPS.usageBars && (item.ref?.startsWith('usage:') === true || item.ref?.startsWith('reset:') === true)) {
    await store_answer($, item.ref, reply)
  }

  const said = CAPS.usageBars && item.ref?.startsWith('usage:') === true ? await usage_reply($, item, reply) : reply
  await $.prompt.submit({ text: `${item.id} (${item.title}): ${said}` })
}

async function add_note($: EngineInterface, text: string): Promise<void> {
  const body = text.trim()

  if (body === '') {
    return
  }

  const kind = await read($, noteKind)
  let id = ''
  await write_tasks($, s => {
    const [first = '', ...rest] = body.split('\n')
    const applied = apply(s, [{ op: 'note', title: first.trim(), text: rest.join('\n').trim(), kind }], HOST.defaultAuthor)
    id = added_id(applied.lines)
    return applied.state
  })
  await tell($, `The person added ${kind} ${id} in the conversation pane: ${body}`)
}

async function add_task($: EngineInterface, text: string): Promise<void> {
  const title = text.trim()

  if (title === '') {
    return
  }

  // an issue's link or number is imported instead
  if (names_issue(title)) return act($, { type: 'addTask', text: title })

  let id = ''
  await write_tasks($, s => {
    const applied = apply(s, [{ op: 'add', parent: '', title }], HOST.defaultAuthor)
    id = added_id(applied.lines)
    return applied.state
  })
  await $.prompt.submit({ text: `${id} (${title}): new task added in the conversation pane.` })
}

// Removes the note that was drawn, wherever it is by now; pressed twice, it is gone the second time
async function remove_note($: EngineInterface, drawn: Item): Promise<void> {
  let told = ''
  await write_tasks($, s => {
    const note = drawn_item(s.items, drawn)
    if (note?.kind !== 'note') return s
    const after = apply(s, [{ op: 'remove', id: note.id, uid: note.uid }], HOST.defaultAuthor).state
    told = removed_text(note.id, s.items, after.items)
    return after
  })
  if (told !== '') await tell($, told)
}

// Shows an open decision in the tree whatever hides it, opens its question, and brings it into view
async function go_to($: EngineInterface, drawn: Item): Promise<void> {
  const { items } = await read($, tasks)
  const target = drawn_item(items, drawn)
  if (target === undefined) return
  const above = new Set(lineage(by_id_of(items), target.parent).map(i => i.id))
  await update($, kindFilter, filter => (matches(target, filter) ? filter : 'everything'))
  await update($, folded, list => list.filter(id => !above.has(id)))
  await update($, expanded, list => set_in(list, target.id, true))
  // a surface that cannot scroll or focus still shows the question
  await $.ui.scroll({ in: PANE, to: { key: `row-${target.id}` }, block: 'start' }).catch(() => undefined)
  await $.ui.focus({ requestId: PANE, key: `details-${target.id}` }).catch(() => undefined)
}

async function delete_tasks($: EngineInterface, uids: number[]): Promise<void> {
  let deleted: Item[] = []
  let told = ''
  await in_turn($, async () => {
    await bring_in_or_throw($)
    // before the rest renumbers into the ids that go
    const { items } = await read($, tasks)
    const gone = new Set(items.filter(i => uids.includes(i.uid!)).map(i => i.id))
    await update($, expanded, list => list.filter(id => !gone.has(id)))
    await update($, folded, list => list.filter(id => !gone.has(id)))
    await change_in_turn($, s => {
      const done = confirm_delete(s, uids)
      deleted = done.deleted
      told = deleted_text(deleted, s.items, done.state.items)
      return done.state
    })
  })
  if (deleted.length > 0) {
    await tell($, told)
  }
}

async function keep_tasks($: EngineInterface): Promise<void> {
  let kept: string[] = []
  await write_tasks($, s => {
    const done = cancel_delete(s)
    kept = done.kept
    return done.state
  })
  if (kept.length > 0) {
    await tell($, `The person declined deleting ${kept.join(', ')}; they stay in the conversation pane.`)
  }
}

// Deletes a conversation with the bundled script (scripts/delete-conversation.py): closes its editor tab,
// stops its session and moves its transcript to the trash and removes its leftovers. The script detaches before it stops the
// session, so it outlives this one; what it prints first is what it set out to do
async function delete_session($: EngineInterface, target: string): Promise<string> {
  const id = target.trim() !== '' ? target.trim() : await $.session.id().catch(() => '')
  const ran = await $.process
    .run(['python3', `${$.plugin.root}/scripts/delete-conversation.py`, ...(id === '' ? [] : [id])], { timeoutMs: 20_000 })
    .catch((e: unknown) => ({ exitCode: 1, stdout: '', stderr: e instanceof Error ? e.message : String(e) }))
  return (ran.stdout || ran.stderr).trim() || (ran.exitCode === 0 ? 'deleting' : 'not deleted')
}

// /sweep lists the scratchpads, session environments and file histories left by sessions whose
// conversation is gone; /sweep remove removes them in the background
async function sweep_leftovers($: EngineInterface, args: string): Promise<string> {
  const remove = args.trim() === 'remove'
  const ran = await $.process
    .run(['python3', `${$.plugin.root}/scripts/delete-conversation.py`, '--sweep', ...(remove ? ['--remove'] : [])], { timeoutMs: 120_000 })
    .catch((e: unknown) => ({ exitCode: 1, stdout: '', stderr: e instanceof Error ? e.message : String(e) }))
  return (ran.stdout || ran.stderr).trim() || (ran.exitCode === 0 ? 'swept' : 'not swept')
}

// /trash lists, restores, or empties trashed conversations (scripts/delete-conversation.py --trash)
async function manage_trash($: EngineInterface, args: string): Promise<string> {
  const parts = args.trim().split(/\s+/).filter(Boolean)
  const ran = await $.process
    .run(['python3', `${$.plugin.root}/scripts/delete-conversation.py`, '--trash', ...parts], { timeoutMs: 60_000 })
    .catch((e: unknown) => ({ exitCode: 1, stdout: '', stderr: e instanceof Error ? e.message : String(e) }))
  return (ran.stdout || ran.stderr).trim() || (ran.exitCode === 0 ? 'done' : 'failed')
}

async function delete_conversation($: EngineInterface): Promise<void> {
  await update($, askDelete, () => false)
  $.ui.toast(await delete_session($, ''))
}

async function sync_tasks($: EngineInterface): Promise<void> {
  await $.prompt.submit({ text: SYNC_PROMPT })
}

async function summarize($: EngineInterface): Promise<void> {
  await $.prompt.submit({ text: SUMMARIZE_PROMPT })
}

async function proceed($: EngineInterface): Promise<void> {
  await $.prompt.submit({ text: PROCEED_PROMPT })
}

async function hand_off_pressed($: EngineInterface): Promise<void> {
  await $.prompt.submit({ text: HANDOFF_PROMPT })
}

// Opens a file in the editor (VSCodium or VS Code, in the current window, at its line), else with
// the desktop's opener
async function open_file($: EngineInterface, target: string): Promise<void> {
  const ran = await $.process
    .run([
      'sh',
      '-c',
      'for c in codium code; do command -v "$c" >/dev/null && exec "$c" -r -g "$1"; done; exec xdg-open "${1%:[0-9]*}"',
      'sh',
      target,
    ])
    .catch(() => undefined)
  if (ran === undefined || ran.exitCode !== 0) $.ui.toast(`Could not open ${target}`)
}

async function finalize($: EngineInterface): Promise<void> {
  await tell($, FINALIZE_RULES)
  await $.prompt.submit({ text: 'Finalize this conversation now.' })
}

async function tell($: EngineInterface, text: string): Promise<void> {
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
}

// ---------------------------------------------------------------- MCP servers (Claude Code)
//
// core/mcp.ts has the rules. The engine asks before it connects each server at a session's start and
// the plugin holds the ones the person keeps off; switching one on connects it. There is no
// disconnect: switching a connected server off takes its tools out of the session's tool list.

const OWN = 'vscode-llm-manager'

type Connected = { isConnected: true; server: string } | { isConnected: false; reason: string; message: string }
const REFUSALS: readonly McpStatus[] = ['disabled', 'auth', 'failed', 'unapproved', 'policy', 'unlisted']

function connected_status(r: Connected | undefined): { status: McpStatus; message?: string } {
  if (r === undefined) return { status: 'failed' }
  if (r.isConnected) return { status: 'on' }
  const status = REFUSALS.find(x => x === r.reason) ?? 'failed'
  return { status, message: r.message }
}

async function mcp_settings_now($: EngineInterface): Promise<McpSettings> {
  return settings_of(await $.store.get(MCP_SETTINGS_KEY).catch(() => undefined))
}

async function mcp_settings_set($: EngineInterface, change: (s: McpSettings) => McpSettings): Promise<void> {
  const next = change(await mcp_settings_now($))
  await $.store.set(MCP_SETTINGS_KEY, next)
  await update($, mcpSettings, () => next)
}

async function mcp_put($: EngineInterface, server: McpServer): Promise<void> {
  await update($, mcpServers, list => upsert(list, server))
}

// Reads the session's tools into the list: tool counts, and servers no connect was seen for (a
// reload raises none). This plugin's own tool.list hook is skipped on its own call, so the list
// still holds the tools of the servers it switched off.
async function mcp_refresh($: EngineInterface): Promise<void> {
  const tools = await $.tool.list().catch(() => undefined)
  if (tools === undefined) return
  await update($, mcpServers, list => with_tools(list, tools, OWN))
}

// One server on or off now, from the pane
async function mcp_switch($: EngineInterface, name: string, on: boolean): Promise<void> {
  const was = (await read($, mcpServers)).find(s => s.name === name)
  if (!on) {
    if (was === undefined || was.status !== 'on') return
    await mcp_put($, { ...was, status: 'off' })
    $.ui.invalidate('tool.list')
    await tell($, mcp_off_message([name]))
    return
  }
  if (was?.status === 'on') return
  // connected, its tools only taken out: they go back in
  if (was?.status === 'off') {
    await mcp_put($, { ...was, status: 'on' })
    $.ui.invalidate('tool.list')
    await tell($, mcp_on_message(name))
    return
  }
  $.ui.toast(`Connecting ${name}…`)
  const got = (await $.mcp.connect(name).catch((e: unknown) => ({
    isConnected: false as const,
    reason: 'failed',
    message: e instanceof Error ? e.message : String(e),
  }))) as Connected
  const { status, message } = connected_status(got)
  await mcp_put($, { name, status, ...(was?.tools === undefined ? {} : { tools: was.tools }), ...(message === undefined ? {} : { message }) })
  if (status === 'on') {
    $.ui.invalidate('tool.list')
    await mcp_refresh($)
    await tell($, mcp_on_message(name))
  } else {
    $.ui.toast(`${name}: ${message ?? status}`)
  }
}

// Every server that is on goes off; with compact, the conversation compacts so their tools, already
// declared to the model, leave the context too. Answers the servers it switched off.
async function mcp_all_off($: EngineInterface, compact: boolean): Promise<string[]> {
  const names = (await read($, mcpServers)).filter(s => s.status === 'on').map(s => s.name)
  if (names.length === 0) return names
  await update($, mcpServers, list => list.map(s => (s.status === 'on' ? { ...s, status: 'off' as const } : s)))
  $.ui.invalidate('tool.list')
  if (compact) await compact_now($)
  else await tell($, mcp_off_message(names))
  return names
}

// ---------------------------------------------------------------- sibling sessions (op handoff)
//
// core/handoff.ts has the rules. The handed tasks and notes wait in the store under a token; the new
// tab's prompt carries it, and the session that sends that prompt claims them.

// Opens a new session with its prompt box filled in: a Claude Code tab through the companion
// extension, else the vscode:// link in VS Code, else a terminal window. Answers where, or undefined.
async function open_sibling($: EngineInterface, text: string, cwd: string): Promise<string | undefined> {
  if (await bridge_open($, text)) return 'a new Claude Code tab'
  const surfaces = await $.session.surfaces().catch(() => [] as string[])
  const inEditor = surfaces.includes('vscode')
  const platform = (await $.session.info().catch(() => undefined))?.platform
  const opener = platform === 'macos' ? 'open' : 'xdg-open'
  const ran = await $.process.run([opener, sibling_url(inEditor, cwd, text)], { timeoutMs: 15_000 }).catch(() => undefined)
  if (ran === undefined || ran.exitCode !== 0) {
    dbg($, 'handoff', `${opener} failed: ${ran?.stderr.trim() ?? 'did not run'}`)
    return undefined
  }
  return inEditor ? 'a new VS Code tab' : `a new terminal window in ${cwd}`
}

async function sweep_handoffs($: EngineInterface, now: number): Promise<void> {
  const keys = (await $.store.keys().catch(() => [] as string[])).filter(k => k.startsWith(HANDOFF_PREFIX))
  const entries: [string, unknown][] = []
  for (const k of keys) entries.push([k, await $.store.get(k).catch(() => undefined)])
  for (const k of stale_handoffs(entries, now)) await $.store.delete(k).catch(() => undefined)
}

async function hand_off($: EngineInterface, op: HandoffOp): Promise<string[]> {
  const prompt = typeof op.text === 'string' ? op.text : ''
  const ids = Array.isArray(op.ids) ? op.ids.map(String) : []
  const picked = pick_handoff(await read($, tasks), ids)
  const lines = picked.missing.length > 0 ? [`handoff: no item or note ${picked.missing.join(', ')}`] : []
  if (prompt.trim() === '') return [...lines, 'skipped: a handoff needs text, the new session\'s first prompt; nothing was opened']

  const now = await $.clock.now()
  const from = await $.session.id().catch(() => '')
  const peer = from === '' ? { name: '', address: '' } : await peer_of($, from, now).catch(() => ({ name: '', address: '' }))
  const cwd = await $.session.cwd().catch(() => '')
  const token = handoff_token(Array.from(crypto.getRandomValues(new Uint8Array(10))))
  const h: Handoff = { token, from, ...(peer.name === '' ? {} : { fromPeer: peer.name }), cwd, prompt, items: picked.items, notes: picked.notes, parents: picked.parents, at: now }

  await sweep_handoffs($, now)
  await $.store.set(handoff_key(token), h)
  const where = await open_sibling($, prefill(prompt, token), cwd)
  if (where === undefined) {
    await $.store.delete(handoff_key(token)).catch(() => undefined)
    return [...lines, 'handoff failed: no tab or window could be opened, so nothing was handed over; tell the person, and give them the prompt to start a session with by hand']
  }

  if (picked.items.length > 0) await write_tasks($, s => mark_handed(s, picked.items, token))
  const handed = picked.tops
  const tops = handed.filter(id => picked.notes.some(n => n.id === id))
  const roots = handed.filter(id => !tops.includes(id))
  dbg($, 'handoff', `${token}: ${where}, ${picked.items.length} items, ${picked.notes.length} notes`)
  return [
    ...lines,
    `opened a sibling session in ${where} (${token}) with its first prompt filled in; it starts when the person sends it` +
      (handed.length === 0 ? '' : `, and ${handed.join(', ')} load into its pane then`) +
      (roots.length === 0 ? '' : `. ${roots.join(', ')} ${roots.length === 1 ? 'is' : 'are'} handed over: the open tasks are dropped here`) +
      (tops.length === 0 ? '' : `. ${tops.join(', ')} ${tops.length === 1 ? 'stays' : 'stay'} here too`),
  ]
}

// The first prompt of a sibling session: claims its handoff (once, across sessions), loads the tasks
// and notes into this pane, and answers what the model reads beside the prompt
async function claim_handoff($: EngineInterface, token: string): Promise<string> {
  const key = handoff_key(token)
  const held = (await $.store.get(key, { isVersioned: true }).catch(() => undefined)) as { value?: unknown; version: number } | undefined
  const h = held?.value as Handoff | undefined
  if (held === undefined || h === undefined || h === null || h.token !== token) {
    return `# Handoff ${token}\nThe tasks and notes handed with this prompt were already claimed by another session or have expired; work from the prompt alone, and read the pane.`
  }
  const claimed = await $.store.delete(key, { ifVersion: held.version }).catch(() => undefined)
  if (claimed === undefined || !claimed.isDeleted) {
    return `# Handoff ${token}\nAnother session claimed the tasks and notes handed with this prompt; work from the prompt alone, and read the pane.`
  }
  let ids: string[] = []
  await write_tasks($, s => {
    const done = import_handoff(s, h)
    ids = done.ids
    return done.state
  })
  dbg($, 'handoff', `${token}: claimed from session ${h.from}`)
  return handoff_context(h, await read($, tasks), ids, h.prompt.trim().length > PREFILL_MAX)
}

// ---------------------------------------------------------------- the tasks tool

const FULL_TOOL = `mcp__${OWN}__${TOOL}`
const MOST_RETURNS = 3
let toolReturns = 0

async function register_tool($: EngineInterface): Promise<void> {
  await $.tool.register({ name: TOOL, description: TOOL_DESCRIPTION, inputSchema: TOOL_SCHEMA, isDeferred: false })
}

// The session can be without the tool after /reload-plugins, so each prompt puts it back. One that a rule keeps out stays
// out, so this ends after a few tries.
async function keep_tool($: EngineInterface): Promise<void> {
  const tools = await $.tool.list().catch(() => undefined)
  if (tools === undefined) return
  if (tools.some(tool => tool.name === FULL_TOOL)) {
    toolReturns = 0
    return
  }
  if (toolReturns >= MOST_RETURNS) return
  toolReturns += 1
  dbg($, 'tool', 'the tasks tool was missing and is registered again')
  await register_tool($).catch(e => dbg($, 'tool', `not registered: ${reason_of(e)}`))
}

function missing_text(what: string, reason: string): string {
  const managed = /managed|policy/i.test(reason) ? ' If that does not help, the managed settings (allowedMcpServers) have to allow the plugin.' : ''
  return `${what} is not available in this session: ${reason}. Run /reload-plugins once.${managed}`
}

// A start goes on without what the session refuses to register, so the pane, the view and the commands are there
async function register_or_tell($: EngineInterface, what: string, registered: Promise<unknown>): Promise<void> {
  try {
    await registered
  } catch (e) {
    dbg($, 'start', `${what} not registered: ${reason_of(e)}`)
    $.ui.toast(missing_text(what, reason_of(e)), { timeoutMs: 60_000 })
  }
}

export const register: Register = (on, options) => {
  load_enforcement(options)

  // first here, so a refused call reaches none of the hooks below
  on('tool.call', { tool: [...EDIT_TOOLS, ...SHELL_TOOLS, POWERSHELL, MCP_WORK] }, ($, e, next) => {
    const call = e as unknown as GuardedCall
    return call.agentId === undefined ? run_guard(MAIN_SESSION_GUARD, $, e, next) : run_guard(role_tool_guard($), $, e, next)
  }).catch(($, e, next) => {
    const call = e as unknown as GuardedCall
    return guard_failed(call.agentId === undefined ? MAIN_SESSION_GUARD : ROLE_GUARD_META, $, e, next)
  })

  // Disposable one-shot subagent guards: refuse SendMessage to sealed subagents, seal on SubagentHandback,
  // and enforce the per-subagent tool-call budget.
  on('tool.call', async ($, e, next) => {
    const sid = await $.session.id().catch(() => '')
    const call = e as unknown as Record<string, unknown> & { tool: string; agentId?: string }
    if (call.tool === 'SendMessage') {
      const refusal = check_send_message(sid, call)
      if (refusal !== undefined) return { deny: refusal }
    }
    if (call.agentId === undefined) return next(e)
    if (call.tool === 'SubagentHandback') {
      const done = await next(e)
      const now = await $.clock.now().catch(() => Date.now())
      seal_subagent(sid, call.agentId, now)
      return done
    }
    const overBudget = count_subagent_tool_call(sid, call.agentId, call.tool)
    if (overBudget !== undefined) return { deny: overBudget }
    return next(e)
  }).catch((_$, e, next) => next(e))

  // the setting is the person's to change: another plugin or a prompt that nobody typed does not. This plugin changes it
  // only for the person's press
  on('config.set', { key: ENFORCEMENT_KEY }, async ($, e, next) => {
    if (next.origin.plugin !== OWN && !(await is_typed($, e.origin))) return { deny: NOT_THE_PERSON }
    const done = await next(e)
    if (done.deny === undefined) await setting_changed($, done.value).catch(error => dbg($, 'guard', `the change was not drawn: ${reason_of(error)}`))
    return done
  }).catch(($, e, next) => config_set_failed(e, next))
  on('command.run', { command: 'config' }, async ($, e, next) => (!names_enforcement(e.args) || (await is_typed($, e.origin)) ? next(e) : { text: NOT_THE_PERSON })).catch(($, e, next) =>
    config_command_failed(e, next),
  )
  on('command.run', { command: 'enforcement' }, async ($, e) => ({ text: await enforcement_command($, e.args, e.origin) }))

  // a stop at a usage limit resumes on its own when the limit resets
  on('classic.StopFailure', async ($, e, next) => {
    if (CAPS.usageBars && e.error === 'rate_limit') await resume_after_limit($)
    return next(e)
  })

  // after a compaction, the plugin's or the host's own, the pane is handed back whole: what was saved to
  // it survives whatever the summary dropped. Lean mode is said in the conversation, so it is said again
  on('session.compact', async ($, e, next) => {
    const out = await next(e)
    if (e.trigger === 'precompute' || e.agentId !== undefined || 'skip' in out) return out
    // the guides shown before were in the context the compaction dropped
    const sid = await $.session.id().catch(() => '')
    GUIDES_SEEN.delete(sid)
    preCompactState.delete(sid)
    const state = await read($, tasks)
    if (await has_content($)) await tell($, compacted_pane_message(state))
    if (await read($, leanMode).catch(() => false)) await tell($, LEAN_MODE_REMINDER)
    return out
  })

  if (CAPS.mcpControl === true) {
    // each server the engine is about to connect: held while the person keeps it off at the start
    on('mcp.connect', async ($, e, next) => {
      const was = (await read($, mcpServers)).find(s => s.name === e.server)
      // switched on in this session already: a later raise (a reconnect) goes through
      const chosen = was !== undefined && was.status !== 'held'
      if (!chosen && should_hold(e.server, await mcp_settings_now($), next.origin.plugin === 'engine', OWN)) {
        await mcp_put($, { name: e.server, status: 'held' })
        return { value: { isConnected: false, reason: 'disabled', message: 'Held by vscode-llm-manager: switch it on in the conversation pane.' } } as never
      }
      const done = await next(e)
      await mcp_put($, { name: e.server, ...connected_status((done as { value?: Connected }).value) })
      return done
    })

    // the tool list counts each server's tools and leaves out those of the servers switched off
    on('tool.list', async ($, e, next) => {
      const listed = await next(e)
      if (listed.value === undefined) return listed
      const list = await read($, mcpServers)
      const counted = with_tools(list, listed.value, OWN)
      if (JSON.stringify(counted) !== JSON.stringify(list)) await update($, mcpServers, () => counted)
      const off = off_names(counted)
      return off.length === 0 ? listed : { value: without_off(listed.value, off) }
    })
  }

  on('session.start', async ($, e, next) => {
    await register_or_tell($, 'The tasks tool', register_tool($))
    if (CAPS.deleteConversation) {
      await $.command.register({
        name: 'delete',
        description: 'Delete a conversation and close its editor tab (this one, or the one a session id or prefix names)',
        argumentHint: '[session id or prefix]',
      })
      await $.command.register({
        name: 'sweep',
        description: 'List the scratchpads, session environments and file histories left by conversations that are gone; /sweep remove removes them',
        argumentHint: '[remove]',
      })
      await $.command.register({
        name: 'trash',
        description: 'List, restore, or empty deleted conversations in the trash',
        argumentHint: '[list | restore <id> | empty [confirm]]',
      })
    }
    await $.command.register({
      name: 'pane',
      description: 'Show or hide the Conversation pane in VS Code while the LLM Manager view shows this conversation',
    })
    await $.command.register({
      name: 'enforcement',
      description: "Refuse the main session's own edit and shell calls on this machine, or unlock this session",
      argumentHint: '[on | off | unlock]',
    })
    await refresh_enforcement($)
    await in_turn($, async () => {
      await bring_in_or_tell($)
      await migrate_ids($)
    })
    if (CAPS.mcpControl === true) {
      const ms = await mcp_settings_now($)
      await update($, mcpSettings, () => ms)
      await mcp_refresh($)
    }
    paneHidden = false
    void $.ui.open({ id: PANE, title: 'Conversation' })
    // a reload keeps the pane's state but not the link; it is made again below
    await update($, companion, () => ({ linked: false, extensionVersion: '' }))
    bridge_start($)
    $.clock.after(OFFER_AFTER_MS, () => void maybe_offer($))
    dbg($, 'start', `session ${await $.session.id().catch(() => '?')}, plugin ${await plugin_version($)}`)
    if (CAPS.prPolling) {
      pollTimer = undefined
      await ensure_polling($, 'session start')
    }

    if (CAPS.usageBars) {
      try {
        const now_usage = await $.session.usage()
        await update($, context, () => fill_of(now_usage.context))
        await take_usage($, now_usage.rateLimits)
      } catch {
        // no reading yet; session.measure brings the first
      }

      const at = await read($, resumeAt)
      if (at > 0) arm_resume($, at, await $.clock.now())
    }

    return next(e)
  })

  on('command.run', { command: 'pane' }, async $ => {
    const here = !(await read($, showHere))
    await update($, showHere, () => here)
    await place_pane($)
    const linked = (await read($, companion)).linked
    return {
      text: here
        ? 'The Conversation pane shows here as well as in the LLM Manager view.'
        : linked
          ? 'The Conversation pane is hidden while the LLM Manager view shows this conversation; /pane brings it back.'
          : 'The Conversation pane stays here until the LLM Manager view shows this conversation; then it hides.',
    }
  })

  // a terminal or the desktop app attaching gets the pane back; it hides again when only VS Code is left
  on('session.attach', async ($, e, next) => {
    const done = await next(e)
    await place_pane($)
    return done
  })
  on('session.detach', async ($, e, next) => {
    const done = await next(e)
    await place_pane($)
    return done
  })

  if (CAPS.deleteConversation) {
    on('command.run', { command: 'delete' }, async ($, e) => ({ text: await delete_session($, e.args) }))
    on('command.run', { command: 'sweep' }, async ($, e) => ({ text: await sweep_leftovers($, e.args) }))
    on('command.run', { command: 'trash' }, async ($, e) => ({ text: await manage_trash($, e.args) }))
  }

  if (CAPS.autoCompact) {
    on('turn.complete', async ($, e, next) => {
      const done = await next(e)
      if (e.agentId === undefined && e.reason === 'answer') $.clock.after(0, () => void compact_if_due($))
      return done
    })
  }

  if (CAPS.usageBars) {
    on('session.measure', async ($, e, next) => {
      // the question at a limit belongs in this conversation's pane; the next reading asks it
      if ((await restore_or_refuse($)) !== undefined) return next(e)
      await update($, context, () => fill_of(e.context))
      await take_usage($, e.rateLimits)
      return next(e)
    })
  }

  on('state.set', { plugin: 'vscode-llm-manager' }, async ($, e, next) => {
    const done = await next(e)
    // the MCP list and the watch checks are live, not part of the saved pane, and the MCP list is
    // written at the start before the pane is restored: a save then would write an empty pane over it
    const key = (e as { key?: string }).key ?? ''
    if (key === 'held') return done
    if (!UNSAVED.has(key)) {
      // a save waits for its turn, so waiting for it in here would never end
      if (isTurnRunning) changedInTurn = true
      else await save_soon($)
    }
    push_state($)
    return done
  })

  // A conversation opened in this process brings its own pane at once, and the one that was left is saved
  on('session.load', async ($, e, next) => {
    const isResume = e.messages === undefined && typeof e.id === 'string' && e.id !== ''
    if (isResume) resumedInto = e.id ?? ''
    const loaded = await next(e)
    if (isResume && loaded.id !== undefined) resumedInto = loaded.id
    await restore_or_tell($)
    return loaded
  })

  // The person's activity, for the companion view's choice of conversation (docs/companion.md).
  on('prompt.submit', async ($, e, next) => {
    bridge_activity($, 'prompt')
    await refresh_enforcement($).catch(error => dbg($, 'guard', `the setting was not read: ${reason_of(error)}`))
    await keep_tool($)
    const refusal = await restore_or_refuse($)
    void ensure_polling($, 'prompt')
    // a background command ended: the task that watches it takes its outcome
    const ended = notification_result(e.text)
    if (ended !== undefined && refusal === undefined) await settle_watch($, `bg:${ended.id}`, ended.result)
    // the first prompt of a sibling session brings the tasks and notes handed with it
    const token = CAPS.siblingSessions === true && e.command === undefined ? handoff_token_of(e.text) : undefined
    if (token !== undefined) {
      const said = refusal === undefined ? await claim_handoff($, token) : `# Handoff ${token}\nThe tasks and notes handed with this prompt were not loaded: ${refusal} They stay kept; sending this prompt again loads them.`
      return next({ ...e, context: [...(e.context ?? []), said] })
    }
    return next(e)
  })
  on('session.receive', async ($, e, next) => {
    const ended = notification_result(e.text)
    if (ended !== undefined && (await restore_or_refuse($)) === undefined) await settle_watch($, `bg:${ended.id}`, ended.result)
    return next(e)
  })
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      bridge_activity($, 'turn')
      void ensure_polling($, 'turn')
    }
    return next(e)
  })
  on('ui.press', { requestId: PANE }, async ($, e, next) => {
    bridge_activity($, 'press')
    void ensure_polling($, 'pane click')
    if (e.element.startsWith(ENFORCEMENT_KEYS)) {
      // a press the engine raised is the person's; one that a plugin raised is not
      if (next.origin.plugin !== 'engine') return { element: e.element }
      return save_after($, () => next(e))
    }
    if (await refuses_drawn_click($)) return { element: e.element }
    return save_after($, () => next(e))
  })
  on('ui.input', { requestId: PANE }, async ($, e, next) => {
    if (e.kind === 'change') return next(e)
    if (await refuses_drawn_click($)) return { element: e.element, value: e.value }
    return save_after($, () => next(e))
  })
  on('ui.select', { requestId: PANE }, async ($, e, next) => {
    if (await refuses_drawn_click($)) return { element: e.element, value: e.value }
    return save_after($, () => next(e))
  })
  on('ui.focus', { requestId: PANE }, async ($, e, next) => {
    bridge_activity($, 'focus')
    return next(e)
  })
  on('session.end', async ($, e, next) => {
    await save_at_end($, e.sessionId)
    dbg($, 'end', `session ${e.sessionId}`)
    // switching the plugin off ends no session
    if (e.reason !== 'unload') {
      await end_enforcement($).catch(error => dbg($, 'guard', `not ended: ${reason_of(error)}`))
      clear_session_subagents(e.sessionId)
      preCompactState.delete(e.sessionId)
    }
    await bridge_bye($, e.sessionId)
    return next(e)
  })

  on('tool.run', { tool: `mcp__vscode-llm-manager__${TOOL}` }, async ($, e) => {
    const input = e as unknown as { ops?: Op[]; guide?: unknown; read?: unknown; includeDone?: unknown }
    const ops = (input.ops ?? []) as Op[]
    void ensure_polling($, 'tasks call')
    const refusal = await restore_or_refuse($)
    if (refusal !== undefined) return { deny: refusal } as never
    let applied: Applied | undefined

    // a handoff opens a session, which a pure apply cannot: it runs after the call's other ops
    const handoffs = CAPS.siblingSessions === true ? (ops.filter(o => o.op === 'handoff') as HandoffOp[]) : []
    const rest = ops.filter(o => o.op !== 'file' && o.op !== 'import' && (o.op !== 'handoff' || CAPS.siblingSessions !== true))
    await write_tasks($, s => {
      applied = apply(s, rest, HOST.defaultAuthor)
      return applied.state
    })
    const { lines, written, now } = applied!
    // so do the issue ops, which ask GitHub
    for (const op of ops) {
      if (op.op === 'import') lines.push(...(await import_issue($, with_ids_now(op, now))))
      if (op.op === 'file') lines.push(...(await offer_to_file($, with_ids_now(op, now))))
    }
    for (const op of handoffs) lines.push(...(await hand_off($, with_ids_now(op, now))))

    const guide = guide_lines(ops, input.guide, await guides_seen($))
    const shown = shown_notes({ written, now }, input.read)
    const includeDone = input.includeDone === true
    const afterState = await read($, tasks)
    // Deliver the coordinator's rule pack once whenever the top task's repository is set or changes (#29)
    let coordPack = ''
    const topRepo = top_task(afterState.items)?.repository
    if (topRepo !== undefined && topRepo !== '') {
      const sid = await $.session.id().catch(() => '')
      const key = sid || 'default'
      if (lastCoordinatorRepo.get(key) !== topRepo) {
        lastCoordinatorRepo.set(key, topRepo)
        const packText = await resolve_agent_rules($, 'coordinator', topRepo, [])
        if (packText !== '') coordPack = format_delivered_rules(packText)
      }
    }
    const text = [
      ...lines,
      ...(guide.length > 0 ? ['', ...guide] : []),
      ...(coordPack !== '' ? ['', coordPack] : []),
      '',
      ...pane_text(afterState, shown, { foldDone: !includeDone }),
    ].join('\n')

    return { result: text, text } as never
  })

  if (CAPS.subagentBriefing) {
    on('agent.spawn', async ($, e, next) => {
      const sid = await $.session.id().catch(() => '')
      const resumeRefusal = check_resume(sid, typeof e.resume === 'string' ? e.resume : undefined)
      if (resumeRefusal !== undefined) return { deny: resumeRefusal } as never
      if (e.fork || e.resume !== undefined) return next(e)

      const state = await read($, tasks)
      const role = typeof e.subagentType === 'string' ? e.subagentType : 'agent'
      const rawPrompt = typeof e.prompt === 'string' ? e.prompt : ''

      // Role-only starts, Fable refusal (#28), and first-line task ID requirement (#29) when enforcement is on
      await refresh_enforcement($).catch(() => undefined)
      const enforced = is_enforcement_on()
      const roleFilesPresent = enforced ? await has_role_files($) : false
      if (enforced) {
        const requestedModel = typeof (e as { model?: unknown }).model === 'string' ? String((e as { model?: unknown }).model) : undefined
        const roleRefusal = spawn_refusal(role, requestedModel, roleFilesPresent)
        if (roleRefusal !== undefined) return { deny: roleRefusal } as never
        if (roleFilesPresent && state.items.length > 0) {
          const firstTask = first_line_task_id(rawPrompt)
          if (firstTask === undefined || !state.items.some(i => i.id === firstTask)) {
            return { deny: 'Refused: name a valid task id on the first line of the agent prompt (e.g. "Task: T.1.1").' } as never
          }
        }
      }

      const firstTask = first_line_task_id(rawPrompt)
      const promptTask = firstTask ?? task_id_from_prompt(rawPrompt)
      const resolvedTask = (promptTask !== undefined && state.items.some(i => i.id === promptTask) ? promptTask : undefined) ?? working_item(state.items)?.id

      // 2-round build↔check circuit breaker: refuse another builder run while its decision waits on the owner
      if (role === 'builder' && resolvedTask !== undefined) {
        const breaker = has_open_circuit_breaker(state.items, resolvedTask)
        if (breaker !== undefined) return { deny: builder_blocked_text(resolvedTask, breaker.id) } as never
      }

      // Resolve task repository, rule sections, optional builder worktree via start-work.py, and deliver rules (#29)
      const taskItem = resolvedTask === undefined ? undefined : state.items.find(i => i.id === resolvedTask)
      const repoPath = task_repository(state.items, resolvedTask) ?? ((await $.session.cwd().catch(() => '')) || undefined)
      const sections = task_rule_sections(state.items, resolvedTask)
      let worktreeTop = worktree_from_prompt(rawPrompt)
      let promptBody = rawPrompt
      if (role === 'builder' && worktreeTop === undefined && repoPath !== undefined && resolvedTask !== undefined) {
        const prepared = await prepare_builder_worktree($, repoPath, resolvedTask, taskItem?.title ?? resolvedTask)
        if (prepared !== undefined && prepared !== '') {
          worktreeTop = prepared
          const [firstLine = '', ...restLines] = rawPrompt.split('\n')
          promptBody = [firstLine, `Worktree: ${prepared}`, ...restLines].join('\n')
        }
      }
      let rulesBlock = ''
      if (repoPath !== undefined) {
        const rulesText = await resolve_agent_rules($, role, repoPath, sections)
        if (rulesText !== '') {
          rulesBlock = format_delivered_rules(rulesText)
          await mark_rules_delivered($, sid)
        }
      }

      if (agent_started(state) !== state) await write_tasks($, agent_started).catch(error => dbg($, 'agent', `the start was not noted: ${reason_of(error)}`))
      const finalPrompt = [subagent_brief(state), promptBody, ...(rulesBlock === '' ? [] : [rulesBlock])].join('\n\n')
      const spawned = await next({ ...e, prompt: finalPrompt })
      const out = spawned as { agentId?: string; id?: string; model?: string } | undefined
      const spawnedId = typeof out?.agentId === 'string' && out.agentId !== '' ? out.agentId : typeof out?.id === 'string' && out.id !== '' ? out.id : ''
      if (spawnedId !== '') {
        const rawModel = typeof out?.model === 'string' && out.model !== '' ? out.model : typeof (e as { model?: unknown }).model === 'string' ? String((e as { model?: unknown }).model) : ''
        const model = rawModel || 'unknown'
        const now = await $.clock.now().catch(() => Date.now())
        let noteUid: number | undefined
        if (resolvedTask !== undefined) {
          const title = run_note_title(role, model, 'running')
          const body = run_note_body(role, model, 'running', '', 0, 0, 0)
          await write_tasks($, s => {
            if (!s.items.some(i => i.id === resolvedTask)) return s
            const applied = apply(s, [{ op: 'note', parent: resolvedTask, title, text: body }], HOST.defaultAuthor)
            const createdId = [...applied.written][0]
            noteUid = applied.state.items.find(i => i.id === createdId)?.uid
            return applied.state
          }).catch(error => dbg($, 'agent', `run note not created: ${reason_of(error)}`))
        }
        register_subagent(sid, {
          agentId: spawnedId,
          role,
          model,
          taskId: resolvedTask,
          noteUid,
          worktreeTop,
          startedAt: now,
          toolCalls: 0,
          rawTokens: 0,
          oieTokens: 0,
        })
      }
      return spawned
    }).catch((_$, e, next) => next(e))

    on('agent.report' as never, async ($, e: any, next: any) => {
      const sid = await $.session.id().catch(() => '')
      const now = await $.clock.now().catch(() => Date.now())
      const agentId = typeof e?.agentId === 'string' ? e.agentId : ''
      const fallbackRole = typeof e?.subagentType === 'string' ? e.subagentType : 'agent'
      const run = agentId !== '' ? seal_subagent(sid, agentId, now, fallbackRole) : undefined
      const role = run?.role ?? fallbackRole
      let model = run?.model ?? (typeof e?.model === 'string' ? e.model : 'unknown')
      const status = typeof e?.status === 'string' ? e.status : 'completed'
      const report = typeof e?.text === 'string' ? e.text : ''
      let usage = e?.usage !== undefined && typeof e.usage === 'object' ? (e.usage as TokenUsage) : undefined
      let fallbackRaw = typeof e?.tokens === 'number' ? e.tokens : undefined
      if (agentId !== '' && (usage === undefined && fallbackRaw === undefined || model === 'unknown')) {
        const listed = await $.agent.list().catch(() => [])
        const entry = Array.isArray(listed) ? listed.find((a: any) => a?.agentId === agentId || a?.id === agentId) : undefined
        if (entry !== undefined) {
          if (model === 'unknown' && typeof entry.model === 'string') model = entry.model
          if (usage === undefined && (entry as any).usage !== undefined && typeof (entry as any).usage === 'object') usage = (entry as any).usage as TokenUsage
          if (fallbackRaw === undefined && typeof (entry as any).tokens === 'number') fallbackRaw = (entry as any).tokens
        }
      }
      const { raw, oie } = record_subagent_tokens(sid, model, usage, fallbackRaw)
      const verdict = role === 'checker' ? checker_verdict(report) : 'unknown'
      const stateLabel = role === 'checker' && verdict !== 'unknown' ? verdict : status
      const title = run_note_title(role, model, stateLabel, raw, oie)
      const body = run_note_body(role, model, stateLabel, report, run?.toolCalls ?? 0, raw, oie)

      let noteId: string | undefined
      const taskId = run?.taskId
      if (run?.noteUid !== undefined || taskId !== undefined) {
        await write_tasks($, s => {
          const existing = run?.noteUid !== undefined ? s.items.find(i => i.uid === run.noteUid) : undefined
          if (existing !== undefined) {
            noteId = existing.id
            return apply(s, [{ op: 'update', id: existing.id, uid: existing.uid, title, note: body }], HOST.defaultAuthor).state
          }
          if (taskId !== undefined && s.items.some(i => i.id === taskId)) {
            const applied = apply(s, [{ op: 'note', parent: taskId, title, text: body }], HOST.defaultAuthor)
            noteId = [...applied.written][0]
            return applied.state
          }
          return s
        }).catch(error => dbg($, 'agent', `run note not updated: ${reason_of(error)}`))
      }

      if (role === 'checker' && taskId !== undefined) {
        const outcome = record_checker_outcome(sid, taskId, verdict, noteId)
        if (outcome.tripped) {
          await write_tasks($, s => {
            if (!s.items.some(i => i.id === taskId) || has_open_circuit_breaker(s.items, taskId) !== undefined) return s
            return apply(s, [circuit_breaker_decision(taskId, outcome.count, outcome.noteIds)], HOST.defaultAuthor).state
          }).catch(error => dbg($, 'agent', `circuit breaker decision not added: ${reason_of(error)}`))
        }
      }

      return next({ ...e, text: report })
    }).catch((_$, e: any, next: any) => next(e))
  }

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    drawnSwap = swaps
    const surface = $.ui.resolve(e)
    const { Box, Text, Button, Select, Input, Progress } = surface
    const { Markdown } = surface
    const Svg = 'Svg' in surface ? surface.Svg : undefined
    const Image = 'Image' in surface ? surface.Image : undefined
    const cwd = await $.session.cwd().catch(() => '/')
    const home = home_now($)
    const width = e.viewport?.columns ?? 60
    // each open watch's last check; written every poll, so the pane draws again at least that often
    const checks = CAPS.prPolling ? await read($, watchChecks) : {}
    const drawnAt = await $.clock.now().catch(() => Date.now())
    const check_of = (n: Item) => (is_polled(n.ref) && !is_closed(n.status) ? check_label(checks[n.ref ?? ''], drawnAt) : undefined)

    // A picture or diagram, drawn once rendered
    const picture = (p: Part, at: string) => {
      const label = media_label(p)
      const got = drawn($, p, cwd, home, Svg === undefined)
      if (got.state === 'pending') return <Text key={`media-${at}`} dimColor>{`◌ drawing ${label}…`}</Text>
      if (got.state === 'failed') return <Text key={`media-${at}`} color="error">{`${label}: ${got.why}`}</Text>
      if ('svg' in got) return Svg === undefined ? <Text key={`media-${at}`} dimColor>{label}</Text> : <Svg key={`media-${at}`} source={got.svg} alt={label} />
      if (Image === undefined) return <Text key={`media-${at}`} dimColor>{label}</Text>
      const columns = Math.max(8, Math.min(width - 8, Math.ceil(got.width / 10), 120))
      const rows = Math.max(2, Math.min(60, Math.round((columns * got.height) / got.width / 2)))
      return <Image key={`media-${at}`} source={{ file: got.png, format: 'png' }} columns={columns} rows={rows} alt={label} />
    }

    const refer_to = (n: Item) => $.prompt.fill({ text: `${n.id} (${item_title(n)}) `, mode: 'insert' })
    // A pane text as markdown, its pictures and diagrams drawn apart (see core/media.ts); a path to a
    // picture is drawn as the picture, any other file gets a button that opens it
    const rich = (key: string, text: string, dim = false) =>
      parts(text).map((p, k) => {
        const at = `${key}-${k}`
        if (p.kind !== 'md') return picture(p, at)
        // inline links where the surface hands the plugin a link's press; the terminal, which does only
        // in fullscreen, keeps a button per file under the text
        const inline = e.surface !== 'terminal'
        const { text: md, files } = file_refs(p.text, cwd, home, f =>
          !inline || is_picture(f.path) ? undefined : `[${f.label}](${open_href(f)})`,
        )
        const pictures = files.filter(f => is_picture(f.path))
        const others = inline ? [] : files.filter(f => !is_picture(f.path))
        const hrefs = inline ? files.filter(f => !is_picture(f.path)).map(open_href) : []
        return (
          <Box key={`mdbox-${at}`} flexDirection="column" gap={1}>
            {hrefs.length > 0 ? (
              <Markdown
                key={`md-${at}`}
                text={md}
                dimColor={dim}
                pressableLinks={hrefs}
                onLinkPress={link => {
                  const target = opened(link.href)
                  return target === undefined ? undefined : open_file($, target)
                }}
              />
            ) : (
              <Markdown text={md} dimColor={dim} />
            )}
            {pictures.map((f, i) => picture({ kind: 'image', alt: f.label === f.path ? (f.path.split('/').pop() ?? f.path) : f.label, src: f.path }, `${at}-pic-${i}`))}
            {others.length > 0 && (
              <Box flexDirection="row" gap={1} flexWrap="wrap">
                {others.map((f, i) => (
                  <Button
                    key={`file-${at}-${i}`}
                    plain
                    label={`↗ ${f.label === f.path ? f.path.split('/').pop() : f.label}${f.line === undefined ? '' : `:${f.line}`}`}
                    onPress={() => open_file($, open_target(f))}
                  />
                ))}
              </Box>
            )}
          </Box>
        )
      })
    const shut_sections = await read($, shutSections)
    const heading = (id: string, title: string) => (
      <Button
        key={`section-${id}`}
        plain
        dimColor
        label={`${shut_sections.includes(id) ? '▸' : '▾'} ${title}`}
        onPress={() => update($, shutSections, list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]))}
      />
    )
    const windows = await read($, usage)
    const mcp_list = CAPS.mcpControl === true ? sort_servers(await read($, mcpServers)) : []
    const mcp_prefs = await read($, mcpSettings)
    const limits = { session: await read($, threshold), weekly: await read($, weeklyThreshold) }
    const fill = await read($, context)
    // the right-hand column, as wide as the Compact button: a label beside a Select stacks above it
    // on the remote surfaces, so the words go in each option instead
    const RIGHT = 13
    const ask_at = (which: 'session' | 'weekly') => (
      <Box width={RIGHT} flexShrink={0}>
        <Select
          key={`usage-threshold-${which}`}
          value={String(limits[which])}
          options={ASK_AT.map(p => ({ value: String(p), label: `Ask ${p}%` }))}
          onSelect={value => (which === 'weekly' ? update($, weeklyThreshold, () => Number(value)) : update($, threshold, () => Number(value)))}
        />
      </Box>
    )
    const now = await $.clock.now().catch(() => Date.now())
    const state = await read($, tasks)
    const open = new Set(await read($, expanded))
    const shut = new Set(await read($, folded))
    const all = await read($, showDone)
    const tree = tree_of(state.items)
    const filter = await read($, kindFilter)
    const open_decisions = state.items.filter(is_open_decision)
    // the hidden statuses the view was given can be more than the finished ones that Hide done hides here
    const hidden_here = new Set(all ? [] : ['done', 'dropped'])

    const flip = (list: string[], id: string) => (list.includes(id) ? list.filter(x => x !== id) : [...list, id])
    const toggle = (id: string) => update($, expanded, list => flip(list, id))
    const fold = (id: string) => update($, folded, list => flip(list, id))

    const parents = tree.filter(n => n.children.length > 0).map(n => n.id)
    const isAllFolded = parents.length > 0 && parents.every(id => shut.has(id))
    const fold_all = () => update($, folded, () => (isAllFolded ? [] : folded_by(tree, 'collapse').map(n => n.id)))
    const expand_open = () => update($, folded, () => folded_by(tree, 'open').map(n => n.id))
    // while a filter shows decisions, the same buttons show and hide their details
    const show_decisions = (mode: 'expand' | 'collapse' | 'open') => () => act($, { type: 'foldAll', section: 'decisions', mode })

    const staged = state.pendingDelete ?? []
    const issues = state.pendingIssues
    const to_file = offered(state)
    const title_color = (n: Node): string | undefined =>
      staged.includes(n.id) ? 'error' : is_closed(n.status) ? undefined : awaits_decision(n) ? 'warning' : 'suggestion'

    const uid_of = (item: Item) => String(item.uid ?? item.id)
    const reply_box = (item: Item, place: number) => (
      <Box key={`reply-${uid_of(item)}`} flexDirection="column" gap={1}>
        {item.options.length > 0 && (
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            {item.options.map((o, i) => (
              <Button
                key={`pick-${uid_of(item)}-${i}`}
                variant={i === 0 ? 'primary' : 'secondary'}
                label={o}
                onPress={async () => ((await is_meant($, item, place, true, 1)) ? answer($, item, o) : undefined)}
              />
            ))}
          </Box>
        )}
        <Input
          key={`input-${uid_of(item)}`}
          placeholder={item.kind === 'decision' ? 'Or answer in your own words' : `Comment on ${item.id}`}
          submitLabel="send"
          onSubmit={text => answer($, item, text)}
        />
      </Box>
    )

    const thread = (item: Item) =>
      (item.comments ?? [])
        // an answer is said once, not again as the comment it came as
        .filter(c => !(item.kind === 'decision' && is_closed(item.status) && c.text.trim() === item.note.trim()))
        .map((c, k) => (
          <Box key={`comment-${item.id}-${k}`} flexDirection="row">
            <Text bold color={c.by === 'person' ? 'suggestion' : 'claude'}>{c.by === 'person' ? 'You' : HOST.agentName}: </Text>
            <Box flexShrink={1} flexDirection="column">
              {rich(`comment-text-${item.id}-${k}`, c.text)}
            </Box>
          </Box>
        ))

    // A settled decision's answer, and its options as they were offered: the one picked marked, the rest greyed out
    const settled = (item: Item) => (
      <Box key={`settled-${uid_of(item)}`} flexDirection="column" gap={1}>
        <Text bold>{item.note !== '' ? `→ ${item.note}` : item.status === 'dropped' ? '→ dropped' : '→ settled, no answer recorded'}</Text>
        {item.options.length > 0 && (
          <Box key={`settled-options-${uid_of(item)}`} flexDirection="row" gap={1} flexWrap="wrap">
            {item.options.map((o, i) => {
              const picked = item.note.trim() === o.trim()
              return (
                <Box key={`settled-option-${uid_of(item)}-${i}`} borderStyle="round" borderColor={picked ? 'success' : HALON.border} paddingX={1}>
                  <Text bold={picked} color={picked ? 'success' : undefined} dimColor={!picked}>
                    {picked ? `✓ ${o}` : o}
                  </Text>
                </Box>
              )
            })}
          </Box>
        )}
        {item.options.length > 0 && item.note !== '' && !item.options.some(o => o.trim() === item.note.trim()) && <Text dimColor>Answered in other words.</Text>}
      </Box>
    )

    // What a row opens to
    const details = (n: Node, place: number): RenderChildren => {
      const title = item_title(n)
      if (n.kind === 'note') {
        return [
          // a note without a title of its own shows the start of its text as one, and its text says it here
          n.title !== '' && <Text key={`detail-title-${n.id}`} bold>{title}</Text>,
          n.description.trim() !== '' ? <Box key={`desc-${n.id}`} flexDirection="column" gap={1}>{rich(`desc-text-${n.id}`, n.description)}</Box> : <Text key={`desc-${n.id}`} dimColor>No text beyond its title.</Text>,
          ...thread(n),
        ]
      }
      const is_settled = n.kind === 'decision' && is_closed(n.status)
      const checked = check_of(n)
      return [
        <Text key={`detail-title-${n.id}`} bold>{title}</Text>,
        n.late === true && <Text key={`late-${n.id}`} dimColor>Added after the first agent started.</Text>,
        n.description !== '' ? <Box key={`desc-${n.id}`} flexDirection="column" gap={1}>{rich(`desc-text-${n.id}`, n.description)}</Box> : n.kind !== 'decision' && <Text key={`desc-${n.id}`} dimColor>No description yet.</Text>,
        is_settled ? settled(n) : n.note !== '' && <Text key={`note-${n.id}`} color={n.status === 'waiting' ? 'warning' : 'subtle'}>{n.note}</Text>,
        checked !== undefined && <Text key={`check-${n.id}`} {...(checks[n.ref ?? '']?.error === undefined ? { dimColor: true } : { color: 'error' })}>{`${n.ref} · ${checked}`}</Text>,
        ...(ref_url(n.ref) === undefined ? [] : rich(`ref-${n.id}`, `[${n.ref}](${ref_url(n.ref)})`, true)),
        ...(n.explanation === undefined || n.explanation.trim() === '' ? [] : rich(`explain-${n.id}`, n.explanation)),
        ...thread(n),
        !is_closed(n.status) && reply_box(n, place),
      ]
    }

    // The tree's guides: one column per level, as wide as the chevron's slot, so a branch's line
    // starts under its parent's chevron. Fixed boxes, never shrunk, so a narrow pane cannot wrap them
    const STEP = 3
    const rail = (key: string, glyphs: string[]) => (
      <Box key={key} flexDirection="row" flexShrink={0}>
        {glyphs.map((g, k) => (
          <Box key={`${key}-${k}`} width={STEP} flexShrink={0} overflow="hidden">
            <Text dimColor mono wrap="clip">
              {g}
            </Text>
          </Box>
        ))}
      </Box>
    )
    const cols = e.viewport?.columns ?? 60
    // Drawn tree lines for surfaces with Svg: one column per level, exactly as wide as the chevron's
    // slot (STEP cells, 8 px each in the editor), the line through the chevron's centre and as tall as
    // the row, so lines join without gaps from row to row
    const COL = 24
    const ROW = 22
    const MID = 4.5
    const INK = '#94a3b8'
    const lines = (key: string, ancestors: boolean[], connector: 'tee' | 'elbow' | undefined, leaf: boolean) => {
      if (Svg === undefined) return undefined
      const cols_n = ancestors.length + (connector === undefined ? 0 : 1) + (leaf && connector !== undefined ? 1 : 0)
      if (cols_n === 0) return undefined
      const half = ROW / 2
      const d: string[] = []
      ancestors.forEach((last, i) => {
        if (!last) d.push(`M${i * COL + MID} 0V${ROW}`)
      })
      if (connector !== undefined) {
        const x = ancestors.length * COL + MID
        d.push(`M${x} 0V${connector === 'tee' ? ROW : half}`, `M${x} ${half}H${(ancestors.length + 1) * COL - 2}`)
        if (leaf) d.push(`M${(ancestors.length + 1) * COL - 2} ${half}H${(ancestors.length + 2) * COL - 8}`)
      }
      const w = cols_n * COL
      return (
        <Svg
          key={key}
          source={`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${ROW}" viewBox="0 0 ${w} ${ROW}"><path d="${d.join('')}" stroke="${INK}" stroke-width="1" fill="none" shape-rendering="crispEdges"/></svg>`}
          alt=" "
          width={w}
          height={ROW}
        />
      )
    }
    // Link-style controls: where the surface hands the plugin a link's press (every surface but the
    // terminal), small actions are drawn as links, which carry no button chrome or padding
    const linky = e.surface !== 'terminal'
    const ACT = 'https://act.invalid'
    const md_escape = (t: string) => t.replace(/([\\`*_{}\[\]()#+!|~<>])/g, '\\$1')
    const acts = (key: string, items: { label: string; act: string; run: () => unknown }[], dim = true, sep = ' ') => (
      <Markdown
        key={key}
        text={items.map(i => `[${i.label}](${ACT}/${i.act})`).join(sep)}
        dimColor={dim}
        pressableLinks={items.map(i => `${ACT}/${i.act}`)}
        onLinkPress={link => items.find(i => `${ACT}/${i.act}` === link.href)?.run()}
      />
    )

    // A row's glyph: a note, an open or a settled decision, or the status, rolled up from the work under it
    const glyph = (n: Node): { mark: string; color: string } => {
      if (n.kind === 'note') return { mark: NOTE_ICON, color: 'subtle' }
      const shown = rolled(n)
      if (shown === 'decision') return { mark: DECISION_ICON, color: COLOR.waiting }
      return { mark: n.kind === 'decision' && n.status === 'done' && shown === 'done' ? SETTLED_ICON : ICON[shown], color: COLOR[shown] }
    }

    // What a row can do besides showing its details: remove a note; start, finish or drop an open task
    type RowAct = { key: string; label: string; away: boolean; run: () => unknown }
    const row_acts = (n: Node): RowAct[] => {
      if (n.kind === 'note') return [{ key: 'unnote', label: '✕', away: true, run: () => remove_note($, n) }]
      if (n.kind === 'decision' || is_closed(n.status)) return []
      return [
        { key: 'run', label: '▶', away: false, run: () => run_task($, n) },
        { key: 'done', label: '✓', away: true, run: () => mark($, n, 'done') },
        { key: 'drop', label: '✕', away: true, run: () => mark($, n, 'dropped') },
      ]
    }

    // One level of the tree as it is drawn. fold: whether a row's children show; none when it has no arrow. more: how many
    // rows a fold hides. is_context: only there to say where a match of the filter belongs.
    type Line = { node: Node; is_context: boolean; fold: 'shown' | 'folded' | 'none'; more: number; below: Level }
    type Level = { lines: Line[]; hidden: string }

    const whole_level = (nodes: Node[]): Level => {
      const { rows: shown, hidden } = status_rows(nodes, hidden_here)
      return {
        lines: shown.map(n => ({
          node: n,
          is_context: false,
          fold: n.children.length === 0 ? 'none' : shut.has(n.id) ? 'folded' : 'shown',
          more: descendants(n),
          below: whole_level(n.children),
        })),
        hidden: hidden.map(({ status, count: k }) => `${ICON[status]} ${k} ${status}`).join(' · '),
      }
    }
    const rows_in = (found: FilteredRow[]): number => found.reduce((sum, f) => sum + 1 + rows_in(f.children), 0)
    // what a filter found is never hidden by the folds of the items above it; a note's own fold counts
    const filtered_level = (found: FilteredRow[]): Level => ({
      lines: found.map(({ node: n, is_match, children }) => ({
        node: n,
        is_context: !is_match,
        fold: filter !== 'notes' || !is_match || children.length === 0 ? 'none' : shut.has(n.id) ? 'folded' : 'shown',
        more: rows_in(children),
        below: filtered_level(children),
      })),
      hidden: '',
    })
    const level = filter === 'everything' ? whole_level(tree) : filtered_level(filtered_rows(tree, filter))

    // the uids drawn, in their order
    const drawn_rows: string[] = []
    // the width of the tree in the card: the pane less its padding, and the card's frame and padding
    const tree_width = cols - 8
    const LEAST_TITLE = 4
    const rows = ({ lines: shown, hidden }: Level, lasts: boolean[]): RenderChildren[] => {
      // top-level items are not joined by a line, so a child's ├ or └ sits right under its top-level chevron
      const lead = lasts.slice(1).map(l => (l ? ' ' : ' │'))

      const drawn_lines = shown.flatMap(({ node: n, is_context, fold: folding, more, below }, i): RenderChildren[] => {
        const isLast = i === shown.length - 1 && hidden === ''
        const guide = [...lead, ...(lasts.length === 0 ? [] : [isLast ? ' └─' : ' ├─'])]
        const body = [...lead, ...(lasts.length === 0 ? [] : [isLast ? ' ' : ' │'])]
        const isOpen = open.has(n.id)
        const isDim = is_context || is_closed(n.status)
        const place = drawn_rows.push(uid_of(n)) - 1
        const { mark: icon, color } = glyph(n)
        const controls = row_acts(n)
        const folded_more = folding === 'folded' ? `  +${more}` : ''
        // the title and the answer get what the row leaves them, so they never run under the controls
        const controls_width = controls.length === 0 ? 0 : 2 * controls.length + 1
        const raw_room = tree_width - STEP * (guide.length + 1) - 3 - n.id.length - 1 - folded_more.length - controls_width
        const wrap_title = raw_room < LEAST_TITLE
        const room = wrap_title
          ? Math.max(LEAST_TITLE, tree_width - STEP * (body.length + 1) - 1)
          : Math.max(LEAST_TITLE, raw_room)
        const late = n.late === true && room >= 40 ? '  added later' : ''
        const answered = isOpen ? '' : answer_words(n)
        const title = item_title(n)
        const answer_room = answered === '' ? 0 : Math.min(answered.length, Math.floor(room / 2)) + 1
        const label = short(title, Math.min(TITLE_MAX, Math.max(LEAST_TITLE, room - late.length - answer_room)))
        const beside = room - late.length - label.length - 1
        const words = answered === '' || beside < 6 ? '' : short(answered, beside)
        const press = async ({ away, run }: RowAct) => ((await is_meant($, n, place, away)) ? run() : undefined)
        const leaf = folding === 'none'
        const title_min = Math.min(Array.from(label).length, LEAST_TITLE)
        const title_control = linky ? (
          <Markdown
            key={`details-${n.id}`}
            text={(() => {
              const link = `[${md_escape(label)}](${ACT}/details/${n.id})`
              return n.status === 'dropped' ? `~~${link}~~` : lasts.length === 0 ? `**${link}**` : link
            })()}
            dimColor={isDim}
            pressableLinks={[`${ACT}/details/${n.id}`]}
            onLinkPress={() => toggle(n.id)}
          />
        ) : (
          <Button key={`details-${n.id}`} plain dimColor={isDim} label={label} onPress={() => toggle(n.id)}>
            <Text bold={lasts.length === 0} color={is_context ? undefined : title_color(n)} dimColor={isDim} strikethrough={n.status === 'dropped'} wrap="truncate-end">
              {label}
            </Text>
          </Button>
        )

        return [
          <Box key={`row-${n.id}`} flexDirection="row" flexWrap="nowrap" alignItems="center">
            {(linky ? lines(`lines-${n.id}`, lasts.slice(1), lasts.length === 0 ? undefined : isLast ? 'elbow' : 'tee', leaf) : undefined) ?? rail(`guide-${n.id}`, guide)}
            <Box key={`slot-${n.id}`} width={linky && Svg !== undefined && leaf && lasts.length > 0 ? 0 : STEP} flexShrink={0}>
              {!leaf &&
                (linky ? (
                  acts(`fold-${n.id}`, [{ label: folding === 'folded' ? '▸' : '▾', act: `fold/${n.id}`, run: () => fold(n.id) }])
                ) : (
                  <Button key={`fold-${n.id}`} plain dimColor label={folding === 'folded' ? '▸' : '▾'} onPress={() => fold(n.id)} />
                ))}
            </Box>
            <Box width={3} flexShrink={0} justifyContent="center">
              <Text color={color} dimColor={is_context}>{icon}</Text>
            </Box>
            {linky ? (
              <Box flexDirection="row" flexWrap="nowrap" flexShrink={1} minWidth={0} columnGap={1}>
                <Box flexShrink={0}>
                  {acts(`ref-${n.id}`, [
                    { label: n.id, act: `ref/${n.id}`, run: () => refer_to(n) },
                  ])}
                </Box>
                {!wrap_title && (
                  <Box flexShrink={1} minWidth={title_min} overflow="hidden">
                    {title_control}
                  </Box>
                )}
              </Box>
            ) : (
              // the drawing makes a column of a fragment, so the row's parts stand in a Box of their own
              <Box flexDirection="row" flexWrap="nowrap" flexShrink={1} minWidth={0}>
                <Box flexShrink={0} marginRight={1}>
                  <Button key={`ref-${n.id}`} plain dimColor label={n.id} onPress={() => refer_to(n)} />
                </Box>
                {!wrap_title && (
                  <Box flexShrink={1} minWidth={title_min} overflow="hidden">
                    {title_control}
                  </Box>
                )}
              </Box>
            )}
            {!wrap_title && words !== '' && (
              <Box key={`answer-${n.id}`} flexShrink={1} minWidth={0} marginLeft={1} overflow="hidden">
                <Text dimColor wrap="truncate-end">{words}</Text>
              </Box>
            )}
            {!wrap_title && late !== '' && <Text dimColor>{late}</Text>}
            {folded_more !== '' && <Text dimColor>{folded_more}</Text>}
            {controls.length > 0 && (
              <Box flexDirection="row" flexWrap="nowrap" flexShrink={0} gap={1} marginLeft={2}>
                {linky
                  ? acts(`acts-${uid_of(n)}`, controls.map(c => ({ label: c.label, act: `${c.key}/${uid_of(n)}`, run: () => press(c) })))
                  : controls.map(c => <Button key={`${c.key}-${uid_of(n)}`} plain dimColor label={c.label} onPress={() => press(c)} />)}
              </Box>
            )}
          </Box>,
          ...(wrap_title
            ? [
                <Box key={`row-title-${n.id}`} flexDirection="row" flexWrap="nowrap" alignItems="center">
                  {rail(`title-guide-${n.id}`, body)}
                  <Box width={STEP} flexShrink={0} />
                  <Box flexShrink={1} minWidth={title_min} overflow="hidden">
                    {title_control}
                  </Box>
                  {words !== '' && (
                    <Box key={`answer-${n.id}`} flexShrink={1} minWidth={0} marginLeft={1} overflow="hidden">
                      <Text dimColor wrap="truncate-end">{words}</Text>
                    </Box>
                  )}
                </Box>,
              ]
            : []),
          ...(isOpen
            ? [
                // indented to the row's title column; the border, not a guide line, marks it as the row's
                <Box key={`detail-${n.id}`} flexDirection="row" flexWrap="nowrap" paddingLeft={STEP * (body.length + 1)}>
                  <Box
                    flexDirection="column"
                    gap={1}
                    paddingX={1}
                    paddingY={1}
                    marginY={1}
                    flexShrink={1}
                    flexGrow={1}
                    minWidth={0}
                    borderStyle="round"
                    borderColor={is_open_decision(n) ? 'warning' : HALON.border}
                  >
                    {details(n, place)}
                  </Box>
                </Box>,
              ]
            : []),
          ...(folding === 'folded' ? [] : rows(below, [...lasts, isLast])),
        ]
      })
      if (hidden === '') return drawn_lines
      return [
        ...drawn_lines,
        <Box key={`hidden-${lasts.length}-${drawn_rows.length}`} flexDirection="row">
          {rail(`hidden-guide-${lasts.length}-${drawn_rows.length}`, [...lead, ...(lasts.length === 0 ? [] : [' └─'])])}
          <Text dimColor>{lasts.length === 0 ? hidden : ` ${hidden}`}</Text>
        </Box>,
      ]
    }
    const tree_rows = rows(level, [])
    row_presses.drawn(new Set(drawn_rows), drawnAt)

    const new_note_kind = await read($, noteKind)
    const sessionId = CAPS.sessionIds ? await $.session.id().catch(() => '') : ''
    const peer = CAPS.sessionIds && sessionId !== '' ? await peer_of($, sessionId, now) : { name: '', address: '' }

    // The companion view (docs/companion.md): in VS Code, while it shows this session, this pane
    // steps aside to one line; elsewhere, or on request, it stays whole
    const link = await read($, companion)
    const here = await read($, showHere)
    const mine = await plugin_version($)
    const mismatch =
      link.linked && !same_release(mine, link.extensionVersion) ? (
        <Text key="companion-mismatch" color="warning">
          {`The LLM Manager extension is ${link.extensionVersion} and this plugin ${mine}: update the ${compare_versions(mine, link.extensionVersion) < 0 ? 'plugin' : 'extension'} so the two match.`}
        </Text>
      ) : undefined
    const enforcement = await enforcement_pane($, GUARDS)
    const standing = enforcement_lines(enforcement, now)
    const enforcement_switch = (label: string) => (
      <Button key="enforcement-switch" variant="secondary" label={label} onPress={() => switch_enforcement($, !enforcement.is_on)} />
    )
    // above everything else while enforcement is on, in every form of this pane
    const enforcement_strip = enforcement.is_on ? (
      <Box key="enforcement" flexDirection="column" borderStyle="round" borderColor={standing.some(line => line.kind !== 'refusing') ? 'warning' : HALON.border} backgroundColor={HALON.card} paddingX={2}>
        {standing.map((line, i) => (
          <Text key={`enforcement-line-${i}`} bold={line.kind === 'unlocked'} color={line.kind === 'unlocked' ? 'warning' : line.kind === 'guard_off' ? 'error' : undefined}>{line.text}</Text>
        ))}
        <Box flexDirection="row" columnGap={2} flexWrap="wrap">
          {can_unlock(enforcement) && <Button key="enforcement-unlock" variant="secondary" label="Unlock this session" onPress={() => unlock_session($, sessionId)} />}
          {enforcement_switch('Turn off')}
        </Box>
      </Box>
    ) : undefined
    const unlock_times = unlocks_text(await unlocks_made($), now)

    const kept_words = await read($, undelivered)
    const undelivered_strip =
      kept_words.length > 0 ? (
        <Box key="undelivered-list" flexDirection="column" gap={1}>
          {kept_words.map(entry => (
            <Box key={`undelivered-${entry.id}`} flexDirection="column" gap={1} borderStyle="round" borderColor="warning" backgroundColor={HALON.card} paddingX={2} paddingY={1}>
              <Text color="warning">{entry.said}</Text>
              <Text>{entry.text}</Text>
              <Box flexDirection="row" gap={1}>
                <Button key={`undelivered-copy-${entry.id}`} variant="secondary" label="Copy" onPress={() => copy_text($, entry.text, 'your text')} />
                <Button
                  key={`undelivered-dismiss-${entry.id}`}
                  variant="secondary"
                  label="Put away"
                  onPress={() => update($, undelivered, list => list.filter(x => x.id !== entry.id))}
                />
              </Box>
            </Box>
          ))}
        </Box>
      ) : undefined

    if (e.surface === 'vscode' && link.linked && !here) {
      return (
        <Box flexDirection="column" paddingX={1} paddingY={1} gap={1} backgroundColor={HALON.frame}>
          <Text>This conversation's pane is in the LLM Manager view, in the right-hand sidebar.</Text>
          {mismatch}
          {enforcement_strip}
          {undelivered_strip}
          <Box flexDirection="row" gap={1}>
            <Button key="show-here" variant="secondary" label="Show it here too" onPress={async () => (await update($, showHere, () => true), await place_pane($))} />
          </Box>
        </Box>
      )
    }
    const offer =
      e.surface === 'vscode' && !link.linked && (await read($, offerExtension)) ? (
        <Box key="card-extension" flexDirection="column" gap={1} borderStyle="round" borderColor="suggestion" backgroundColor={HALON.card} paddingX={2} paddingY={1}>
          <Text bold>Get the LLM Manager view for VS Code</Text>
          <Text>A view in the right-hand sidebar with this pane's tree, decisions and notes, drawn with the editor's own look.</Text>
          <Box flexDirection="row" gap={1}>
            <Button key="extension-install" variant="primary" label="Install" onPress={() => install_extension($)} />
            <Button key="extension-decline" variant="secondary" label="No thanks" onPress={() => decline_extension($)} />
          </Box>
        </Box>
      ) : undefined

    return (
      <Box flexDirection="column" paddingX={1} paddingY={1} gap={1} backgroundColor={HALON.frame}>
        {offer}
        {mismatch}
        {undelivered_strip}
        {e.surface === 'vscode' && link.linked && here && (
          <Box key="companion-here" flexDirection="row" gap={1} alignItems="center">
            <Text dimColor>Also in the LLM Manager view.</Text>
            <Button key="show-only-there" plain dimColor label="Show it only there" onPress={async () => (await update($, showHere, () => false), await place_pane($))} />
          </Box>
        )}
        <Box flexDirection="row" columnGap={2} rowGap={1} flexWrap="wrap">
          <Button key="sync-tasks" variant="secondary" label="Sync tasks" onPress={() => sync_tasks($)} />
          <Button key="summarize" variant="secondary" label="Summarize" onPress={() => summarize($)} />
          <Button key="proceed" variant="secondary" label="Proceed" onPress={() => proceed($)} />
          {CAPS.siblingSessions === true && <Button key="hand-off" variant="secondary" label="Hand off" onPress={() => hand_off_pressed($)} />}
          <Button key="finalize" variant="primary" label="Finalize" onPress={() => finalize($)} />
          {CAPS.deleteConversation &&
            ((await read($, askDelete)) ? (
              <Box flexDirection="row" gap={1} alignItems="center">
                <Text color="error">Delete this conversation?</Text>
                <Button key="delete-yes" variant="secondary" label="Delete" onPress={() => delete_conversation($)} />
                <Button key="delete-no" plain dimColor label="Cancel" onPress={() => update($, askDelete, () => false)} />
              </Box>
            ) : (
              <Button key="delete" variant="secondary" label="Delete" onPress={() => update($, askDelete, () => true)} />
            ))}
        </Box>
        {enforcement_strip}
        {open_decisions.length > 0 && (
          <Box key="waiting-on-you" flexDirection="column" borderStyle="round" borderColor="warning" backgroundColor={HALON.card} paddingX={2}>
            <Text bold color="warning">{`${DECISION_ICON} ${open_decisions.length === 1 ? '1 decision waits on you' : `${open_decisions.length} decisions wait on you`}`}</Text>
            {open_decisions.map(d => (
              <Button key={`go-to-${uid_of(d)}`} plain label={short(`${d.id} ${d.title}`, Math.max(10, tree_width))} onPress={() => go_to($, d)} />
            ))}
          </Box>
        )}
        {staged.length > 0 && (
          <Box key="card-delete" flexDirection="column" gap={1} borderStyle="round" borderColor="error" backgroundColor={HALON.card} paddingX={2} paddingY={1}>
            <Text bold color="error">
              {`${HOST.agentName} asks to delete ${delete_request(state)}`}
            </Text>
            {state.items
              .filter(i => staged.includes(i.id))
              .map(i => (
                <Text key={`staged-${i.id}`} wrap="truncate-end">
                  <Text dimColor>{i.id}</Text> {short(item_title(i))}
                </Text>
              ))}
            <Box flexDirection="row" gap={1}>
              <Button key="delete-tasks-yes" variant="primary" label="Delete" onPress={() => delete_tasks($, staged_uids(state))} />
              <Button key="delete-tasks-no" variant="secondary" label="Keep" onPress={() => keep_tasks($)} />
            </Box>
          </Box>
        )}
        {issues !== undefined && to_file.length > 0 && (
          <Box key="card-issues" flexDirection="column" gap={1} borderStyle="round" borderColor={issues.isPublic ? 'warning' : 'suggestion'} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
            <Text bold>{`File left-open items as issues on ${issues.repo}?`}</Text>
            {issues.isPublic && <Text color="warning">This repository is public: anyone can read the item, its steps and its notes.</Text>}
            {to_file.map(i => {
              const ticked = issues.ticked.includes(i.uid as number)
              const notes = related_notes(state, i).map(n => n.id)
              return (
                <Button
                  key={`issue-tick-${i.uid}`}
                  plain
                  label={`${ticked ? '☑' : '☐'} ${i.id} ${short(i.title)}${notes.length === 0 ? '' : ` (with ${notes.join(', ')})`}`}
                  onPress={() => act($, { type: 'tickIssue', uid: i.uid as number, on: !ticked })}
                />
              )
            })}
            <Box flexDirection="row" gap={1}>
              <Button key="issues-file" variant="primary" label={`File ${to_file.filter(i => issues.ticked.includes(i.uid as number)).length}`} onPress={() => act($, { type: 'fileIssues', repo: issues.repo })} />
              <Button key="issues-none" variant="secondary" label="File none" onPress={() => act($, { type: 'keepIssues' })} />
            </Box>
          </Box>
        )}
        <Box key="card-tasks" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" flexWrap="wrap">
            <Box flexDirection="row" columnGap={2} rowGap={1} flexWrap="wrap">
              <Text color={COLOR.active}>● {count(tree, 'active')} active</Text>
              <Text color="warning">◐ {count(tree, 'waiting')} waiting</Text>
              <Text>○ {count(tree, 'open')} open</Text>
              <Text color="success">✓ {count(tree, 'done')} done</Text>
            </Box>
            <Box key="tree-controls" flexDirection="row" columnGap={2} flexWrap="wrap">
              {CAPS.autoCompact && (
                <Button
                  key="auto-compact"
                  plain
                  dimColor
                  label={(await read($, autoCompact)) ? 'Auto-compact: on' : 'Auto-compact: off'}
                  onPress={() => update($, autoCompact, v => !v)}
                />
              )}
              {CAPS.autoCompact && (await read($, autoCompact)) && (
                <Select
                  key="compact-depth"
                  label="after "
                  value={String(await read($, compactDepth))}
                  options={COMPACT_DEPTHS}
                  onSelect={value => update($, compactDepth, () => Number(value))}
                />
              )}
              <Select
                key="max-depth"
                label="nest "
                value={String(state.maxDepth ?? MAX_DEPTH)}
                options={MAX_DEPTHS}
                onSelect={value => write_tasks($, s => ({ ...s, maxDepth: Number(value) }))}
              />
              <Button
                key="auto-close"
                plain
                dimColor
                label={(await read($, autoClose)) ? 'Auto-close: on' : 'Auto-close: off'}
                onPress={() => update($, autoClose, v => !v)}
              />
              <Select key="kind-filter" label="show " value={filter} options={filter_options(state.items)} onSelect={value => update($, kindFilter, was => (is_kind_filter(value) ? value : was))} />
              {filter === 'everything' && [
                <Button key="fold-all" plain dimColor label={isAllFolded ? 'Expand all' : 'Collapse all'} onPress={() => fold_all()} />,
                <Button key="expand-open" plain dimColor label="Expand open" onPress={() => expand_open()} />,
                <Button
                  key="toggle-done"
                  plain
                  dimColor
                  label={all ? 'Hide done' : 'Show done'}
                  onPress={async () => {
                    const show = !(await read($, showDone))
                    await update($, showDone, () => show)
                    await update($, hiddenStatuses, () => (show ? [] : ['done', 'dropped']))
                  }}
                />,
              ]}
              {(filter === 'decisions' || filter === 'open_decisions') && [
                <Button key="show-decisions" plain dimColor label="Expand all" onPress={show_decisions(filter === 'decisions' ? 'expand' : 'open')} />,
                <Button key="hide-decisions" plain dimColor label="Collapse all" onPress={show_decisions('collapse')} />,
              ]}
              {filter === 'decisions' && <Button key="show-open-decisions" plain dimColor label="Expand open" onPress={show_decisions('open')} />}
            </Box>
          </Box>
          {filter !== 'everything' && (
            <Box key="filtered" flexDirection="row" columnGap={2} flexWrap="wrap">
              <Text dimColor>{level.lines.length === 0 ? NOTHING_FOUND[filter] : FILTER_HINT}</Text>
              <Button key="show-everything" plain label="Show everything" onPress={() => update($, kindFilter, () => 'everything')} />
            </Box>
          )}
          {tree.length === 0 && filter === 'everything' && <Text dimColor>Nothing here yet; {HOST.agentName} adds tasks, decisions and notes as the conversation goes.</Text>}
          {tree_rows.length > 0 && <Box flexDirection="column">{tree_rows}</Box>}
          <Input key="new-task" placeholder="New task, or a GitHub issue link" submitLabel="add" onSubmit={text => add_task($, text)} />
          <Box key="note-add" flexDirection="row" gap={1} alignItems="center">
            <Box width={14} flexShrink={0}>
              <Select
                key="note-kind"
                value={new_note_kind}
                options={[
                  { value: 'note', label: 'Note' },
                  { value: 'decision', label: 'Decision' },
                ]}
                onSelect={value => update($, noteKind, () => value as NoteKind)}
              />
            </Box>
            <Box flexGrow={1} minWidth={0}>
              <Input key="note-input" placeholder={new_note_kind === 'decision' ? 'Record a decision' : 'Add a note'} submitLabel="add" onSubmit={text => add_note($, text)} />
            </Box>
          </Box>
        </Box>
        {CAPS.mcpControl === true && (
          <Box key="card-mcp" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
            {heading('mcp', 'MCP servers')}
            {!shut_sections.includes('mcp') && (
              <Box key="mcp-tools" flexDirection="row" gap={2} alignItems="center" justifyContent="space-between">
                <Button
                  key="mcp-off-at-start"
                  plain
                  label={`Off at start: ${mcp_prefs.offAtStart ? 'on' : 'off'}`}
                  onPress={() => mcp_settings_set($, s => ({ ...s, offAtStart: !s.offAtStart }))}
                />
                {mcp_list.some(sv => sv.status === 'on') && <Button key="mcp-all-off" variant="secondary" label="All off" onPress={() => mcp_all_off($, false)} />}
              </Box>
            )}
            {!shut_sections.includes('mcp') && mcp_list.length === 0 && <Text dimColor>No MCP servers seen in this session.</Text>}
            {!shut_sections.includes('mcp') &&
              mcp_list.map(sv => {
                const starts = mcp_prefs.startOn.includes(sv.name)
                return (
                  <Box key={`mcp-${sv.name}`} flexDirection="row" gap={2} alignItems="center">
                    <Box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column">
                      <Text wrap="truncate-end">{sv.name}</Text>
                      <Text dimColor size="caption">{mcp_status_label(sv)}</Text>
                    </Box>
                    {mcp_prefs.offAtStart && (
                      <Box flexShrink={0}>
                        <Button
                          key={`mcp-start-${sv.name}`}
                          plain
                          dimColor={!starts}
                          label={starts ? '★ starts on' : '☆ starts off'}
                          onPress={() => mcp_settings_set($, s => ({ ...s, startOn: starts ? s.startOn.filter(x => x !== sv.name) : [...s.startOn, sv.name] }))}
                        />
                      </Box>
                    )}
                    <Box width={RIGHT} flexShrink={0}>
                      <Button
                        key={`mcp-switch-${sv.name}`}
                        variant="secondary"
                        label={sv.status === 'on' ? '\u00a0Switch off\u00a0' : '\u00a0Switch on\u00a0'}
                        onPress={() => mcp_switch($, sv.name, sv.status !== 'on')}
                      />
                    </Box>
                  </Box>
                )
              })}
          </Box>
        )}
        {CAPS.usageBars && (
          <Box key="card-usage" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
            {heading('usage', 'Usage')}
            {!shut_sections.includes('usage') && (
              <Box key="usage-context" flexDirection="row" gap={2} alignItems="flex-end">
                <Box flexGrow={1} minWidth={0}>
                  <Progress
                    label="Context"
                    value={Math.min(fill.percent ?? 0, 100)}
                    max={100}
                    valueText={fill.percent === undefined ? '—' : `${fill.percent}%`}
                    color={(fill.percent ?? 0) >= 80 ? 'error' : (fill.percent ?? 0) >= 60 ? 'warning' : 'success'}
                  />
                </Box>
                <Box width={16} flexShrink={0}>
                  <Text dimColor>{fill.tokens === undefined || fill.window === 0 ? '' : `${kilo(fill.tokens)} / ${kilo(fill.window)} tokens`}</Text>
                </Box>
                <Box width={RIGHT} flexShrink={0}>
                  {/* a Button takes no width: no-break spaces widen it to the dropdowns below */}
                  <Button key="compact-now" variant="secondary" label={'\u00a0\u00a0Compact\u00a0\u00a0'} onPress={() => compact_now($)} />
                </Box>
              </Box>
            )}
            {!shut_sections.includes('usage') && windows.length === 0 && (
              <Text dimColor>No usage reading yet; it arrives with the next response.</Text>
            )}
            {!shut_sections.includes('usage') &&
              windows.map(w => {
                const limit = limits[threshold_kind(w.kind)]
                return (
                  <Box key={`usage-${w.kind}`} flexDirection="row" gap={2} alignItems="flex-end">
                    <Box flexGrow={1} minWidth={0}>
                      <Progress
                        label={usage_label(w.kind)}
                        value={Math.min(w.percentUsed, 100)}
                        max={100}
                        valueText={`${w.percentUsed}%`}
                        color={w.percentUsed >= limit ? 'error' : w.percentUsed >= limit - 20 ? 'warning' : 'success'}
                      />
                    </Box>
                    <Box width={16} flexShrink={0}>
                      <Text dimColor>{until(w.resetsAt, now)}</Text>
                    </Box>
                    {w.kind === 'five_hour' ? ask_at('session') : w.kind === 'seven_day' ? ask_at('weekly') : <Box width={RIGHT} flexShrink={0} />}
                  </Box>
                )
              })}
          </Box>
        )}
        {CAPS.sessionIds && sessionId !== '' && (
          <Box key="card-session" flexDirection="column" gap={1} borderStyle="round" borderColor={HALON.border} backgroundColor={HALON.card} paddingX={2} paddingY={1}>
            {heading('session', 'Session')}
            {!shut_sections.includes('session') && (
              <Box flexDirection="column" gap={1}>
                {!enforcement.is_on && (
                  <Box key="enforcement-row" flexDirection="row" alignItems="center" justifyContent="space-between" gap={2}>
                    <Text dimColor>Enforcement is off</Text>
                    <Box flexShrink={0}>{enforcement_switch('Turn on')}</Box>
                  </Box>
                )}
                {unlock_times !== '' && (
                  <Box key="unlocks-row" flexDirection="row" gap={1}>
                    <Text dimColor>Unlocked at</Text>
                    <Text>{unlock_times}</Text>
                  </Box>
                )}
                <Box key="session-id-row" flexDirection="row" alignItems="center" justifyContent="space-between" gap={2}>
                  <Box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
                    <Text dimColor>Session ID</Text>
                    <Text mono wrap="truncate-end">{sessionId}</Text>
                  </Box>
                  <Box flexShrink={0}>
                    <Button key="copy-session-id" variant="secondary" label="Copy" onPress={() => copy_text($, sessionId, 'session ID')} />
                  </Box>
                </Box>
                {peer.name !== '' && (
                  <Box key="peer-name-row" flexDirection="row" alignItems="center" justifyContent="space-between" gap={2}>
                    <Box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
                      <Text dimColor>Peer name</Text>
                      <Text mono wrap="truncate-end">{peer.name}</Text>
                    </Box>
                    <Box flexShrink={0}>
                      <Button key="copy-peer-name" variant="secondary" label="Copy" onPress={() => copy_text($, peer.name, 'peer name')} />
                    </Box>
                  </Box>
                )}
                {peer.address !== '' && (
                  <Box key="peer-address-row" flexDirection="row" alignItems="center" justifyContent="space-between" gap={2}>
                    <Box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
                      <Text dimColor>Peer address</Text>
                      <Text mono wrap="truncate-end">{peer.address}</Text>
                    </Box>
                    <Box flexShrink={0}>
                      <Button key="copy-peer-address" variant="secondary" label="Copy" onPress={() => copy_text($, peer.address, 'peer address')} />
                    </Box>
                  </Box>
                )}
              </Box>
            )}
          </Box>
        )}
        <Text dimColor size="caption">Click an id to reference it, a title for its details, ▾ to fold its children.</Text>
      </Box>
    )
  })

  if (CAPS.gitToolHooks) {
    on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
      const ran = await next(e)
      const isSubagent = (e as { agentId?: string }).agentId !== undefined

      // a command left running in the background gets a task that closes when it ends (main session only: subagents add no rows)
      const bg = (ran.result as { backgroundTaskId?: string } | undefined)?.backgroundTaskId
      const isTracked = ran.deny === undefined && ((!isSubagent && bg !== undefined && bg !== '') || /\b(git|gh)\b/.test(e.command))
      if (!isTracked || (await restore_or_refuse($)) !== undefined) return ran
      if (!isSubagent && ran.deny === undefined && bg !== undefined && bg !== '') {
        const said = ((e as { description?: string }).description ?? '').trim()
        const label = said !== '' ? said : `Run ${e.command.split('\n')[0]!.slice(0, 70)}`
        await write_tasks($, s => {
          if (by_ref(s.items, `bg:${bg}`) !== undefined) return s
          const focus = focus_of(s.items)
          return apply(s, [{ op: 'add', ...(focus === undefined ? {} : { parent: focus }), title: label, status: 'active', note: 'running in the background', ref: `bg:${bg}` }], HOST.defaultAuthor).state
        })
      }

      if (ran.deny === undefined && /\b(git|gh)\b/.test(e.command)) {
        const out = ran.result as { stdout?: string; stderr?: string } | undefined
        const output = `${out?.stdout ?? ''}\n${out?.stderr ?? ''}\n${ran.text ?? ''}`
        const home = await home_of($)
        const cwd = await $.session.cwd().catch(() => '/')
        const steps = steps_of(e.command, cwd, home)
        const facts = await facts_of($, steps, home)
        const hasFailed = ran.isError === true
        const before = await read($, tasks)
        const after = track(before, steps, output, facts, hasFailed, { settleOnly: isSubagent })

        if (JSON.stringify(after) !== JSON.stringify(before)) {
          await write_tasks($, s => track(s, steps, output, facts, hasFailed, { settleOnly: isSubagent }))
          // a pull request this command merged is said in the conversation, as a poll's merge is
          for (const item of after.items) {
            const was = before.items.find(i => i.id === item.id)
            if (item.ref?.startsWith('pr:') === true && item.status === 'done' && was !== undefined && was.status !== 'done') {
              dbg($, 'settle', `${item.id} ${item.ref} → done: ${item.note} (from the command)`)
              await tell($, `${item.id} (${item.title}) is now done: ${item.note}.`)
            }
          }
        }
        await clean($, false)
      }

      return ran
    })
  }
}
