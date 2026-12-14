// The extension's half of "either half installs the other" (docs/companion.md): on start it asks the
// claude command line whether the vscode-llm-manager plugin is installed, offers to install it once,
// and says when the two halves' versions don't belong together.

import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { compare_versions, same_release } from '../../plugin/core/protocol.ts'
import { plugin_status } from './status.ts'

export const MARKETPLACE = 'BeatLink/vscode-llm-manager'
export const PLUGIN = 'vscode-llm-manager@vscode-llm-manager'
const DECLINED = 'pluginOfferDeclined'

function run(cmd: string, args: string[], timeout = 120_000): Promise<{ ok: boolean; out: string }> {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: err === null, out: `${stdout}${stderr}`.trim() })
    })
  })
}

// The claude command line: on PATH, else the one Claude Code's extension carries.
async function claude_cli(): Promise<string | undefined> {
  if ((await run('claude', ['--version'], 15_000)).ok) return 'claude'
  const ext = vscode.extensions.getExtension('anthropic.claude-code')
  if (ext === undefined) return undefined
  const bundled = path.join(ext.extensionPath, 'resources', 'native-binary', process.platform === 'win32' ? 'claude.exe' : 'claude')
  return fs.existsSync(bundled) ? bundled : undefined
}

export async function check_plugin(ctx: vscode.ExtensionContext, version: string, log: (line: string) => void): Promise<void> {
  const cli = await claude_cli()
  if (cli === undefined) {
    log('No claude command line found; the plugin check is skipped.')
    return
  }
  const listed = await run(cli, ['plugin', 'list', '--json'], 30_000)
  const status = listed.ok ? plugin_status(listed.out) : undefined
  if (status === undefined) {
    log(`Could not read the installed plugins: ${listed.out.slice(0, 200)}`)
    return
  }

  if (status.state === 'installed' || status.state === 'disabled') {
    log(`The vscode-llm-manager plugin ${status.version} is installed${status.state === 'disabled' ? ' but turned off' : ''}.`)
    if (status.state === 'disabled') {
      void vscode.window.showWarningMessage('The vscode-llm-manager Claude Code plugin is installed but turned off, so the LLM Manager view stays empty. Turn it on with /plugin in Claude Code.')
    }
    if (!same_release(status.version, version)) {
      const older = compare_versions(status.version, version) < 0 ? 'plugin' : 'extension'
      const pick = await vscode.window.showWarningMessage(
        `The vscode-llm-manager plugin is ${status.version} and this extension ${version}: update the ${older} so the two match.`,
        ...(older === 'plugin' ? ['Update the plugin'] : []),
      )
      if (pick === 'Update the plugin') await update_plugin(cli, log)
    }
    return
  }

  if (ctx.globalState.get<boolean>(DECLINED) === true) return
  const pick = await vscode.window.showInformationMessage(
    'LLM Manager draws its view from the vscode-llm-manager Claude Code plugin, which is not installed. Install it?',
    'Install',
    'Not now',
    "Don't ask again",
  )
  if (pick === "Don't ask again") await ctx.globalState.update(DECLINED, true)
  if (pick !== 'Install') return
  await install_plugin(cli, log)
}

async function install_plugin(cli: string, log: (line: string) => void): Promise<void> {
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Installing the vscode-llm-manager plugin…' }, async () => {
    const added = await run(cli, ['plugin', 'marketplace', 'add', MARKETPLACE])
    log(`marketplace add: ${added.out}`)
    const installed = await run(cli, ['plugin', 'install', PLUGIN])
    log(`plugin install: ${installed.out}`)
    if (installed.ok) {
      void vscode.window.showInformationMessage('Installed. Run /reload-plugins in each open Claude Code conversation (new ones have it already).')
    } else {
      void vscode.window.showErrorMessage(`Could not install the plugin: ${installed.out.slice(0, 300)}`)
    }
  })
}

async function update_plugin(cli: string, log: (line: string) => void): Promise<void> {
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Updating the vscode-llm-manager plugin…' }, async () => {
    const market = await run(cli, ['plugin', 'marketplace', 'update', 'vscode-llm-manager'])
    log(`marketplace update: ${market.out}`)
    const updated = await run(cli, ['plugin', 'update', PLUGIN])
    log(`plugin update: ${updated.out}`)
    if (updated.ok) void vscode.window.showInformationMessage('Updated. Run /reload-plugins in each open Claude Code conversation.')
    else void vscode.window.showErrorMessage(`Could not update the plugin: ${updated.out.slice(0, 300)}`)
  })
}
