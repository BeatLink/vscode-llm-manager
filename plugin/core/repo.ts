// The repository's own tree: plain markdown files under project/, committed with the work, so every session reads the
// same one. Three levels: the project (PROJECT.md), a deliverable (<name>/DELIVERABLE.md) and a task (<name>/<task>.md).
// Beside them, four lists: decisions.md (open questions), notes/<topic>.md (findings and answered decisions),
// changelog.md (closed work) and ideas.md (future work). A file that exists is open work: a closed task moves to the
// changelog and its file is removed. A session is started from one level (its pane item carries ref scope:<path>), and
// that sets what it is shown and what it may write.
import type { Item, Tasks } from './types.ts'

export const PROJECT_DIR = 'project'
export const PROJECT_FILE = 'PROJECT.md'
export const DELIVERABLE_FILE = 'DELIVERABLE.md'
export const DECISIONS_FILE = 'decisions.md'
export const IDEAS_FILE = 'ideas.md'
export const CHANGELOG_FILE = 'changelog.md'
export const NOTES_DIR = 'notes'
export const ANSWERED_FILE = `${NOTES_DIR}/decisions.md`
export const SCOPE_REF = 'scope:'

export type Level = 'project' | 'deliverable' | 'task'
// every markdown file under project/, by its path there: "PROJECT.md", "sync/DELIVERABLE.md", "sync/save-on-blur.md"
export type RepoFiles = Readonly<Record<string, string>>

const PART = /^[a-z0-9][a-z0-9-]{0,59}$/

// ---------------------------------------------------------------- scopes

// A scope is '' for the project, "name" for a deliverable, "name/task" for a task
export function is_scope(scope: unknown): scope is string {
  if (typeof scope !== 'string') return false
  if (scope === '') return true
  const parts = scope.split('/')
  return parts.length <= 2 && parts.every(p => PART.test(p)) && parts[0] !== NOTES_DIR
}

// What a person or an agent writes for one: "project", "sync", "sync/save-on-blur", or the file's own path
export function scope_of(said: unknown): string | undefined {
  if (typeof said !== 'string') return undefined
  let s = said.trim().replace(/^\.\//, '')
  if (s === 'project' || s === '.' || s === `${PROJECT_DIR}/` || s === `${PROJECT_DIR}/${PROJECT_FILE}`) return ''
  if (s.startsWith(`${PROJECT_DIR}/`)) s = s.slice(PROJECT_DIR.length + 1)
  s = s.replace(new RegExp(`/${DELIVERABLE_FILE}$`), '').replace(/\.md$/, '').replace(/\/$/, '')
  return s !== '' && is_scope(s) ? s : undefined
}

export function level_of(scope: string): Level {
  return scope === '' ? 'project' : scope.includes('/') ? 'task' : 'deliverable'
}

// the file a scope is written in, under project/
export function scope_file(scope: string): string {
  const level = level_of(scope)
  return level === 'project' ? PROJECT_FILE : level === 'deliverable' ? `${scope}/${DELIVERABLE_FILE}` : `${scope}.md`
}

export const shown_path = (file: string) => `${PROJECT_DIR}/${file}`
export const scope_name = (scope: string) => (scope === '' ? 'project' : scope)

const MARK = /\[scope ([a-z0-9./-]+)(?: in ([^\]\n]+))?\]/g

// The scope a session's first prompt names, as the sidebar's Start button writes it. root: the repository's folder, for
// a new tab cannot be opened in a chosen one
export function scope_mark(scope: string, root?: string): string {
  return `[scope ${scope_name(scope)}${root === undefined ? '' : ` in ${root}`}]`
}
// The last mark counts: a Start button puts it at the end, after a title that may hold one of its own
export function marked_scope(text: string): string | undefined {
  return scope_of([...text.matchAll(MARK)].at(-1)?.[1])
}
export function marked_root(text: string): string | undefined {
  return [...text.matchAll(MARK)].at(-1)?.[2]
}

// May a session started from `own` write the file of `target`?
export function may_write(own: string, target: string): boolean {
  const level = level_of(own)
  return level === 'project' || own === target || (level === 'deliverable' && target.startsWith(`${own}/`))
}

