import { expect, mock, test } from 'claude-code/testing'

const START = { cwd: '/', surface: 'vscode', isInteractive: true } as never

test('/trash command dispatches list, restore, and empty to delete-conversation.py --trash', async ($, on) => {
  mock.store(on)
  mock.session(on)
  mock.clock(on)
  const registered: string[] = []
  const ran: string[][] = []
  on('session.id', () => ({ value: 'trash-cmd' }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', (_: unknown, e: { name: string }) => (registered.push(e.name), { value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('config.list', () => ({ value: [{ key: 'vscode-llm-manager.enforcement', value: false }] }) as never)
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('fs.exists', () => ({ value: false }))
  on('fs.list', () => ({ value: [] }))
  on('fs.write', () => ({ value: undefined }))
  on('fs.rename', () => ({ value: undefined }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 0, mtimeMs: 1, isLink: false, version: 1 } }))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    ran.push(e.argv)
    return {
      value: {
        exitCode: 0,
        stdout: e.argv.join(' ').includes('$HOME') ? '/home/u' : `ok: ${e.argv.slice(2).join(' ')}`,
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    } as never
  })

  await $.session.start(START)
  expect(registered).toContain('trash')

  const listed = (await $.command.run({ command: 'trash', args: '' } as never)) as { text?: string }
  expect(listed.text).toBe('ok: --trash')

  const restored = (await $.command.run({ command: 'trash', args: 'restore 9b4bcbfd' } as never)) as { text?: string }
  expect(restored.text).toBe('ok: --trash restore 9b4bcbfd')

  const emptied = (await $.command.run({ command: 'trash', args: 'empty confirm' } as never)) as { text?: string }
  expect(emptied.text).toBe('ok: --trash empty confirm')
})
