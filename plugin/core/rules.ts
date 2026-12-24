import type { HostProfile } from './capabilities.ts'
import { CLAUDE_CODE_HOST } from './capabilities.ts'
import { GUIDE_TOPICS, NOTE_FORM } from './guide.ts'
import { pane_text, working_item } from './tree.ts'
import type { Item, Tasks } from './types.ts'
import { STATUSES } from './types.ts'

export function finalize_rules(host: HostProfile = CLAUDE_CODE_HOST): string {
  return [
    '# Finalize',
    'The person pressed Finalize: bring the conversation to a close in as few steps as possible.',
    '- Start at once with the sweep: read the pane (a `tasks` call with no ops), whose open items and',
    '  decisions are the starting list; add every action not yet taken and decision not yet made in this',
    '  conversation that it misses, plus `git status` (uncommitted changes always count), unpushed commits,',
    '  open PRs and leftover worktrees or branches of yours. Only this conversation, this repo and your own',
    "  worktree count, never another worktree's changes or anything the person did not name.",
    `- Batch the decisions: ${host.questionToolName} with up to four questions per call, as many calls as it takes`,
    '  and never dropping or merging items to fit, asked once up front rather than one by one. Every item',
    '  gets real choices phrased as the action ("commit them", "leave them in the tree"), including one to',
    '  skip it; a pick is the go-ahead, so carry out every pick without asking again.',
    '- Batch the actions: one commit per finished piece, land them together (merge PRs together so a',
    '  host switches once), do the cleanup tasks under each worktree and branch (land, fast-forward, remove,',
    '  delete), and leave nothing uncommitted.',
    '- No new ideas, refactors, cleanups or scope growth; fix only what blocks landing, and note anything',
    '  else as a deliberately left-open item instead of starting it.',
    '- Keep replies to results and the one thing the person must act on.',
    '- Close every item in the pane as its action lands, mark skipped ones dropped with the reason in their',
    '  note, and record each decision as a note; every item left open says in its note why.',
    '- If items stay open on purpose, offer them as GitHub issues once everything else is closed: op file with',
    '  their ids (guide: issues), then end the turn; the person ticks which in the pane and the answer arrives as',
    '  a message. Go straight on when it is skipped (no repository, issues turned off, nothing to file).',
    '- Once nothing is left, ask nothing further and do not offer to delete the conversation; print exactly',
    '  this banner in a fenced code block, and no summary, since the pane holds it:',
    '  ╔══════════════════════════════════════╗',
    '  ║          ALL WORK COMPLETED          ║',
    '  ║     You may delete this session      ║',
    '  ╚══════════════════════════════════════╝',
  ].join('\n')
}

export const FINALIZE_RULES = finalize_rules(CLAUDE_CODE_HOST)

export const SUMMARIZE_PROMPT = [
  'The person pressed Summarize in the conversation pane. Read the pane first (a tasks call with no ops), and',
  'git status in any repo this conversation changed; change no code, files or task statuses. Then print, short',
  'and in this order:',
  '**About**: what this whole session was about, in one or two sentences.',
  '**Done**: what was finished, one line each, with commits and PRs.',
  '**Open**: every open or waiting task and every open decision, by id, each with what it waits on.',
  '**Next**: one line recommending the single thing to do next, and why.',
  'The person asked for this summary, so print it even where other rules leave summaries to the pane.',
].join(' ')

export const PROCEED_PROMPT = [
  'The person pressed Proceed in the conversation pane: carry out the next step you most recently recommended',
  '(the Next line of your last summary, or the recommendation that ended your last reply) now, without asking',
  'again. If you recommended none, take the most pressing open item in the pane, name it in one line, and do it.',
  'Record it in the pane as active and keep it current as usual.',
].join(' ')

export const HANDOFF_PROMPT = [
  'The person pressed Hand off in the conversation pane: move work out of this session into sibling sessions.',
  'Read the pane first (a tasks call with no ops). Pick the open tasks that can go on without this conversation:',
  'not waiting on what this session is doing, not touching the same files or worktree, and described well enough',
  'in the pane and the notes for a reader who has never seen this conversation. Keep here the task in progress',
  'and anything tied to it. Hand off each independent piece of work to its own sibling with op handoff (guide:',
  'handoff): ids naming its tasks and the notes it needs, and text a self-contained first prompt. Save as notes',
  'first anything the picked work depends on that the pane lacks. Do not ask before handing off: the press is the',
  'go-ahead. Then say, one line per sibling, what went to it, and what stays here and why. If nothing is worth',
  'handing off, hand off nothing and say why in one line.',
].join(' ')