// What each level is for; said to the session when it is bound and whenever it reads the repository
export const DIRECTIVES: Record<Level, string> = {
  project:
    'This is a project session: it manages the tree and changes no code. Review and tidy project/, keep PROJECT.md true, turn ideas the person picks into deliverables and tasks, remove what is stale, and put open questions to the person. It may edit any file under project/.',
  deliverable:
    'This is a deliverable session: it plans one deliverable and changes no code. Define the end product and the conditions for calling it done in DELIVERABLE.md, and write the tasks needed to get there, each small enough for one session and with its own finish line. It writes only its own deliverable and the tasks in it.',
  task: 'This is a task session: it works only on this task, to its finish line, and lands it. It writes only its own task file; anything else it finds is op propose (an idea, an open decision or a note), never work it starts. When the work is landed, op record with status done moves the task to the changelog; the session is then finished.',
}

// ---------------------------------------------------------------- the files

const one_line = (text: string) => text.replace(/\s+/g, ' ').trim()

export function title_of(text: string | undefined): string | undefined {
  const title = text
    ?.split(/\r?\n/)
    .find(l => l.startsWith('# '))
    ?.slice(2)
    .trim()
  return title === undefined || title === '' ? undefined : title
}

// what follows the title line
function body_of(text: string): string {
  const lines = text.split(/\r?\n/)
  const at = lines.findIndex(l => l.startsWith('# '))
  return lines
    .slice(at + 1)
    .join('\n')
    .trim()
}

export function file_text(title: string, body: string): string {
  return `# ${one_line(title)}\n${body.trim() === '' ? '' : `\n${body.trim()}\n`}`
}

// "## " starts an entry of a list, and Goal and Result of a task, so a text's own headings go one level down
const demoted = (body: string) => body.trim().replace(/^## /gm, '### ')

export type TaskFile = { title: string; goal: string; result: string }

export function task_text(t: TaskFile): string {
  const section = (name: string, body: string) => (body.trim() === '' ? '' : `## ${name}\n\n${demoted(body)}`)
  return file_text(t.title, [section('Goal', t.goal), section('Result', t.result)].filter(s => s !== '').join('\n\n'))
}

export function parse_task(text: string): TaskFile | undefined {
  const title = title_of(text)
  if (title === undefined) return undefined
  const lines = body_of(text).split(/\r?\n/)
  const section = (name: string) => {
    const start = lines.findIndex(l => l.trim().toLowerCase() === `## ${name}`)
    if (start < 0) return undefined
    const rest = lines.slice(start + 1)
    const end = rest.findIndex(l => /^## (goal|result)\s*$/i.test(l.trim()))
    return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim()
  }
  const result = section('result')
  // a task someone wrote by hand without sections: all of it is the goal
  return { title, goal: section('goal') ?? (result === undefined ? lines.join('\n').trim() : ''), result: result ?? '' }
}

// A list file (decisions, ideas, changelog, a notes topic): a title line, then entries that each start "## "
export type Entry = { title: string; body: string }

export function entries_of(text: string | undefined): Entry[] {
  const out: Entry[] = []
  for (const line of (text ?? '').split(/\r?\n/)) {
    if (line.startsWith('## ')) out.push({ title: line.slice(3).trim(), body: '' })
    else if (out.length > 0) out[out.length - 1]!.body += `${line}\n`
  }
  return out.map(e => ({ title: e.title, body: e.body.trim() }))
}

export function list_text(head: string, entries: readonly Entry[]): string {
  return `${[head, ...entries.map(e => `## ${one_line(e.title)}${e.body.trim() === '' ? '' : `\n\n${demoted(e.body)}`}`)].join('\n\n')}\n`
}

const HEADINGS: Record<string, string> = { [DECISIONS_FILE]: 'Open decisions', [IDEAS_FILE]: 'Ideas', [CHANGELOG_FILE]: 'Changelog', [ANSWERED_FILE]: 'Decisions made' }

// what a list file holds above its first entry, which someone may have written by hand: its title and any text under it
function head_of(file: string, files: RepoFiles): string {
  const lines = (files[file] ?? '').split(/\r?\n/)
  const first = lines.findIndex(l => l.startsWith('## '))
  const head = (first < 0 ? lines : lines.slice(0, first)).join('\n').trim()
  if (title_of(head) !== undefined) return head
  return [`# ${HEADINGS[file] ?? `Notes: ${file.slice(NOTES_DIR.length + 1, -'.md'.length)}`}`, head].filter(s => s !== '').join('\n\n')
}

// the file with one more entry: newest first in the changelog, last elsewhere
function with_entry(files: RepoFiles, file: string, entry: Entry): string {
  const before = entries_of(files[file])
  return list_text(head_of(file, files), file === CHANGELOG_FILE ? [entry, ...before] : [...before, entry])
}

const in_order = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

export function deliverables_of(files: RepoFiles): string[] {
  return Object.keys(files)
    .filter(f => f.endsWith(`/${DELIVERABLE_FILE}`))
    .map(f => f.slice(0, -DELIVERABLE_FILE.length - 1))
    .filter(is_scope)
    .sort(in_order)
}

export function tasks_of(files: RepoFiles, deliverable: string): string[] {
  return Object.keys(files)
    .filter(f => f.startsWith(`${deliverable}/`) && f.endsWith('.md') && !f.endsWith(`/${DELIVERABLE_FILE}`))
    .map(f => f.slice(0, -'.md'.length))
    .filter(is_scope)
    .sort(in_order)
}

export function scope_exists(files: RepoFiles, scope: string): boolean {
  return scope === '' || files[scope_file(scope)] !== undefined
}

// The name a title gets, and the first free one when it is taken
export function name_for(title: string, taken: readonly string[]): string | undefined {
  const name = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '')
  // scope_of reads "project" as the project itself
  if (name === '' || name === NOTES_DIR || name === PROJECT_DIR) return undefined
  for (let n = 1; ; n++) {
    const next = n === 1 ? name : `${name}-${n}`
    if (!taken.includes(next)) return next
  }
}

// ---------------------------------------------------------------- the word guard

// One word or phrase a line; a line that starts with # is a comment
export function private_words(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l !== '' && !l.startsWith('#'))
}

