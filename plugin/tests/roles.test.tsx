import { expect, mock, test } from 'claude-code/testing'
import {
  ROLE_TABLE,
  SPAWNABLE_ROLES,
  is_branch_move_command,
  is_landing_script_command,
  is_push_pr_merge_command,
  judge_shell_command,
  judge_write_path,
  role_of,
  spawn_refusal,
} from '../core/index.ts'

const START = { cwd: '/repo', surface: 'vscode', isInteractive: true } as never

test('ROLE_TABLE defines all five roles and spawn_refusal enforces Fable and role-only starts', () => {
  expect(Object.keys(ROLE_TABLE).sort()).toEqual(['builder', 'checker', 'coordinator', 'lander', 'researcher'])
  expect(SPAWNABLE_ROLES).toEqual(['researcher', 'builder', 'checker', 'lander'])

  // Fable is always refused for subagents regardless of roleFilesPresent
  expect(spawn_refusal('builder', 'claude-fable-1', false)).toMatch(/Fable/)
  expect(spawn_refusal('researcher', 'fable', true)).toMatch(/Fable/)

  // Non-role agents are refused only when roleFilesPresent is true
  expect(spawn_refusal('Explore', 'sonnet', false)).toBeUndefined()
  expect(spawn_refusal('Explore', 'sonnet', true)).toMatch(/only role agents/)
  expect(spawn_refusal('coordinator', 'opus', true)).toMatch(/only role agents/)

  // Valid spawnable roles on non-Fable models pass
  for (const role of SPAWNABLE_ROLES) {
    expect(spawn_refusal(role, 'opus', true)).toBeUndefined()
  }
})

test('judge_write_path follows the exact 6-step write order across all roles', () => {
  const scratchDir = '/home/u/.claude/tmp/claude-1000/-repo/sess-1'
  const screenshotDirs = ['/tmp/shots']
  const worktreeTop = '/repo/.claude/worktrees/task-a'

  // 1. Scratch folder allowed for every agent role
  for (const roleName of SPAWNABLE_ROLES) {
    const spec = role_of(roleName)!
    expect(judge_write_path(spec, `${scratchDir}/notes.md`, { scratchDir, targetGitTop: '/repo' })).toBeUndefined()
  }

  // 2. Researcher and lander refused everywhere outside scratch
  expect(judge_write_path(ROLE_TABLE.researcher, '/tmp/out.txt', { scratchDir })).toMatch(/researcher may only write/)
  expect(judge_write_path(ROLE_TABLE.lander, `${worktreeTop}/a.ts`, { scratchDir, targetGitTop: worktreeTop, worktreeTop })).toMatch(/lander may only write/)

  // 3. Checker allowed in screenshot dir outside any repo, refused inside any repo or other non-scratch dir
  expect(judge_write_path(ROLE_TABLE.checker, '/tmp/shots/view.png', { scratchDir, screenshotDirs })).toBeUndefined()
  expect(judge_write_path(ROLE_TABLE.checker, '/tmp/shots/view.png', { scratchDir, screenshotDirs, targetGitTop: '/tmp/shots' })).toMatch(/checker may only write/)
  expect(judge_write_path(ROLE_TABLE.checker, `${worktreeTop}/a.ts`, { scratchDir, screenshotDirs, targetGitTop: worktreeTop })).toMatch(/checker may only write/)

  // 4. Builder: git-ignored path allowed
  expect(judge_write_path(ROLE_TABLE.builder, '/repo/dist/out.js', { scratchDir, isGitIgnored: true, targetGitTop: '/repo', worktreeTop })).toBeUndefined()

  // 5. Builder: path outside any repository allowed
  expect(judge_write_path(ROLE_TABLE.builder, '/tmp/scratch.json', { scratchDir, worktreeTop })).toBeUndefined()

  // 6. Builder: task worktree allowed; shared checkout and other worktree refused
  expect(judge_write_path(ROLE_TABLE.builder, `${worktreeTop}/src/a.ts`, { scratchDir, targetGitTop: worktreeTop, worktreeTop })).toBeUndefined()
  expect(judge_write_path(ROLE_TABLE.builder, '/repo/src/a.ts', { scratchDir, targetGitTop: '/repo', worktreeTop })).toMatch(/shared checkout or another worktree/)
  expect(judge_write_path(ROLE_TABLE.builder, '/repo/.claude/worktrees/other/src/a.ts', { scratchDir, targetGitTop: '/repo/.claude/worktrees/other', worktreeTop })).toMatch(
    /shared checkout or another worktree/,
  )
})

