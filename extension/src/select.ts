// Which conversation the view shows (docs/companion.md, "Which conversation the view shows").
// Pure: the extension feeds it what it sees, so the rules are tested without VS Code.

export type Via = 'tab' | 'active' | 'picked' | 'only' | 'none'

export type Choice = { session: string | undefined; via: Via }

export type Seen = {
  // the connected sessions, with when each was last typed in or acted on (0: never)
  sessions: ReadonlyMap<string, number>
  // the session of the conversation tab in front, when the tab list names one
  tab: string | undefined
  // whether the tab in front is a conversation tab at all
  tabIsConversation: boolean
  // the last session the tab layer named, and when
  lastTab: { session: string; at: number } | undefined
  // the person's pick from the dropdown, and the tab in front when they made it
  picked: { session: string; tabKey: string } | undefined
  tabKey: string
}

export function choose(seen: Seen): Choice {
  const live = (id: string | undefined): id is string => id !== undefined && seen.sessions.has(id)

  // a pick holds until the person moves to another tab
  if (seen.picked !== undefined && seen.picked.tabKey === seen.tabKey && live(seen.picked.session)) {
    return { session: seen.picked.session, via: 'picked' }
  }

  if (seen.tabIsConversation && live(seen.tab)) return { session: seen.tab, via: 'tab' }

  // newest of: the last tab named, and where the person last worked
  let best: Choice = { session: undefined, via: 'none' }
  let at = -1
  if (seen.lastTab !== undefined && live(seen.lastTab.session)) {
    best = { session: seen.lastTab.session, via: 'tab' }
    at = seen.lastTab.at
  }
  for (const [id, when] of seen.sessions) {
    if (when > 0 && when > at) {
      best = { session: id, via: 'active' }
      at = when
    }
  }
  if (best.session !== undefined) return best

  if (seen.sessions.size === 1) return { session: [...seen.sessions.keys()][0], via: 'only' }
  return { session: undefined, via: 'none' }
}

// Claude Code shortens a long title to its first 24 characters and an ellipsis; a tab's label may
// be either form.
export function same_title(label: string, title: string): boolean {
  const cut = (s: string) => (s.endsWith('…') ? s.slice(0, -1) : s)
  const a = label.trim()
  const b = title.trim()
  if (a === '' || b === '') return false
  if (a === b) return true
  if (b.endsWith('…') && a.startsWith(cut(b))) return true
  if (a.endsWith('…') && b.startsWith(cut(a))) return true
  return false
}

export type TabEntry = { sessionId: string; title: string }

// Checks the shape of Claude Code's private tab list before trusting any of it.
export function tab_entries(value: unknown): TabEntry[] | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const list = (value as Record<string, unknown>).panelTabSessions
  if (!Array.isArray(list)) return undefined
  const out: TabEntry[] = []
  for (const e of list) {
    if (typeof e !== 'object' || e === null) return undefined
    const { sessionId, title } = e as Record<string, unknown>
    if (typeof sessionId !== 'string' || typeof title !== 'string') return undefined
    out.push({ sessionId, title })
  }
  return out
}

// The one connected session whose tab title matches the label; none when no or several match.
export function session_for_label(entries: readonly TabEntry[], label: string, connected: ReadonlySet<string>): string | undefined {
  const hits = new Set(entries.filter(e => connected.has(e.sessionId) && same_title(label, e.title)).map(e => e.sessionId))
  return hits.size === 1 ? [...hits][0] : undefined
}