export const SYNC_PROMPT =
  'Update the task tree in the conversation pane to match the current state of this conversation: add missing tasks and steps, ' +
  'fix statuses and notes (commits, PRs, blockers), close what is finished, and add decisions for open questions. ' +
  'Then save as notes every finding, constraint and decision this conversation holds that the pane lacks, each written to stand alone, ' +
  'so that nothing the work depends on lives only in the conversation. Change no code.'

export function restored_pane_message(state: Tasks): string {
  return [
    '# Conversation pane, restored after a restart',
    'This is the state the person sees; keep updating it with the tasks tool.',
    '',
    ...pane_text(state),
  ].join('\n')
}

// What every compaction the plugin starts is told: the pane comes back whole, so the summary need not carry it
export const COMPACT_KEEP =
  'The conversation pane holds the task tree and the notes, and is handed back in full after this compaction, so do not repeat them. ' +
  "Keep what the open work needs and the pane lacks: the person's latest instructions as they said them, the step in progress and its next action, " +
  'and files changed but not yet committed. File contents, command output and search results can go.'
export const COMPACT_AFTER_TASK = `A task just finished. ${COMPACT_KEEP}`
export const COMPACT_ASKED = `The person asked to compact. ${COMPACT_KEEP}`

// After any compaction, the plugin's or the host's own, the pane is handed back whole
export function compacted_pane_message(state: Tasks): string {
  return [
    '# Conversation pane, after a compaction',
    'The conversation was compacted. Its summary may have dropped things; the pane below dropped nothing. Work from it: the tasks say what is open,',
    'the notes hold what was found and decided. Read a file again before relying on what it said, and keep saving what you learn as notes.',
    '',
    ...pane_text(state),
  ].join('\n')
}

// Agents that only read and search: they read the tree and add notes, and leave the tasks alone
export const READ_ONLY_AGENTS = new Set([
  'Explore',
  'Plan',
  'claude-code-guide',
  'statusline-setup',
  'research',
])

// What a subagent is told about the task tree as it starts
export function subagent_brief(
  items: Item[],
  agent_type: string,
  host: HostProfile = CLAUDE_CODE_HOST,
): string {
  const tool = host.tasksToolName
  if (READ_ONLY_AGENTS.has(agent_type)) {
    return [
      `[Conversation pane] The person's task tree and the notes are read with the ${tool} tool (a call with no ops). Read it before you search: a note may already hold the answer. Do not change the tasks.`,
      `Do save what you find, as you find it and not at the end: add each key finding as a note (op note, with a short title). Your context is thrown away when you finish and only your report goes back, so a finding that is not a note can be lost. ${NOTE_FORM}`,
    ].join('\n')
  }
  const item = working_item(items)
  const under = item
    ? `under item ${item.id} ("${item.title}")`
    : 'under the item your brief names, or at top level if it names none'
  return [
    `[Conversation pane] The person follows this work in a task tree, held by the ${tool} tool; a call with no ops reads it.`,
    `Record each step you take as a child ${under}: add it as active when you start it, and set it done, with its commit, PR or blocker in note, when it ends.`,
    `Save what you find and decide as notes (op note, with a short title), as you go and not at the end: your context is thrown away when you finish and only your report goes back, so a finding that is not a note can be lost. ${NOTE_FORM}`,
    'Leave the item you work under for the main session to close, and ask the person nothing there: report back instead.',
  ].join('\n')
}

export function tool_description(host: HostProfile = CLAUDE_CODE_HOST): string {
  return [...TOOL_DESCRIPTION_LINES, ...(host.capabilities.siblingSessions === true ? [HANDOFF_LINE] : [])].join(' ')
}

const HANDOFF_LINE = 'To hand work to a new session in its own tab, op handoff (guide: handoff).'