test('judge_shell_command blocks push/PR/merge and shared-checkout branch moves except lander via land.py', () => {
  expect(is_push_pr_merge_command('git push origin feat/x')).toBe(true)
  expect(is_push_pr_merge_command('npm test && gh pr create --title x')).toBe(true)
  expect(is_push_pr_merge_command('gh pr merge 42 --squash')).toBe(true)
  expect(is_push_pr_merge_command('echo "git push origin main"')).toBe(false)
  expect(is_landing_script_command('python3 ~/.claude/scripts/land.py --pr 42')).toBe(true)
  expect(is_landing_script_command('cd /repo && python3 ~/.claude/scripts/land.py')).toBe(true)
  expect(is_landing_script_command('python3 land.py && git push origin main')).toBe(false)
  expect(is_branch_move_command('git checkout main')).toBe(true)
  expect(is_branch_move_command('git switch -c feat/x')).toBe(true)
  expect(is_branch_move_command('git status')).toBe(false)

  // Push refused when landingScriptAvailable is true, allowed when false
  expect(judge_shell_command(ROLE_TABLE.builder, 'git push origin feat/x', false, true)).toMatch(/builder may not run push/)
  expect(judge_shell_command(ROLE_TABLE.builder, 'git push origin feat/x', false, false)).toBeUndefined()
  // Lander allowed via land.py, refused raw git push
  expect(judge_shell_command(ROLE_TABLE.lander, 'python3 ~/.claude/scripts/land.py', true, true)).toBeUndefined()
  expect(judge_shell_command(ROLE_TABLE.lander, 'git push origin feat/x', false, true)).toMatch(/lander may not run push/)
  // Branch move in shared checkout refused, allowed in worktree
  expect(judge_shell_command(ROLE_TABLE.builder, 'git checkout main', true, true)).toMatch(/move branches in a shared checkout/)
  expect(judge_shell_command(ROLE_TABLE.builder, 'git checkout main', false, true)).toBeUndefined()
})

test('live hooks enforce role spawns, Fable refusal, write paths, and push commands when enforcement is on', async ($, on) => {
  mock.store(on)
  mock.session(on)
  mock.clock(on)
  const scratchDir = '/home/u/.claude/tmp/claude-1000/-repo/role-sess'
  const worktreeTop = '/repo/.claude/worktrees/task-28'
  let enforced = true
  let nextId = 0

  on('session.id', () => ({ value: 'role-sess' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.info', () => ({ value: { scratchpadDir: scratchDir } }) as never)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('config.list', () => ({ value: [{ key: 'vscode-llm-manager.enforcement', value: enforced }] }) as never)
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('fs.exists', (_: unknown, e: { path: string }) => ({
    value: e.path.endsWith('/.claude/agents/lander.md') || e.path.endsWith('/.claude/scripts/land.py'),
  }))
  on('fs.list', () => ({ value: [] }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.rename', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 0, mtimeMs: 1, isLink: false, version: 1 } }))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const joined = e.argv.join(' ')
    if (joined.includes('$HOME')) return { value: { exitCode: 0, stdout: '/home/u', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
    if (joined.includes('rev-parse --show-toplevel')) {
      const dir = e.argv[2] ?? ''
      const top = dir.startsWith(worktreeTop) ? worktreeTop : dir.startsWith('/repo') ? '/repo' : ''
      return { value: { exitCode: top === '' ? 128 : 0, stdout: top, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
    }
    if (joined.includes('check-ignore')) {
      return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
    }
    if (joined.includes('--git-common-dir')) {
      const dir = e.argv[2] ?? ''
      const out = dir.startsWith(worktreeTop) ? `${worktreeTop}/.git\n/repo/.git` : '/repo/.git\n/repo/.git'
      return { value: { exitCode: 0, stdout: out, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
    }
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  on('agent.spawn', () => ({ agentId: `agent-${++nextId}`, model: 'claude-opus-5-6' }) as never)
  on('tool.call', () => ({ result: 'ok' }) as never)

  await $.session.start(START)

  // Non-role and Fable spawns are refused when enforcement is on
  const badRole = (await $.agent.spawn({ subagentType: 'Explore', prompt: 'Look around' } as never)) as { deny?: string }
  expect(badRole.deny).toMatch(/only role agents/)
  const fable = (await $.agent.spawn({ subagentType: 'builder', model: 'claude-fable', prompt: 'Build' } as never)) as { deny?: string }
  expect(fable.deny).toMatch(/Fable/)

  // Researcher spawn succeeds; write outside scratch is refused, inside scratch allowed
  const res = (await $.agent.spawn({ subagentType: 'researcher', prompt: 'Investigate' } as never)) as { agentId?: string }
  expect(res.agentId).toBe('agent-1')
  const resBadEdit = (await $.tool.call({ tool: 'Write', agentId: 'agent-1', file_path: '/repo/a.ts' } as never)) as { deny?: string }
  expect(resBadEdit.deny).toMatch(/researcher may only write/)
  const resScratch = (await $.tool.call({ tool: 'Write', agentId: 'agent-1', file_path: `${scratchDir}/findings.md` } as never)) as { deny?: string }
  expect(resScratch.deny).toBeUndefined()

  // Builder spawn with worktree in prompt: worktree edit allowed, shared checkout edit & git push refused
  const bld = (await $.agent.spawn({ subagentType: 'builder', prompt: `Work in ${worktreeTop}` } as never)) as { agentId?: string }
  expect(bld.agentId).toBe('agent-2')
  const bldWorktree = (await $.tool.call({ tool: 'Edit', agentId: 'agent-2', file_path: `${worktreeTop}/src/app.ts` } as never)) as { deny?: string }
  expect(bldWorktree.deny).toBeUndefined()
  const bldShared = (await $.tool.call({ tool: 'Edit', agentId: 'agent-2', file_path: '/repo/src/app.ts' } as never)) as { deny?: string }
  expect(bldShared.deny).toMatch(/shared checkout or another worktree/)
  const bldPush = (await $.tool.call({ tool: 'Bash', agentId: 'agent-2', command: 'git push origin feat/x' } as never)) as { deny?: string }
  expect(bldPush.deny).toMatch(/builder may not run push/)

  // Turning enforcement off lets calls through again
  enforced = false
  const offPush = (await $.tool.call({ tool: 'Bash', agentId: 'agent-2', command: 'git push origin feat/x' } as never)) as { deny?: string }
  expect(offPush.deny).toBeUndefined()
})
