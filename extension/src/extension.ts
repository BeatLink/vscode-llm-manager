// The companion extension (docs/companion.md). Stage 2: it serves the bridge socket for this
// window and logs what the plugin sends to the "LLM Manager" output channel. The view comes in
// stage 3.

import * as os from 'node:os'
import * as vscode from 'vscode'

import { run_folder } from '../../plugin/core/protocol.ts'
import type { Action } from '../../plugin/core/protocol.ts'
import { BridgeServer } from './server.ts'

let server: BridgeServer | undefined

function workspace_folders(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath)
}

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const out = vscode.window.createOutputChannel('LLM Manager', { log: true })
  ctx.subscriptions.push(out)

  if (process.platform === 'win32') {
    out.warn('The bridge uses a Unix socket; Windows is not supported yet.')
    return
  }

  const version = String((ctx.extension.packageJSON as { version?: string }).version ?? '')
  const folder = run_folder(process.env.XDG_RUNTIME_DIR, os.homedir())
  const bridge = new BridgeServer(folder, process.pid, version, line => out.info(line))
  try {
    await bridge.start(workspace_folders())
  } catch (e) {
    out.error(`The bridge could not start: ${(e as Error).message}`)
    return
  }
  server = bridge

  ctx.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => bridge.setFolders(workspace_folders())),

    vscode.commands.registerCommand('vscode-llm-manager.showSessions', () => {
      const lines = [...bridge.sessions.values()].map(
        s => `${s.id}  ${s.cwd}  state ${s.seq}  last ${s.activity === undefined ? 'none' : `${s.activity.kind} ${new Date(s.activity.at).toLocaleTimeString()}`}`,
      )
      out.info(lines.length === 0 ? 'No sessions connected.' : `Connected sessions:\n${lines.join('\n')}`)
      out.show(true)
    }),

    // For trying the bridge before the view exists: sends one action to the session last active.
    vscode.commands.registerCommand('vscode-llm-manager.sendAction', async () => {
      const sessions = [...bridge.sessions.values()].sort((a, b) => (b.activity?.at ?? 0) - (a.activity?.at ?? 0))
      const target = sessions[0]
      if (target === undefined) {
        void vscode.window.showWarningMessage('No Claude Code session is connected.')
        return
      }
      const text = await vscode.window.showInputBox({ prompt: `Action JSON for session ${target.id}`, value: '{"type":"compact"}' })
      if (text === undefined) return
      try {
        bridge.queue(target.id, JSON.parse(text) as Action)
        out.info(`queued for ${target.id}: ${text}`)
      } catch (e) {
        void vscode.window.showErrorMessage(`Not JSON: ${(e as Error).message}`)
      }
    }),
  )
}

export async function deactivate(): Promise<void> {
  await server?.stop()
  server = undefined
}
