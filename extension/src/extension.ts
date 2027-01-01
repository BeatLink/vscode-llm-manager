// The companion extension (docs/companion.md): it serves the bridge socket for this window, logs
// what the plugin sends to the "LLM Manager" output channel, and draws the chosen conversation's
// pane in a view in the right-hand sidebar (read only for now).

import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { run_folder } from '../../plugin/core/protocol.ts'
import type { Action } from '../../plugin/core/protocol.ts'
import { BridgeServer } from './server.ts'
import { check_plugin } from './install.ts'
import { TabList } from './tabs.ts'
import { PaneView, VIEW_ID, watch_css, watch_repo, watch_tabs } from './view.ts'

let server: BridgeServer | undefined

const CLAUDE_CODE_ID = 'anthropic.claude-code'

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

  // the window's workspace state, where Claude Code keeps its tab list: beside this extension's own
  // workspace storage folder
  const stateFile = ctx.storageUri === undefined ? undefined : path.join(path.dirname(ctx.storageUri.fsPath), 'state.vscdb')
  const view = new PaneView(ctx.extensionUri, bridge, new TabList(stateFile, line => out.info(line)), version)
  bridge.onChange = () => view.refresh()
  // a sibling session (the plugin's op handoff): a new Claude Code tab in this window, its prompt
  // filled in and left for the person to send
  bridge.onOpen = async prompt => {
    if (vscode.extensions.getExtension(CLAUDE_CODE_ID) === undefined) return false
    await vscode.commands.executeCommand('claude-vscode.editor.open', undefined, prompt)
    return true
  }

  // the plugin's half of the pair: offered once when missing, its version checked against ours
  setTimeout(() => void check_plugin(ctx, version, line => out.info(line)).catch(e => out.error(`Plugin check failed: ${(e as Error).message}`)), 3_000)

  ctx.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, view, { webviewOptions: { retainContextWhenHidden: true } }),
    ...watch_tabs(view),
    ...watch_css(view),
    ...watch_repo(view),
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
