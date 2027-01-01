// The view in the right-hand sidebar: a webview that draws the chosen conversation's pane and sends
// its clicks to that conversation's plugin as actions.

import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { compare_versions, same_release } from '../../plugin/core/protocol.ts'
import { PROJECT_DIR } from '../../plugin/core/repo.ts'
import type { RepoFiles } from '../../plugin/core/repo.ts'
import { answer_decision, read_repo } from './repo.ts'
import { choose, session_for_label } from './select.ts'
import type { Choice } from './select.ts'
import { GONE_MS, unsent, unsettled } from './server.ts'
import type { BridgeServer, Session } from './server.ts'
import type { TabList } from './tabs.ts'
import type { CssToView, ToView, FromView } from './view/messages.ts'
import { repo_block, start_prompt } from './view/repo.ts'
import type { RepoBlock } from './view/repo.ts'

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
  // the repository the block shows, its files read once until one changes
  private repo: { root: string; files: RepoFiles } | undefined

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
    if (m.type === 'ready') {
      this.refresh()
      this.sendCss()
    }
    if (m.type === 'open') void open_target(m.target)
    if (m.type === 'copy') {
      void vscode.env.clipboard.writeText(m.text).then(() => vscode.window.setStatusBarMessage(`Copied the ${m.what}`, 3000))
    }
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
    if (m.type === 'start') void this.start(m.scope)
    if (m.type === 'resolve') this.resolve(m.title, m.text)
  }

  // A new Claude Code tab with its prompt filled in, as op handoff opens one
  private async start(scope: string): Promise<void> {
    if (this.repo === undefined) return
    const opened = await Promise.resolve(this.bridge.onOpen?.(start_prompt(this.repo.files, scope))).catch(() => false)
    if (opened !== true) void vscode.window.showWarningMessage('A new Claude Code tab could not be opened.')
  }

  private resolve(title: string, text: string): void {
    if (this.repo === undefined) return
    try {
      const refusal = answer_decision(this.repo.root, title, text)
      if (refusal !== undefined) void vscode.window.showWarningMessage(refusal)
    } catch (e) {
      void vscode.window.showErrorMessage(`The answer was not written: ${(e as Error).message}`)
    }
    this.reread()
  }

  // The files under project/ changed
  reread(): void {
    this.repo = undefined
    this.refresh()
  }

  // The folder the shown session works in, else the first with a project/, else the first
  private repo_block(current: Session | undefined): RepoBlock | undefined {
    const folders = (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file')
    const folder_of = (s: Session) => vscode.workspace.getWorkspaceFolder(vscode.Uri.file(s.cwd))
    const folder = (current === undefined ? undefined : folder_of(current)) ?? folders.find(f => fs.existsSync(path.join(f.uri.fsPath, PROJECT_DIR))) ?? folders[0]
    if (folder === undefined) return undefined

    const root = folder.uri.fsPath
    if (this.repo?.root !== root) {
      this.repo = { root, files: {} }
      try {
        this.repo.files = read_repo(root)
      } catch (e) {
        void vscode.window.showWarningMessage(`The repository's tree could not be read: ${(e as Error).message}`)
      }
    }
    // a session outside every folder (a worktree beside the repository) counts for the one shown
    // one that stopped asking was killed: its row offers Start again
    const here = [...this.bridge.sessions.values()].filter(s => (folder_of(s) ?? folder).uri.fsPath === root && Date.now() - (s.asked ?? 0) < GONE_MS)
    const running = new Map(here.flatMap(s => (s.pane?.scope === undefined ? [] : [[s.pane.scope, s.id] as const])))
    return repo_block(folder.name, path.join(root, PROJECT_DIR), this.repo.files, running)
  }

  // The person's own stylesheet (see user_css_file), sent whole; the page lays it over the built-in one.
  sendCss(): void {
    let text = ''
    try {
      text = fs.readFileSync(user_css_file(), 'utf8')
    } catch {
      // no stylesheet of their own: the built-in look
    }
    const message: CssToView = { type: 'css', text }
    void this.view?.webview.postMessage(message)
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
      queued: current === undefined ? 0 : unsent(current),
      holding: current === undefined ? 0 : unsettled(current),
      repo: this.repo_block(current),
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
      // a folder in the workspace shows in the Explorer; one outside it (a scratchpad) in the file manager
      if (vscode.workspace.getWorkspaceFolder(uri) !== undefined) await vscode.commands.executeCommand('revealInExplorer', uri)
      else await vscode.env.openExternal(uri)
      return
    }
    const range = line === undefined ? undefined : new vscode.Range(line, 0, line, 0)
    await vscode.commands.executeCommand('vscode.open', uri, range === undefined ? {} : { selection: range })
  } catch {
    void vscode.window.showWarningMessage(`Not found: ${file}`)
  }
}

// Where the person's own stylesheet lives: the vscode-llm-manager.customCss setting, else
// $XDG_CONFIG_HOME/vscode-llm-manager/view.css. Edited there, it applies at once, with no rebuild.
export function user_css_file(): string {
  const set = vscode.workspace.getConfiguration('vscode-llm-manager').get<string>('customCss', '').trim()
  if (set !== '') return set.startsWith('~/') ? path.join(os.homedir(), set.slice(2)) : set
  const config = process.env.XDG_CONFIG_HOME !== undefined && process.env.XDG_CONFIG_HOME !== '' ? process.env.XDG_CONFIG_HOME : path.join(os.homedir(), '.config')
  return path.join(config, 'vscode-llm-manager', 'view.css')
}

const CSS_TEMPLATE = `/* Your own styles for the LLM Manager view, laid over the built-in ones: a rule here wins.
   Saved, it applies at once. The built-in stylesheet is dist/view.css in the extension; its
   classes include .card, .row, .title.t-live (open work), .title.t-waiting, .title.t-closed,
   .details, .chip, .usage and .bar. VS Code's theme colours are var(--vscode-…). */
`

// Watches the person's stylesheet (polled, so creating or replacing the file is seen too) and
// opens it for editing on request.
export function watch_css(view: PaneView): vscode.Disposable[] {
  let file = user_css_file()
  const listen = () => fs.watchFile(file, { interval: 1000 }, () => view.sendCss())
  listen()
  return [
    { dispose: () => fs.unwatchFile(file) },
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration('vscode-llm-manager.customCss')) return
      fs.unwatchFile(file)
      file = user_css_file()
      listen()
      view.sendCss()
    }),
    vscode.commands.registerCommand('vscode-llm-manager.editCss', async () => {
      const target = user_css_file()
      if (!fs.existsSync(target)) {
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, CSS_TEMPLATE)
      }
      await vscode.window.showTextDocument(vscode.Uri.file(target))
    }),
  ]
}

export function watch_tabs(view: PaneView): vscode.Disposable[] {
  return [
    vscode.window.tabGroups.onDidChangeTabs(() => view.refresh()),
    vscode.window.tabGroups.onDidChangeTabGroups(() => view.refresh()),
  ]
}

// Reads the repository's tree again when anything under project/ changes, the folder itself included: one that is removed
// whole is told as one change
export function watch_repo(view: PaneView): vscode.Disposable[] {
  const watcher = vscode.workspace.createFileSystemWatcher(`{**/${PROJECT_DIR},**/${PROJECT_DIR}/**}`)
  const reread = () => view.reread()
  return [watcher, watcher.onDidCreate(reread), watcher.onDidChange(reread), watcher.onDidDelete(reread), vscode.workspace.onDidChangeWorkspaceFolders(reread)]
}
