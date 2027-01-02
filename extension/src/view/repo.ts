// A Repository block: what the view draws of a repository's own tree (plugin/core/repo.ts), and the prompt each
// Start button opens a session with. No page and no files here, so the tests run it under plain Node.

import { CHANGELOG_FILE, DECISIONS_FILE, IDEAS_FILE, NOTES_DIR, PROJECT_DIR, deliverables_of, entries_of, level_of, scope_file, scope_mark, scope_name, tasks_of, title_of } from '../../../plugin/core/repo.ts'
import type { Entry, RepoFiles } from '../../../plugin/core/repo.ts'

// A file to open. Its path is under project/, with the line for an entry of a list: "ideas.md:12"
export type FileRow = { title: string; file: string }
// session: the connected session that is bound to the scope
export type ScopeRow = FileRow & { scope: string; session?: string }

export type RepoBlock = {
  name: string
  // the repository's folder, and the full path of its project/
  root: string
  folder: string
  // starts unfolded: the shown session's repository, or the only one
  open: boolean
  // how many connected sessions are bound to a scope of it
  running: number
  // undefined while the repository has no tree yet
  tree?: {
    deliverables: (ScopeRow & { tasks: ScopeRow[] })[]
    decisions: Entry[]
    notes: FileRow[]
    changelog: FileRow[]
    ideas: FileRow[]
  }
  // the session that manages the project itself
  session?: string
}

const title_in = (files: RepoFiles, scope: string) => title_of(files[scope_file(scope)]) ?? scope_name(scope)

function entry_rows(files: RepoFiles, file: string): FileRow[] {
  const lines = (files[file] ?? '').split(/\r?\n/).flatMap((line, i) => (line.startsWith('## ') ? [i + 1] : []))
  return entries_of(files[file]).map((entry, i) => ({ title: entry.title, file: `${file}:${lines[i]}` }))
}

// running: the connected sessions by the scope they are bound to
export function repo_block(name: string, root: string, files: RepoFiles, running: ReadonlyMap<string, string>, open: boolean): RepoBlock {
  const row = (scope: string): ScopeRow => ({ scope, title: title_in(files, scope), file: scope_file(scope), session: running.get(scope) })
  const block = { name, root, folder: `${root}/${PROJECT_DIR}`, open, running: running.size, session: running.get('') }
  if (Object.keys(files).length === 0) return block
  return {
    ...block,
    tree: {
      deliverables: deliverables_of(files).map(d => ({ ...row(d), tasks: tasks_of(files, d).map(row) })),
      decisions: entries_of(files[DECISIONS_FILE]),
      notes: Object.keys(files)
        .filter(f => f.startsWith(`${NOTES_DIR}/`))
        .sort()
        .map(f => ({ title: title_of(files[f]) ?? f, file: f })),
      changelog: entry_rows(files, CHANGELOG_FILE),
      ideas: entry_rows(files, IDEAS_FILE),
    },
  }
}

// The first prompt of a session for a scope: one sentence, and the mark that binds the session to it
export function start_prompt(files: RepoFiles, scope: string, root: string): string {
  const title = title_in(files, scope)
  const say = {
    project: "Manage this repository's project tree: review it, tidy it and tell me what needs my decision.",
    deliverable: `Plan the deliverable "${title}": its end product, its done conditions and the tasks it needs.`,
    task: `Work on the task "${title}" to its finish line and land it.`,
  }
  return `${say[level_of(scope)]} ${scope_mark(scope, root)}`
}