// The private words a text holds, whatever their case
export function found_words(text: string, words: readonly string[]): string[] {
  const low = text.toLowerCase()
  return words.filter(w => low.includes(w.toLowerCase()))
}

// ---------------------------------------------------------------- the session's scope

// The pane item of what this session was started from: the last top-level one that carries a scope ref
export function bound_item(state: Tasks): Item | undefined {
  return [...state.items].reverse().find(i => i.parent === null && i.ref?.startsWith(SCOPE_REF) === true)
}

export function bound_scope(state: Tasks): string | undefined {
  const ref = bound_item(state)?.ref?.slice(SCOPE_REF.length).split(' in ')[0]
  return ref === undefined ? undefined : ref === '.' ? '' : ref
}

// The repository the session's first prompt named, kept in the same ref; undefined: the working directory's
export function bound_root(state: Tasks): string | undefined {
  return / in (.+)$/.exec(bound_item(state)?.ref ?? '')?.[1]
}

export const scope_ref = (scope: string, root?: string) => `${SCOPE_REF}${scope === '' ? '.' : scope}${root === undefined ? '' : ` in ${root}`}`

// ---------------------------------------------------------------- what a session is shown

const titled = (files: RepoFiles, scope: string) => `${shown_path(scope_file(scope))}: ${title_of(files[scope_file(scope)]) ?? '(no title)'}`
const whole = (files: RepoFiles, file: string) => [`--- ${shown_path(file)}`, (files[file] ?? '(not in this checkout)').trim(), '---']

