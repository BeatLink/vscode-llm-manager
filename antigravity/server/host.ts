// What the pane service needs of the machine it runs on: gh, Antigravity's own conversations, and the home folder.

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { RunCommand } from '../../plugin/core/index.ts'
import type { PaneHost } from './pane.ts'

// Antigravity keeps each conversation in one file named by its id
function transcript_of(sessionId: string): string {
  const file = join(homedir(), '.gemini', 'antigravity', 'conversations', `${sessionId}.db`)
  return existsSync(file) ? file : ''
}

// runs gh for core/issues.ts
export const run_command: RunCommand = (argv, cwd) =>
  new Promise(done =>
    execFile(argv[0] ?? '', argv.slice(1), { timeout: 30_000, maxBuffer: 8 << 20, ...(cwd === undefined ? {} : { cwd }) }, (err, stdout, stderr) =>
      done({ exitCode: err === null ? 0 : typeof err.code === 'number' ? err.code : 1, stdout, stderr: stderr !== '' ? stderr : (err?.message ?? '') }),
    ),
  )

// Antigravity's language server deletes a conversation when asked with its CSRF token.
async function delete_conversation(sessionId: string): Promise<boolean> {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN
  if (!addr || !csrf || sessionId === '' || sessionId === 'default') return false
  try {
    const res = await fetch(`http://${addr}/product.v1.ConversationService/DeleteConversation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': csrf },
      body: JSON.stringify({ conversationId: sessionId }),
    })
    return res.ok
  } catch {
    return false
  }
}

export function this_machine(): PaneHost {
  return { home: homedir(), run: run_command, delete_conversation, transcript_of }
}
