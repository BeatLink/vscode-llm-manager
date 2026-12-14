// The view in the right-hand sidebar: a webview that draws the chosen conversation's pane and sends
// its clicks to that conversation's plugin as actions.

import { randomBytes } from 'node:crypto'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { compare_versions, same_release } from '../../plugin/core/protocol.ts'
import { choose, session_for_label } from './select.ts'
import type { Choice } from './select.ts'
import type { BridgeServer, Session } from './server.ts'
import type { TabList } from './tabs.ts'
import type { ToView, FromView } from './view/messages.ts'

export const VIEW_ID = 'vscode-llm-manager.view'

function tab_key(tab: vscode.Tab | undefined): string {
  if (tab === undefined) return ''
  const input = tab.input
  const kind = input instanceof vscode.TabInputWebview ? input.viewType : input instanceof vscode.TabInputText ? input.uri.toString() : ''
  return `${tab.group.viewColumn}:${kind}:${tab.label}`
}

function is_conversation(tab: vscode.Tab | undefined): boolean {
  const input = tab?.input
  return input instanceof vscode.TabInputWebview && /claude/i.test(input.viewType)
}

export class PaneView implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined
  private picked: { session: string; tabKey: string } | undefined
  private lastTab: { session: string; at: number } | undefined
  private choice: Choice = { session: undefined, via: 'none' }
  private due = false

  private readonly extensionUri: vscode.Uri
  private readonly bridge: BridgeServer
  private readonly tabs: TabList

  private readonly version: string

  constructor(extensionUri: vscode.Uri, bridge: BridgeServer, tabs: TabList, version: string) {
    this.version = version
    this.extensionUri = extensionUri
    this.bridge = bridge
    this.tabs = tabs
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view
    const dist = vscode.Uri.joinPath(this.extensionUri, 'dist')
    // pictures a pane text names are drawn from the home folder or the workspace, nowhere else
    const roots = [dist, vscode.Uri.file(os.homedir()), ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri)]
    view.webview.options = { enableScripts: true, localResourceRoots: roots }
    view.webview.html = this.html(view.webview, dist)
    view.webview.onDidReceiveMessage((m: FromView) => this.receive(m))
    view.onDidChangeVisibility(() => this.refresh())
    this.refresh()
  }

  private receive(m: FromView): void {
    if (m.type === 'ready') this.refresh()
    if (m.type === 'open') void open_target(m.target)
    if (m.type === 'act') {
      const session = this.choice.session
      if (session === undefined || !this.bridge.queue(session, m.action)) {
        void vscode.window.showWarningMessage('That conversation is no longer connected.')
      }
    }
    if (m.type === 'pick') {
      this.picked = { session: m.session, tabKey: tab_key(vscode.window.tabGroups.activeTabGroup.activeTab) }
      this.refresh()
    }
  }

  // Redraws soon; a burst of changes is one redraw.
  refresh(): void {
    if (this.due) return
    this.due = true
    setTimeout(() => {
      this.due = false
      this.post()
    }, 50)
  }

  private tab_session(tab: vscode.Tab | undefined, connected: ReadonlySet<string>): string | undefined {
    if (!is_conversation(tab) || tab === undefined) return undefined
    return session_for_label(this.tabs.entries(), tab.label, connected)
  }

  private label(s: Session): string {
    const entry = this.tabs.entries().find(e => e.sessionId === s.id)
    const where = path.basename(s.cwd) || s.cwd
    return entry !== undefined ? `${entry.title} (${where})` : `${where} · ${s.id.slice(0, 8)}`
  }

  private post(): void {
    const sessions = [...this.bridge.sessions.values()]
    const connected = new Set(sessions.map(s => s.id))
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab
    const tabSession = this.tab_session(tab, connected)
    if (tabSession !== undefined && tabSession !== this.lastTab?.session) this.lastTab = { session: tabSession, at: Date.now() }

    this.choice = choose({
      sessions: new Map(sessions.map(s => [s.id, s.activity?.at ?? 0])),
      tab: tabSession,
      tabIsConversation: is_conversation(tab),
      lastTab: this.lastTab,
      picked: this.picked,
      tabKey: tab_key(tab),
    })

    const current = this.choice.session === undefined ? undefined : this.bridge.sessions.get(this.choice.session)
    const message: ToView = {
      type: 'show',
      sessions: sessions.map(s => ({ id: s.id, label: this.label(s) })),
      current: current?.id,
      via: this.choice.via,
      pane: current?.pane,
      now: Date.now(),
      cwd: current?.cwd ?? '',
      home: os.homedir(),
      files: this.view?.webview.asWebviewUri(vscode.Uri.file('/')).toString() ?? '',
      mismatch:
        current === undefined || same_release(current.pluginVersion, this.version)
          ? undefined
          : `This conversation's plugin is ${current.pluginVersion} and the extension ${this.version}: update the ${compare_versions(current.pluginVersion, this.version) < 0 ? 'plugin' : 'extension'}.`,
    }
    void this.view?.webview.postMessage(message)
  }

  private html(webview: vscode.Webview, dist: vscode.Uri): string {
    const nonce = randomBytes(16).toString('hex')
    const script = webview.asWebviewUri(vscode.Uri.joinPath(dist, 'view.js'))
    const diagrams = webview.asWebviewUri(vscode.Uri.joinPath(dist, 'mermaid.min.js'))
    const style = webview.asWebviewUri(vscode.Uri.joinPath(dist, 'view.css'))
    const csp = [
      "default-src 'none'",
      // mermaid writes a <style> into each diagram it draws; scripts stay locked to the nonce
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
      `img-src ${webview.cspSource} https: data:`,
      `font-src ${webview.cspSource}`,
    ].join('; ')
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${style}">
</head>
<body>
<main id="root"><p class="muted">Waiting for a Claude Code session…</p></main>
<script nonce="${nonce}" src="${diagrams}"></script>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`
  }
}

// A link pressed in the view: a web address opens in the browser, a file (path, or path:line) in
// the editor at its line.
async function open_target(target: string): Promise<void> {
  if (/^https?:\/\//i.test(target)) {
    await vscode.env.openExternal(vscode.Uri.parse(target))
    return
  }
  const m = /^(.*?)(?::(\d+))?$/.exec(target)
  const file = m?.[1] ?? target
  const line = m?.[2] === undefined ? undefined : Math.max(0, Number(m[2]) - 1)
  try {
    const uri = vscode.Uri.file(file)
    const stat = await vscode.workspace.fs.stat(uri)
    if (stat.type === vscode.FileType.Directory) {
      await vscode.commands.executeCommand('revealInExplorer', uri)
      return
    }
    const range = line === undefined ? undefined : new vscode.Range(line, 0, line, 0)
    await vscode.commands.executeCommand('vscode.open', uri, range === undefined ? {} : { selection: range })
  } catch {
    void vscode.window.showWarningMessage(`Not found: ${file}`)
  }
}

export function watch_tabs(view: PaneView): vscode.Disposable[] {
  return [
    vscode.window.tabGroups.onDidChangeTabs(() => view.refresh()),
    vscode.window.tabGroups.onDidChangeTabGroups(() => view.refresh()),
  ]
}