// What the agent reads of the repository: by its level, only what that level needs. A task session sees its task and
// its deliverable; a deliverable session its deliverable and its tasks; a project session the whole tree and the lists.
// Ideas are shown to a project session alone.
export function repo_lines(files: RepoFiles, scope: string | undefined): string[] {
  const names = deliverables_of(files)
  const count = (file: string) => entries_of(files[file]).length
  if (scope === undefined) {
    if (Object.keys(files).length === 0) return []
    return [
      `Repository tree (${PROJECT_DIR}/, the same for every session; guide: repository): ${names.length} deliverables, ${names.reduce((n, d) => n + tasks_of(files, d).length, 0)} open tasks, ${count(DECISIONS_FILE)} open decisions.`,
      '  This session was not started from it and works as an ordinary session; what it finds for the repository is op propose.',
    ]
  }
  const level = level_of(scope)
  const head = [`Repository tree (${PROJECT_DIR}/; guide: repository). This session's scope: ${level}${scope === '' ? '' : ` ${scope}`} (${shown_path(scope_file(scope))}).`, DIRECTIVES[level]]
  if (level === 'task') return [...head, ...whole(files, scope_file(scope)), ...whole(files, scope_file(scope.split('/')[0]!))]
  if (level === 'deliverable') return [...head, ...whole(files, scope_file(scope)), 'Its open tasks:', ...tasks_of(files, scope).map(t => `  ${titled(files, t)}`)]
  const list = (file: string) => entries_of(files[file]).map(e => `  ${e.title}`)
  const notes = Object.keys(files).filter(f => f.startsWith(`${NOTES_DIR}/`))
  return [
    ...head,
    ...(files[PROJECT_FILE] === undefined ? [`${shown_path(PROJECT_FILE)} is not written yet: write it with the person (op record, title and description).`] : whole(files, PROJECT_FILE)),
    'Deliverables and their open tasks:',
    ...names.flatMap(d => [`  ${titled(files, d)}`, ...tasks_of(files, d).map(t => `    ${titled(files, t)}`)]),
    `Open decisions (${shown_path(DECISIONS_FILE)}):`,
    ...list(DECISIONS_FILE),
    `Ideas (${shown_path(IDEAS_FILE)}):`,
    ...list(IDEAS_FILE),
    `Notes: ${notes.length === 0 ? 'none' : notes.map(shown_path).join(', ')}. Changelog: ${count(CHANGELOG_FILE)} entries (${shown_path(CHANGELOG_FILE)}).`,
  ]
}

// ---------------------------------------------------------------- the ops

// binds the session to a level: "project", a deliverable or a task
export type TakeOp = { op: 'take'; task: string }
// writes a file of the tree. Without task it is the session's own; with title and no task it is a new one (a task in
// group, or in a deliverable session's own deliverable; a deliverable in a project session without group), so a new
// title for the session's own file names it in task. description
// is the goal (a task) or the whole body; text a task's result; status done or dropped closes it into the changelog
export type RecordOp = { op: 'record'; task?: string; title?: string; description?: string; text?: string; status?: string; group?: string; dir?: string }
// one more entry in ideas.md (no kind), decisions.md (kind decision) or notes/<group>.md (kind note)
export type ProposeOp = { op: 'propose'; title: string; text?: string; kind?: string; group?: string; dir?: string }
// an open decision the person answered: it leaves decisions.md for notes/decisions.md with the answer
export type ResolveOp = { op: 'resolve'; title: string; text: string; dir?: string }
// the open items of this folder's earlier sessions, into ideas.md; the host reads the old panes
export type MigrateOp = { op: 'migrate'; dir?: string }
export type RepoOp = TakeOp | RecordOp | ProposeOp | ResolveOp | MigrateOp

export const REPO_OPS = ['take', 'record', 'propose', 'resolve', 'migrate'] as const

export function is_repo_op(op: { op: string }): op is RepoOp {
  return (REPO_OPS as readonly string[]).includes(op.op)
}

export type RepoWrite = { path: string; text: string }
// paths are under project/
export type RepoDone = { lines: string[]; writes: RepoWrite[]; removes: string[]; bind?: { scope: string; title: string; goal: string } }

const refused = (line: string): RepoDone => ({ lines: [line], writes: [], removes: [] })
const kept_private = (hit: string[]) => refused(`skipped: not written, it holds private words (${hit.join(', ')}); say it without them`)

// What binding to a scope gives the pane: the item's title and description
export function bind_of(files: RepoFiles, scope: string): NonNullable<RepoDone['bind']> {
  const text = files[scope_file(scope)]
  const level = level_of(scope)
  const task = level === 'task' && text !== undefined ? parse_task(text) : undefined
  const title = title_of(text) ?? scope_name(scope)
  return { scope, title: level === 'task' ? title : `${level === 'project' ? 'Project' : 'Deliverable'}: ${title}`, goal: task?.goal ?? '' }
}

// An old session's open work as one idea; undefined when it has none
export function migrated_entry(session: string, state: Tasks): Entry | undefined {
  const open = state.items.filter(i => i.kind !== 'note' && (i.status === 'open' || i.status === 'active' || i.status === 'waiting'))
  if (open.length === 0) return undefined
  const depth = (i: Item, seen = 0): number => {
    const above = i.parent === null || seen > 8 ? undefined : state.items.find(p => p.id === i.parent)
    return above === undefined ? 0 : depth(above, seen + 1) + 1
  }
  const about = (i: Item) => one_line(i.description ?? '').slice(0, 200)
  const first = state.items.find(i => i.parent === null && i.kind !== 'note')?.title ?? 'untitled'
  return {
    title: `From session ${session.slice(0, 8)}: ${one_line(first)}`,
    body: open.map(i => `${'  '.repeat(Math.min(depth(i), 3))}- ${i.kind === 'decision' ? 'Decision: ' : ''}${one_line(i.title)}${about(i) === '' ? '' : `: ${about(i)}`}`).join('\n'),
  }
}

