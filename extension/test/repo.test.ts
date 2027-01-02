import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

import { marked_root, marked_scope } from '../../plugin/core/repo.ts'
import { answer_decision, read_repo, repo_roots, root_of } from '../src/repo.ts'
import { repo_block, start_prompt } from '../src/view/repo.ts'

const files = {
  'PROJECT.md': '# Example\n',
  'sync/DELIVERABLE.md': '# Sync field\n',
  'sync/save-on-blur.md': '# Save on blur\n',
  'sync/banner.md': '# Conflict banner\n',
  'decisions.md': '# Open decisions\n\n## Which library?\n\nOne or the other.\n',
  'notes/sync.md': '# Notes: sync\n',
  'ideas.md': '# Ideas\n\n## Dark mode\n\nLater.\n\n## Offline\n',
}

test('the block lists the tree, and says which session works on a scope', () => {
  const block = repo_block('example', '/work/example', files, new Map([['sync/banner', 'a'], ['', 'b']]), true)
  assert.equal(block.session, 'b')
  assert.deepEqual(block.tree?.deliverables.map(d => [d.title, d.file, d.session]), [['Sync field', 'sync/DELIVERABLE.md', undefined]])
  assert.deepEqual(block.tree?.deliverables[0]?.tasks.map(t => [t.title, t.session]), [['Conflict banner', 'a'], ['Save on blur', undefined]])
  assert.deepEqual(block.tree?.decisions, [{ title: 'Which library?', body: 'One or the other.' }])
  assert.deepEqual(block.tree?.notes, [{ title: 'Notes: sync', file: 'notes/sync.md' }])
  assert.deepEqual(block.tree?.ideas, [{ title: 'Dark mode', file: 'ideas.md:3' }, { title: 'Offline', file: 'ideas.md:7' }])
  assert.equal(repo_block('example', '/work/example', {}, new Map(), true).tree, undefined)
})

test('a start prompt names its work and binds the session to it', () => {
  assert.equal(start_prompt(files, 'sync/save-on-blur', '/work/My app'), 'Work on the task "Save on blur" to its finish line and land it. [scope sync/save-on-blur in /work/My app]')
  assert.match(start_prompt(files, 'sync', '/work/example'), /^Plan the deliverable "Sync field"/)
  assert.deepEqual(['', 'sync', 'sync/banner'].map(scope => marked_scope(start_prompt(files, scope, '/work/example'))), ['', 'sync', 'sync/banner'])
  assert.equal(marked_root(start_prompt(files, 'sync', '/work/My app')), '/work/My app')
})

test('the repositories are the folders with a tree, or those right below a folder that only holds them', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-manager-roots-'))
  try {
    for (const tree of ['own', 'clones/b', 'clones/a', 'bare/a']) {
      fs.mkdirSync(path.join(top, tree, 'project'), { recursive: true })
      fs.writeFileSync(path.join(top, tree, 'project/PROJECT.md'), '# Example\n')
    }
    fs.mkdirSync(path.join(top, 'clones/no-tree'))
    fs.mkdirSync(path.join(top, 'bare/.git'))
    const at = (...names: string[]) => names.map(name => path.join(top, name))
    assert.deepEqual(repo_roots(at('own', 'clones', 'bare', 'gone')), at('own', 'clones/a', 'clones/b'))
    assert.equal(root_of(at('clones', 'clones/a'), path.join(top, 'clones/a/src')), path.join(top, 'clones/a'))
    assert.equal(root_of(at('clones/a'), path.join(top, 'clones/a-worktree')), undefined)
  } finally {
    fs.rmSync(top, { recursive: true })
  }
})

test('an answer moves the decision to the notes, unless it holds a private word', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-manager-repo-'))
  try {
    assert.deepEqual(read_repo(root), {})
    fs.mkdirSync(path.join(root, 'project'))
    fs.writeFileSync(path.join(root, 'project/decisions.md'), files['decisions.md'])
    fs.mkdirSync(path.join(root, '.local/share/vscode-llm-manager'), { recursive: true })
    fs.writeFileSync(path.join(root, '.local/share/vscode-llm-manager/private-words.txt'), 'SecretNet\n')

    assert.match(answer_decision(root, 'Which library?', 'The one on secretnet.', root) ?? '', /private words/)
    assert.deepEqual(read_repo(root), { 'decisions.md': files['decisions.md'] })
    assert.equal(answer_decision(root, 'Which library?', 'The first.', root), undefined)
    const after = read_repo(root)
    assert.equal(after['decisions.md'], '# Open decisions\n')
    assert.match(after['notes/decisions.md'] ?? '', /One or the other\.\n\nAnswer \(.*\): The first\./)
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})