const TOOL_DESCRIPTION_LINES = [
  "Keeps the conversation's task tree and notes, shown to the person in the always-open conversation pane. The pane",
  'outlives every compaction and the conversation does not. Rules for every turn:',
  '(1) Every request from the person is a top-level task, unless it continues an earlier one, when it goes under that',
  'item; each step goes under the task it serves, nested as deep as the causes go. Keep it current as work happens:',
  'status active while working on one, waiting when it waits on the person or on CI, done or dropped when finished,',
  'with the commit, PR or blocker in note.',
  '(2) Every question or choice for the person is a decision item (kind decision) with options and an explanation,',
  'since text written in the chat may not be on their screen; the answer arrives as a message naming the id.',
  '(3) Notes are the memory of this work: save as you go, not at the end. The moment you learn something later work',
  'depends on, write the note in that same step; the conclusion and where to find it again, since file contents,',
  'command output and search results are not notes. Before setting a task done, note what it taught: closing a task',
  'can compact the conversation.',
  '(4) A call with no ops reads the pane: at the start, at the end of each task, and after a compaction if it was not',
  'handed to you. Refer to items by id (T.1, D.2.1, N.3).',
  'Each call takes a list of ops and answers what changed, the outline, and the notes by title; a note shows its body',
  'when the call writes it, or with read: [note ids].',
  'Details come with the first use of what they cover, or with guide: [topics]: tasks (nesting, moving, statuses),',
  'ids (numbering, renames), delete, watch (pull requests, CI runs), comments, decisions (explanation, options,',
  'visuals), notes (what to save, how to write and file them), format (markdown, file links, images, diagrams),',
  'issues (op file offers left-open work as GitHub issues, op import adds an issue as a task).',
]

export const TOOL_DESCRIPTION = tool_description(CLAUDE_CODE_HOST)

export function build_tool_schema(options: { opsRequired?: boolean; includeSessionId?: boolean; author?: string; handoff?: boolean } = {}) {
  const { opsRequired = true, includeSessionId = false, author = 'claude', handoff = false } = options
  const properties: Record<string, unknown> = {
    ops: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['add', 'update', 'note', 'remove', 'delete', 'file', 'import', ...(handoff ? ['handoff'] : [])] },
          text: { type: 'string', description: handoff ? "note: its body (markdown); handoff: the new session's first prompt" : 'note: its body (markdown)' },
          id: { type: 'string', description: 'update: item or note to change; remove: note to delete' },
          ids: {
            type: 'array',
            items: { type: 'string' },
            description: `delete: items to delete (guide: delete); file: items to offer as issues${handoff ? '; handoff: tasks and notes to hand over' : ''}`,
          },
          repo: { type: 'string', description: 'file: owner/repo (guide: issues)' },
          issue: { type: 'string', description: 'import: URL, owner/repo#12 or #12 (guide: issues)' },
          parent: {
            type: 'string',
            description: "add: the item that triggered it; note: topic note; update: move under it, '' for top level",
          },
          position: {
            type: 'number',
            description: 'place among siblings, 1 for first',
          },
          kind: {
            type: 'string',
            enum: ['task', 'decision', 'note'],
            description: 'add: task or decision; note: note or decision',
          },
          title: { type: 'string', description: 'a short line' },
          description: {
            type: 'string',
            description: 'what it is and why (markdown)',
          },
          status: { type: 'string', enum: [...STATUSES] },
          note: { type: 'string', description: 'commit, PR, blocker or answer' },
          watch: {
            type: 'string',
            description: "pr:owner/repo#12, run:owner/repo/<id>, ci:owner/repo@<ref>, issue:owner/repo#12 or a URL; '' stops (guide: watch)",
          },
          comment: {
            type: 'string',
            description: "update: a comment in the item's thread (guide: comments)",
          },
          by: {
            type: 'string',
            enum: ['person', author],
            description: 'person when quoting the person; absent, yours',
          },
          options: { type: 'array', items: { type: 'string' }, description: 'decision: the choices' },
          explanation: {
            type: 'string',
            description: 'decision: full prose to choose by (guide: decisions)',
          },
        },
        required: ['op'],
      },
    },
  }
  properties.guide = {
    type: 'array',
    items: { type: 'string', enum: [...GUIDE_TOPICS] },
    description: 'topics whose details to return',
  }
  properties.read = { type: 'array', items: { type: 'string' }, description: 'note ids whose bodies to return' }
  if (includeSessionId) {
    properties.sessionId = {
      type: 'string',
      description: 'optional conversation/session id; defaults to the active conversation',
    }
  }
  return {
    type: 'object',
    properties,
    ...(opsRequired ? { required: ['ops'] } : {}),
  }
}

export const TOOL_SCHEMA = build_tool_schema({ opsRequired: true, handoff: CLAUDE_CODE_HOST.capabilities.siblingSessions === true })