export function migrate(files: RepoFiles, entries: readonly Entry[], words: readonly string[]): RepoDone {
  const have = new Set(entries_of(files[IDEAS_FILE]).map(e => e.title))
  const fresh = entries.filter(e => !have.has(e.title))
  const clean = fresh.filter(e => found_words(`${e.title}\n${e.body}`, words).length === 0)
  const held = fresh.length - clean.length
  if (clean.length === 0) return refused(`migrate: nothing new to add (${entries.length} earlier sessions with open items, ${held} held back for private words)`)
  return {
    lines: [
      `migrated the open items of ${clean.length} earlier sessions into ${shown_path(IDEAS_FILE)}${held > 0 ? `; ${held} held back for private words` : ''}. They are ideas, not work: propose to the person which few become a deliverable, a task or an open decision, and which are deleted.`,
    ],
    writes: [{ path: IDEAS_FILE, text: list_text(head_of(IDEAS_FILE, files), [...entries_of(files[IDEAS_FILE]), ...clean]) }],
    removes: [],
  }
}

// What a repository op does, given the files as they are: the lines it answers, the files to write and to remove.
// Pure: the host reads the files before and writes after.
export function run_repo_op(op: Exclude<RepoOp, MigrateOp>, files: RepoFiles, own: string | undefined, words: readonly string[], today: string): RepoDone {
  const guard = (...texts: (string | undefined)[]) => found_words(texts.join('\n'), words)

  if (op.op === 'take') {
    if (own !== undefined) return refused(`skipped: this session's scope is ${scope_name(own)}; a session has one. Other work is op propose, or a session of its own`)
    const scope = scope_of(op.task)
    if (scope === undefined || !scope_exists(files, scope)) return refused(`skipped: no ${String(op.task)} in ${PROJECT_DIR}/ (project, a deliverable's folder, or deliverable/task)`)
    return { lines: [`took ${shown_path(scope_file(scope))}: it is this session's scope`], writes: [], removes: [], bind: bind_of(files, scope) }
  }

  if (op.op === 'propose') {
    const title = one_line(String(op.title ?? ''))
    if (title === '') return refused('skipped: it needs a title')
    const hit = guard(title, op.text, op.group)
    if (hit.length > 0) return kept_private(hit)
    const topic = op.group === undefined || op.group === '' ? 'notes' : op.group
    if (op.kind === 'note' && !PART.test(topic)) return refused('skipped: group names the notes topic, one plain word')
    const file = op.kind === 'decision' ? DECISIONS_FILE : op.kind === 'note' ? `${NOTES_DIR}/${topic}.md` : IDEAS_FILE
    const what = op.kind === 'decision' ? 'an open decision for the person' : op.kind === 'note' ? 'a note' : 'an idea: it is not work until the person makes it a task, so do not start it'
    return { lines: [`added to ${shown_path(file)} (${what}); commit it with the work`], writes: [{ path: file, text: with_entry(files, file, { title, body: String(op.text ?? '') }) }], removes: [] }
  }

  if (op.op === 'resolve') {
    const want = one_line(String(op.title ?? '')).toLowerCase()
    const open = entries_of(files[DECISIONS_FILE])
    const found = open.find(e => e.title.toLowerCase() === want) ?? open.find(e => want !== '' && e.title.toLowerCase().startsWith(want))
    if (found === undefined) return refused(`skipped: no open decision "${String(op.title)}" in ${shown_path(DECISIONS_FILE)}`)
    const answer = String(op.text ?? '').trim()
    if (answer === '') return refused("skipped: text is the person's answer")
    const hit = guard(answer)
    if (hit.length > 0) return kept_private(hit)
    const entry = { title: found.title, body: `${found.body}${found.body === '' ? '' : '\n\n'}Answer (${today}): ${answer}` }
    return {
      lines: [`resolved "${found.title}": moved from ${shown_path(DECISIONS_FILE)} to ${shown_path(ANSWERED_FILE)}; commit both`],
      writes: [
        { path: DECISIONS_FILE, text: list_text(head_of(DECISIONS_FILE, files), open.filter(e => e !== found)) },
        { path: ANSWERED_FILE, text: with_entry(files, ANSWERED_FILE, entry) },
      ],
      removes: [],
    }
  }

  // record
  if (own === undefined) return refused('skipped: this session has no scope, so it writes no file of the tree (op take one the person named; what you found is op propose)')
  const title = op.title === undefined ? undefined : one_line(op.title)
  let target = own
  let is_new = false
  const is_first_project_file = own === '' && files[PROJECT_FILE] === undefined && op.group === undefined
  if (op.task !== undefined) {
    const named = scope_of(op.task)
    if (named === undefined) return refused(`skipped: ${String(op.task)} names no file of the tree`)
    target = named
  } else if (title !== undefined && !is_first_project_file) {
    // a new one: a task in a deliverable, or a deliverable
    const level = level_of(own)
    if (level === 'task') return refused('skipped: a task session makes no new tasks; op propose it')
    const deliverable = level === 'deliverable' ? own : op.group
    if (deliverable !== undefined && (!is_scope(deliverable) || !scope_exists(files, deliverable))) return refused(`skipped: no deliverable ${deliverable} in ${PROJECT_DIR}/`)
    const name = name_for(title, deliverable === undefined ? deliverables_of(files) : tasks_of(files, deliverable).map(t => t.split('/')[1]!))
    if (name === undefined) return refused('skipped: the title gives no file name')
    target = deliverable === undefined ? name : `${deliverable}/${name}`
    is_new = true
  }
  if (!may_write(own, target)) return refused(`skipped: ${shown_path(scope_file(target))} is outside this session's scope (${scope_name(own)}); op propose it`)

  const file = scope_file(target)
  const before = files[file]
  const next_title = title ?? title_of(before)
  if (next_title === undefined) return refused(`skipped: ${shown_path(file)} does not exist yet, so it needs a title`)
  const level = level_of(target)
  const above = target.split('/')[0]!
  if (level === 'task' && !scope_exists(files, above)) return refused(`skipped: no deliverable ${above} in ${PROJECT_DIR}/`)
  const old = before === undefined ? undefined : parse_task(before)
  const hit = guard(next_title, op.description, op.text)
  if (hit.length > 0) return kept_private(hit)

  if (op.status === 'done' || op.status === 'dropped') {
    if (level === 'project') return refused('skipped: the project is not closed')
    if (before === undefined) return refused(`skipped: ${shown_path(file)} does not exist`)
    if (level === 'deliverable' && tasks_of(files, target).length > 0) return refused(`skipped: ${target} still has open tasks (${tasks_of(files, target).join(', ')}); close or remove them first`)
    const goal = level === 'task' ? (op.description ?? old?.goal ?? '') : (op.description ?? body_of(before))
    const result = op.text ?? (level === 'task' ? (old?.result ?? '') : '')
    if (op.status === 'done' && result.trim() === '') return refused('skipped: closing as done says what landed and where (text)')
    const entry: Entry = {
      title: `${today} ${next_title}`,
      body: [`${level === 'task' ? `Task of ${target.split('/')[0]}` : 'Deliverable'}, ${op.status}.`, goal.trim(), result.trim() === '' ? '' : `Result: ${result.trim()}`].filter(s => s !== '').join('\n\n'),
    }
    return {
      lines: [
        `closed ${shown_path(file)} [${op.status}]: moved to ${shown_path(CHANGELOG_FILE)} and the file removed. Commit both with the work.${target === own ? ' This session is finished: once it is landed, say so and stop.' : ''}`,
      ],
      writes: [{ path: CHANGELOG_FILE, text: with_entry(files, CHANGELOG_FILE, entry) }],
      removes: [file],
    }
  }

  const text =
    level === 'task'
      ? task_text({ title: next_title, goal: op.description ?? old?.goal ?? '', result: op.text ?? old?.result ?? '' })
      : file_text(next_title, op.description ?? (before === undefined ? '' : body_of(before)))
  return { lines: [`${is_new || before === undefined ? 'wrote new' : 'wrote'} ${shown_path(file)}; commit it with the work`], writes: [{ path: file, text }], removes: [] }
}
