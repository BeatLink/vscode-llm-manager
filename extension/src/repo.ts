// The files of a repository's own tree (plugin/core/repo.ts), read and written by the extension itself. No VS Code
// imports, so the tests run it under plain Node.

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { PROJECT_DIR, private_words, run_repo_op } from '../../plugin/core/repo.ts'
import type { RepoFiles } from '../../plugin/core/repo.ts'

// What a read gives, or undefined when there is no such file or folder. Any other fault is thrown: taken for an empty
// file, a list would be written over, or a private word let through
function if_there<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

// Every markdown file under project/, one folder deep: notes/ and the deliverables
export function read_repo(root: string): RepoFiles {
  const top = path.join(root, PROJECT_DIR)
  const list = (folder: string) => if_there(() => fs.readdirSync(path.join(top, folder), { withFileTypes: true })) ?? []
  const folders = list('').filter(e => e.isDirectory()).map(e => `${e.name}/`)
  const found: Record<string, string> = {}
  for (const folder of ['', ...folders]) {
    for (const entry of list(folder)) {
      const file = `${folder}${entry.name}`
      const text = entry.isFile() && file.endsWith('.md') ? if_there(() => fs.readFileSync(path.join(top, file), 'utf8')) : undefined
      if (text !== undefined) found[file] = text
    }
  }
  return found
}

// Writes the person's answer to an open decision, which moves to the notes. Answers why it was refused, if it was
export function answer_decision(root: string, title: string, text: string, home = os.homedir()): string | undefined {
  // the plugin's own folder (pane_folder in plugin/hooks/pane-files.ts)
  const list = path.join(home, '.local/share/vscode-llm-manager/private-words.txt')
  const words = private_words(if_there(() => fs.readFileSync(list, 'utf8')) ?? '')
  const done = run_repo_op({ op: 'resolve', title, text }, read_repo(root), undefined, words, new Date().toISOString().slice(0, 10))
  // the notes first: a write that fails then leaves the decision in its old place, not in none
  for (const write of [...done.writes].reverse()) {
    const file = path.join(root, PROJECT_DIR, write.path)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, write.text)
  }
  return done.writes.length === 0 ? done.lines[0] : undefined
}
