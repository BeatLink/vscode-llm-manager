// The tasks tool's documentation as a tree: a short root (the tool description, rules.ts) that every
// request carries, and these leaves, which reach the model only when it uses what they cover (once a
// session, until a compaction) or asks for them with guide: [topics].
import { is_repo_op } from './repo.ts'
import type { Applied } from './tree.ts'
import type { Op } from './types.ts'

export const GUIDE_TOPICS = ['tasks', 'ids', 'delete', 'watch', 'comments', 'decisions', 'notes', 'format', 'issues', 'handoff', 'repository'] as const
export type GuideTopic = (typeof GUIDE_TOPICS)[number]

// What a note is for and how one is written: said in the notes guide and to every subagent
export const NOTE_FORM =
  'Each note stands alone for a reader with none of this conversation: full sentences, exact names and values, ' +
  'where the thing lives (path#L12), and for a decision its reason and what it ruled out. ' +
  'What was read to get there is throwaway: file contents, command output and search results are not notes; ' +
  'note the conclusion and where to find it again.'

export const GUIDES: Record<GuideTopic, string> = {
  tasks: [
    'Group related work under what triggered it: a step goes under the task it serves, a fix found while testing goes',
    'under that test step, a follow-up under the item it follows, a question under the step that raised it. Items nest',
    'only so many levels below a top task (the person sets how many, 4 to start with); one that lies deeper is refused, and the answer says where',
    'it fits. add takes parent (absent only for a new request), title, description (what it is and why, shown when the',
    "row is expanded), status and note. Once an agent has started, a new task names its section: parent, or '' for a",
    'request that is a section of its own; it is marked added later. Move a',
    "misplaced item with update and parent ('' for the top level) and position (1 for first; absent, last).",
    'Statuses: active while working on it, waiting when it waits on the person or on CI, open when not started,',
    'done or dropped when finished; finished or abandoned work is marked done or dropped, not deleted. One task is',
    'active at a time, its parents aside: a second one stays as it is until the first is done, waiting or open.',
  ].join(' '),
  ids: [
    'An id is its place: T.1 is the first top-level task, T.3.6.5 the fifth child of the sixth child of T.3. The',
    'letter gives the kind: T a task, D a decision (D.2.2), N a note (N.2.3 is the third item under T.2). A move, an add',
    'with position, a removed note or a confirmed delete renumbers what follows; the answer lists each rename (renumbered',
    'T.4 → T.3), ids that texts in the pane mention are rewritten, and an id read before is stale after one. Within one',
    'call every op names items by the ids from before the call, whatever the ops above it moved; an id that was free',
    'then is the item the call gave it to, by adding or moving it, and stays with that item for the rest of the call;',
    'given out twice, it is the later one. An item put at an earlier position gets an id that was taken, so give it its',
    'children in the next call. A note also has a number that never changes, its uid, shown as [note 17].',
  ].join(' '),
  delete: [
    'op delete with ids (several at once is fine) asks the person to delete items, each with everything under it, for',
    'clutter or mistakes: they stay until the person presses Delete in the pane, and the outcome arrives as a message.',
    'What comes under them after the request is no part of it and stays, under the nearest item above.',
    'Finished or abandoned work is marked done or dropped instead.',
  ].join(' '),
  watch: [
    'A task that waits on something outside can watch it: watch takes pr:owner/repo#12, run:owner/repo/<run id>,',
    "ci:owner/repo@<sha or tag> (every Actions run on it), issue:owner/repo#12, or a pull request, run or issue URL; '' stops watching. The plugin",
    'checks it every minute and sets the status and note itself (done when it passes or merges, open with the failure,',
    'dropped when closed), so do not poll it. git push, gh pr create and gh release create in Bash, and a command run',
    'in the background, add such a task on their own.',
  ].join(' '),
  comments: [
    "update with comment adds to the item's thread in the pane. Absent by, the comment is yours; with by person it",
    "records the person's answer or words given in the chat, quoted as said, so the pane shows them as theirs. A",
    'comment the person sends on an item arrives as a message naming its id: reply in its thread with comment as well',
    'as in the chat.',
  ].join(' '),
  decisions: [
    'A decision is added with kind decision, options (the choices) and explanation: the full prose the person needs',
    'to choose, since text written in the chat may not be on their screen: the context and what you found, what each',
    'option means and costs, and which you recommend and why, in as many paragraphs as it takes (separate them with',
    'blank lines). The person answers from the pane and the answer arrives as a message naming the id; then set it',
    'done with the answer in note. Show each decision visually where a picture says it faster than prose, both the',
    'open choice and the decision once made: before/after screenshots of a UI change, a mermaid diagram of the',
    'architecture as it is and as proposed (or one diagram with the change marked), a small table comparing the',
    'options. Keep each visual concise, labelled and readable at a glance, and skip it where words are clearer.',
    'Every recommendation or suggestion you make to the person is filed as a decision in the turn you make it, with what you recommend as the first option and taking no action as another: one left only in the chat is lost at the next compaction.',
  ].join(' '),
  notes: [
    'Notes hold what is not a task: findings and context. Save',
    'one in the same step you learn it, before the next tool call: a finding and its evidence, a cause, a constraint,',
    'how something works, a command, id or number that took effort to get, what the person said they want, and what was',
    `tried and failed. ${NOTE_FORM} Give each note a short title and its body in text. A note lies in the tree under the`,
    "item it belongs to: parent takes that item's id, or '' for what applies to the whole session, which goes under the",
    'first top-level task; without parent it goes under the task it names, else the active one. File related notes under',
    'one another by topic (parent: a note id). Rewrite a note that turned out wrong instead of adding a second one:',
    'update with a note id rewrites its title from title and its body from note, and moves it, with the notes under it,',
    'with parent. A rewrite and op remove take the uid too (uid: 17 for the line N.2.3 [note 17]): when the id is another',
    "note's by now, nothing changes and the answer says where yours is. A move alone needs no uid. A note has no status.",
    'op remove deletes a note with the notes under it. A decision once made is a',
    'decision item: answer the open one (update with status done and the answer in note), or record one that was never',
    'asked with op note and kind decision.',
  ].join(' '),
  format: [
    'Descriptions, explanations, notes and comments are markdown the pane draws in full: tables, code, links (a URL',
    'opens in the browser; a file path, absolute or ~/, or a markdown link to a path relative to the working',
    'directory, with #L12 for a line, links to the file in the editor; a picture path is drawn as the picture),',
    'images (![alt](path or https URL)) and ```mermaid or ```svg diagrams.',
  ].join(' '),
  issues: [
    'op file offers unfinished items to the person as GitHub issues: ids (absent, all of them) and repo (owner/repo;',
    "absent, the working directory's). They tick which to file in the pane and the plugin creates them, so never run gh",
    'issue create for these yourself; the answer arrives as a message. Offer the top item of a piece of work: its',
    'unfinished and finished steps go in the body as a checklist, with its description, its note and every note that',
    'names one of their ids, so before offering make those readable without this conversation and free of secrets and',
    'private details. op import (issue: a URL, owner/repo#12, or #12 here; parent) adds an open issue as a task. The',
    'issue is then the main record and the item its working copy: closing the issue closes the item, not the other way',
    'round, so put "Closes #12" in the pull request that finishes it. Give the pull request a task of its own under it.',
  ].join(' '),
  handoff: [
    'op handoff opens a sibling session: a new, independent session in its own tab, in this working directory, to',
    'take work off this one, when the person asks for one or a piece of work is better done apart. text is its first',
    'prompt, written for a reader with none of this conversation: the goal, the files (absolute paths), what is',
    "decided, what done means, and what this session keeps so the two don't overlap. ids names the tasks (each with",
    'everything under it, its notes too) and notes (each with the notes under it) to hand over: the tasks move, so the open ones are',
    'dropped here with a note saying where they went; the notes are copied and stay here too. The prompt waits in the',
    "new tab's box until the person sends it, and the tasks and notes load into that session's pane then. The new",
    'session is told how to message this one back. Runs after the other ops of its call; one handoff per sibling.',
  ].join(' '),
  repository: [
    'The repository keeps its own tree as markdown under project/, committed with the work, so every session reads the',
    'same one; a call with no ops shows the part this session needs. Open work is files: PROJECT.md (the project),',
    '<deliverable>/DELIVERABLE.md, and <deliverable>/<task>.md with a Goal and a Result. Beside them: decisions.md holds',
    'open questions only; notes/<topic>.md findings, architecture and answered decisions; changelog.md closed work,',
    'newest first; ideas.md future work, which is no work until the person makes it a task. A session has one scope, set',
    'by what it was started from or by op take (task: project, a deliverable, or deliverable/task) when the person names',
    'one. A project session manages the whole tree and changes no code; it may also edit files under project/ by hand. A',
    'deliverable session writes its DELIVERABLE.md and its tasks, and changes no code. A task session works on its one',
    'task and writes only that file. A session with no scope only proposes. op record writes a file: without task and',
    "title the session's own; with title and no task a new one (in a deliverable session a task; in a project session a",
    "deliverable, or a task when group names its deliverable; PROJECT.md while there is none); task names another file in",
    'scope, or the own one to change its title. description is the goal of a task, its finish line included, or the whole',
    'text of the other two; text is the result. Status done (text: what landed and where) or dropped closes a task, or a',
    'deliverable with no open tasks: it moves to the changelog and its file is removed; do it before the commit that',
    'lands the work, so both go in that commit. op propose (title, text) adds an idea, an open decision (kind decision)',
    'or a note (kind note, group: the topic); any session may, and never starts what it proposed. When the person answers',
    'an open decision, op resolve (title, text: the answer) moves it to notes/decisions.md. dir names the checkout to',
    "write into when it is not the session's repository (the one its first prompt named, else the working directory's),",
    'such as a worktree. op migrate, in a project session only, brings',
    "the open items of this folder's earlier sessions (dir: another folder's) into ideas.md. The text is public wherever",
    'the repository is: no private details, no steps, no log of the session; those stay in this pane.',
  ].join(' '),
}

