// What the extension and its webview say to each other.

import type { PaneState } from '../../../plugin/core/protocol.ts'
import type { Via } from '../select.ts'

export type ToView = {
  type: 'show'
  sessions: { id: string; label: string }[]
  current: string | undefined
  via: Via
  pane: PaneState | undefined
  now: number
}

export type FromView = { type: 'ready' } | { type: 'pick'; session: string }
