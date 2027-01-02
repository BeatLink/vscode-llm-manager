// What the extension and its webview say to each other.

import type { Action, PaneState } from '../../../plugin/core/protocol.ts'
import type { Via } from '../select.ts'
import type { RepoBlock } from './repo.ts'

// the person's own stylesheet, laid over the built-in one; '' for none
export type CssToView = { type: 'css'; text: string }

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
  // clicks the plugin has not taken yet (it takes them between its tool calls and turns)
  queued?: number
  // clicks the view keeps showing over this pane: the queued ones and those the plugin has taken
  // but not yet answered with a newer pane
  holding?: number
  // the trees of the workspace's repositories, whichever session is shown; none without a folder, and on other hosts
  repos: RepoBlock[]
}

export type FromView =
  | { type: 'ready' }
  | { type: 'pick'; session: string }
  | { type: 'open'; target: string }
  // text for the clipboard, with what it is for the confirmation
  | { type: 'copy'; text: string; what: string }
  // a click for the plugin: queued for the session the view shows
  | { type: 'act'; action: Action }
  // opens a new session for a scope of a repository's tree
  | { type: 'start'; root: string; scope: string }
  // the person's answer to an open decision of a repository
  | { type: 'resolve'; root: string; title: string; text: string }