// the topics an op draws on, so their leaves can come with its answer the first time
export function topics_of(op: Op): GuideTopic[] {
  const o = op as Op & Record<string, unknown>
  const out: GuideTopic[] = []
  const is_decision = o.kind === 'decision' || o.options !== undefined || o.explanation !== undefined
  if (op.op === 'add') out.push(is_decision ? 'decisions' : 'tasks')
  if (op.op === 'update' && is_decision) out.push('decisions')
  if (op.op === 'note' || op.op === 'remove' || (op.op === 'add' && o.kind === 'note') || (op.op === 'update' && /^N/i.test(String(o.id ?? '')))) out.push('notes')
  if (o.position !== undefined || (op.op === 'update' && o.parent !== undefined)) out.push('ids')
  if (op.op === 'delete') out.push('delete')
  if (op.op === 'handoff') out.push('handoff')
  if (op.op === 'file' || op.op === 'import') out.push('issues')
  if (is_repo_op(op)) out.push('repository')
  if (o.watch !== undefined) out.push('watch')
  if (o.comment !== undefined) out.push('comments')
  if (is_decision || op.op === 'note' || o.description !== undefined) out.push('format')
  return out
}

export function is_topic(t: unknown): t is GuideTopic {
  return typeof t === 'string' && (GUIDE_TOPICS as readonly string[]).includes(t)
}

