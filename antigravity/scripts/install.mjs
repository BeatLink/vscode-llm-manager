// Installs the built plugin into Antigravity's plugin folder, as a copy (dist/ is built, not kept in
// git). An older Conversation plugin there, linked from ide-conversation-pane, is replaced; its saved
// panes come over the first time the new server starts.
import { cpSync, lstatSync, mkdirSync, readlinkSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const plugins = join(homedir(), '.gemini', 'config', 'plugins')
const dest = join(plugins, 'vscode-llm-manager')

rmSync(dest, { recursive: true, force: true })
mkdirSync(join(dest, 'dist'), { recursive: true })
for (const f of ['plugin.json', 'hooks.json', 'mcp_config.json', 'rules', 'assets']) cpSync(join(root, f), join(dest, f), { recursive: true })
for (const f of ['server.mjs', 'hook.mjs', 'app.html']) cpSync(join(root, 'dist', f), join(dest, 'dist', f))
console.log(`Installed the LLM Manager plugin for Antigravity in ${dest}`)

const old = join(plugins, 'conversation')
try {
  if (lstatSync(old).isSymbolicLink() && readlinkSync(old).includes('ide-conversation-pane')) {
    rmSync(old)
    console.log(`Removed the older Conversation plugin link at ${old}`)
  }
} catch {
  // none there
}
console.log('Restart Antigravity to load it.')
