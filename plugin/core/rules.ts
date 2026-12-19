import type { HostProfile } from './capabilities.ts'
import { CLAUDE_CODE_HOST } from './capabilities.ts'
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
    '  host switches once), remove worktrees and branches, and leave nothing uncommitted.',
    '- No new ideas, refactors, cleanups or scope growth; fix only what blocks landing, and note anything',
    '  else as a deliberately left-open item instead of starting it.',
    '- Keep replies to results and the one thing the person must act on.',
    '- Close every item in the pane as its action lands, mark skipped ones dropped with the reason in their',
    '  note, and record each decision as a note; every item left open says in its note why.',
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

// What a note is for and how one is written: said in the tool description and to every subagent
export const NOTE_FORM =
  'Each note stands alone for a reader with none of this conversation: full sentences, exact names and values, ' +
  'where the thing lives (path#L12), and for a decision its reason and what it ruled out. ' +
  'What was read to get there is throwaway: file contents, command output and search results are not notes; ' +
  'note the conclusion and where to find it again.'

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

export const TOOL_DESCRIPTION = [
  "Keeps the conversation's task tree, shown to the person in the always-open conversation pane.",
  'Every request from the person is a top-level item, unless it continues an earlier one, when it goes',
  'under that item. Group related work under what triggered it: a step goes under the task it serves, a',
  'fix found while testing goes under that test step, a follow-up under the item it follows, a question',
  'under the step that raised it. Nest as deep as the causes go rather than flattening related items',
  'into siblings, and move a misplaced item with update and parent (\'\' for the top level) and position.',
  'Every question or choice for the',
  'person is a decision item with options and an explanation: the full prose the person needs to choose,',
  'since text written in the chat may not be on their screen: the context and what you found, what each',
  'option means and costs, and which you recommend and why, in as many paragraphs as it takes (separate',
  'them with blank lines). The person answers from the pane and the answer arrives as a message naming',
  'the id.',
  'Descriptions, explanations, notes and comments are markdown the pane draws in full: tables, code,',
  'links (a URL opens in the browser; a file path, absolute or ~/, or a markdown link to a path relative',
  'to the working directory, with #L12 for a line, links to the file in the editor; a picture path is',
  'drawn as the picture), images',
  '(![alt](path or https URL)) and ```mermaid or ```svg diagrams.',
  'Show each decision visually where a picture says it faster than prose, both the open choice and the',
  'decision once made: before/after screenshots of a UI change, a mermaid diagram of the architecture as',
  'it is and as proposed (or one diagram with the change marked), a small table comparing the options.',
  'Keep each visual concise, labelled and readable at a glance, and skip it where words are clearer.',
  'Keep it current as work happens: add items when they appear, set status active while working on',
  'one, waiting when it waits on the person or on CI, done or dropped when finished, and put commit',
  'hashes, PR numbers or the blocker in note. An id is its place: T.1 is the first top-level task, T.3.6.5',
  'the fifth child of the sixth child of T.3; a decision takes D for T (D.2.2). A move, an add with position, or a confirmed delete',
  'renumbers what follows; the answer lists each rename (renumbered T.4 → T.3), ids that texts in the pane',
  'mention are rewritten, and an id read before is stale after one. Refer to items by id in replies. Notes hold what is not a task: findings, context, and decisions',
  'once made (op note with kind decision). The notes are the memory of this work and the conversation is not: a compaction can',
  'replace the conversation at any moment with a summary that drops what it likes, while the pane outlives every compaction.',
  'So save as you go, not at the end: the moment you learn something later work depends on, write the note in that same step,',
  'before the next tool call. That is a finding and its evidence, a cause, a constraint, how something works, a command, id or',
  'number that took effort to get, what the person said they want, a decision, and what was tried and failed.',
  NOTE_FORM,
  'Rewrite a note that turned out wrong instead of adding a second one. Before setting a task done, note what it taught: closing a',
  'task can compact the conversation. After a compaction work from the pane (read it with a call with no ops if it was not',
  'handed to you). Give each note a short title and its body in text, and file related notes',
  'under one another by topic (parent: a note id), so the notes read as a tree sorted by topic: N.2.1 is the first note',
  'under N.2. Reorganize them as topics emerge: update a note with parent moves it, and the notes under it, there',
  "('' for the top level). op remove deletes a note with the notes under it; update with a note id rewrites its title",
  'from title and its text from note. Finished or abandoned work is marked done or dropped, not deleted;',
  'op delete with ids (several at once is fine) asks the person to delete items, each with everything',
  'under it, for clutter or mistakes: they stay until the person presses Delete in the pane, and the',
  'outcome arrives as a message. Each call takes a list of ops and answers the ids, the outline and',
  'the notes; a call with no ops reads the pane, the conversation state to read at its start and at the',
  'end of each task.',
  'A task that waits on something outside can watch it: watch takes a pull request, an Actions run, or every run on a commit or tag, and the plugin checks it every minute and sets the status and note itself (done when it passes or merges, open with the failure, dropped when closed). git push, gh pr create and gh release create in Bash, and a command run in the background, add such a task on their own.',
].join(' ')

export function build_tool_schema(options: { opsRequired?: boolean; includeSessionId?: boolean; author?: string } = {}) {
  const { opsRequired = true, includeSessionId = false, author = 'claude' } = options
  const properties: Record<string, unknown> = {
    ops: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          op: { type: 'string', enum: ['add', 'update', 'note', 'remove', 'delete'] },
          text: { type: 'string', description: 'note: the note body, shown when its row is expanded (markdown, images and diagrams drawn)' },
          id: { type: 'string', description: 'update: the item to change; remove: the note to delete' },
          ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'delete: the items to delete, each with its subtree, once the person confirms in the pane',
          },
          parent: {
            type: 'string',
            description: "add: the item that triggered this one, absent only for a new request; note: the note to file it under, by topic; update: move it (a task or a note) under this item, '' for the top level",
          },
          position: {
            type: 'number',
            description: 'add or update: its place among its siblings, 1 for first; absent, last (an update with it reorders)',
          },
          kind: {
            type: 'string',
            enum: ['task', 'decision', 'note'],
            description: 'add: task or decision; note: note or decision',
          },
          title: { type: 'string', description: 'a short line; for a note, its title' },
          description: {
            type: 'string',
            description: 'what it is and why, shown when the row is expanded (markdown, images and diagrams drawn)',
          },
          status: { type: 'string', enum: [...STATUSES] },
          note: { type: 'string', description: 'commit hash, PR, blocker or the answer, shown beside the title' },
          watch: {
            type: 'string',
            description:
              "add or update: something outside the plugin checks on its own and reports in the item's status and note, so you need not poll it: pr:owner/repo#12, run:owner/repo/<run id>, ci:owner/repo@<sha or tag> (every Actions run on it), or a pull request or run URL; '' stops watching",
          },
          comment: {
            type: 'string',
            description: "update: a comment kept in the item's thread: your reply, or with by person the person's own words",
          },
          by: {
            type: 'string',
            enum: ['person', author],
            description:
              "update with comment: who said it. person records the person's answer or words given in the chat, quoted as said, so the pane shows them as theirs; absent, the comment is yours",
          },
          options: { type: 'array', items: { type: 'string' }, description: 'decision: the choices offered' },
          explanation: {
            type: 'string',
            description:
              'decision: the full prose behind the choice: context, findings, what each option means and costs, your recommendation; paragraphs separated by blank lines; markdown, with a screenshot, mermaid diagram or table where it shows the choice faster',
          },
        },
        required: ['op'],
      },
    },
  }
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

export const TOOL_SCHEMA = build_tool_schema({ opsRequired: true })
