// What the extension and its webview say to each other.

import type { Action, PaneState } from '../../../plugin/core/protocol.ts'
import type { Via } from '../select.ts'

export type ToView = {
  type: 'show'
  sessions: { id: string; label: string }[]
  current: string | undefined
  via: Via
  pane: PaneState | undefined
  now: number
  // where the shown session works, and the home folder, to resolve the file paths its texts name
  cwd: string
  home: string
  // the page's address for the file at / ; a picture's path is appended to it
  files: string
  // set when the shown session's plugin and this extension aren't the same release
  mismatch?: string
}

export type FromView =
  | { type: 'ready' }
  | { type: 'pick'; session: string }
  | { type: 'open'; target: string }
  // a click for the plugin: queued for the session the view shows
  | { type: 'act'; action: Action }