// The leaves an answer carries: the ones asked for, then those the ops use that this session has not
// been shown yet. seen is updated in place.
export function guide_lines(ops: Op[], asked: unknown, seen: Set<string>): string[] {
  const wanted = (Array.isArray(asked) ? asked : typeof asked === 'string' ? [asked] : []).map(String)
  const unknown = wanted.filter(t => !is_topic(t))
  const topics: GuideTopic[] = [...wanted.filter(is_topic)]
  for (const op of ops) for (const t of topics_of(op)) if (!seen.has(t) && !topics.includes(t)) topics.push(t)
  const lines: string[] = []
  if (unknown.length > 0) lines.push(`Unknown guide topic ${unknown.join(', ')}; topics: ${GUIDE_TOPICS.join(', ')}.`)
  for (const t of topics) {
    seen.add(t)
    lines.push(`Guide: ${t}. ${GUIDES[t]}`)
  }
  return lines
}

// The ids an answer shows in full: those asked for, by the ids from before the call, and what the call wrote
export function shown_notes(applied: Pick<Applied, 'written' | 'now'>, read: unknown): Set<string> {
  const asked = Array.isArray(read) ? read : typeof read === 'string' ? [read] : []
  return new Set([...asked.map(id => applied.now(String(id))), ...applied.written])
}
