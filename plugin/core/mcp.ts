// MCP servers in the pane (Claude Code): which ones the session has, which are on, and the rules for
// holding them at the start and hiding their tools later. Pure: no engine, Node or DOM imports.
//
// The engine asks the plugin (`mcp.connect`) before it connects each server at a session's start;
// a server held there never connects and costs nothing. `$.mcp.connect` brings a held one in. There
// is no disconnect, so switching a connected server off removes its tools from the session's tool
// list (`tool.list`); tools a thread already declared stay declared until a compaction.

// on: connected, its tools offered. held: kept from connecting at the start. off: connected, its
// tools taken out of the session. The rest are why the engine left it unconnected.
export type McpStatus = 'on' | 'held' | 'off' | 'disabled' | 'auth' | 'failed' | 'unapproved' | 'policy' | 'unlisted'

export type McpServer = {
  // as /mcp lists it, and as $.mcp.connect takes it
  name: string
  status: McpStatus
  // how many tools it brought, once the tool list showed them
  tools?: number
  // the engine's sentence when it left the server unconnected
  message?: string
}

// The person's choices, kept across sessions: servers held at each start, but those in startOn
export type McpSettings = { offAtStart: boolean; startOn: string[] }

export const MCP_SETTINGS: McpSettings = { offAtStart: true, startOn: [] }
export const MCP_SETTINGS_KEY = 'mcp-settings'

// What the view draws (absent where the host can't switch servers)
export type McpPane = McpSettings & { servers: McpServer[] }

export function settings_of(stored: unknown): McpSettings {
  const s = (stored ?? {}) as Partial<McpSettings>
  return {
    offAtStart: typeof s.offAtStart === 'boolean' ? s.offAtStart : MCP_SETTINGS.offAtStart,
    startOn: Array.isArray(s.startOn) ? s.startOn.filter((x): x is string => typeof x === 'string') : [],
  }
}

// A server's name as its tools spell it: mcp__<segment>__<tool> (`claude.ai Gmail` → `claude_ai_Gmail`)
export function tool_segment(server: string): string {
  return server.replace(/[^A-Za-z0-9_-]/g, '_')
}

// The server segment of an MCP tool's name, undefined for any other tool
export function segment_of(tool: string): string | undefined {
  const m = /^mcp__(.+?)__/.exec(tool)
  return m?.[1]
}

// Whether a server is kept from connecting at the session's start. Only the engine's own raise is
// held (another plugin's $.mcp.connect is its choice), and never one of this plugin's own.
export function should_hold(server: string, settings: McpSettings, fromEngine: boolean, own: string): boolean {
  if (!fromEngine || !settings.offAtStart) return false
  if (server === own || server.startsWith(`plugin:${own}:`)) return false
  return !settings.startOn.includes(server)
}

export function upsert(list: readonly McpServer[], server: McpServer): McpServer[] {
  const i = list.findIndex(s => s.name === server.name)
  if (i < 0) return [...list, server]
  const next = [...list]
  next[i] = { ...list[i], ...server }
  return next
}

// Folds the session's tools into the list: each known server gets its tool count, and a server whose
// tools show up without a connect the plugin saw (a plugin's tools, a server joined by a reload) is
// listed as on. The plugin's own tools are left out.
export function with_tools(list: readonly McpServer[], tools: readonly { name: string; mcp: boolean }[], own: string): McpServer[] {
  const counts = new Map<string, number>()
  for (const t of tools) {
    if (!t.mcp) continue
    const seg = segment_of(t.name)
    if (seg === undefined || seg === tool_segment(own)) continue
    counts.set(seg, (counts.get(seg) ?? 0) + 1)
  }
  const known = new Set(list.map(s => tool_segment(s.name)))
  const next = list.map(s => {
    const n = counts.get(tool_segment(s.name))
    // an off server's tools are counted before the plugin takes them out, so its count stays
    return n === undefined ? s : { ...s, tools: n, ...(s.status === 'held' ? { status: 'on' as const } : {}) }
  })
  for (const [seg, n] of counts) if (!known.has(seg)) next.push({ name: seg, status: 'on', tools: n })
  return next
}

// The tools left once the servers switched off are taken out
export function without_off<T extends { name: string }>(tools: readonly T[], off: readonly string[]): T[] {
  if (off.length === 0) return [...tools]
  const segs = new Set(off.map(tool_segment))
  return tools.filter(t => {
    const seg = segment_of(t.name)
    return seg === undefined || !segs.has(seg)
  })
}

export function off_names(list: readonly McpServer[]): string[] {
  return list.filter(s => s.status === 'off').map(s => s.name)
}

export function is_running(s: McpServer): boolean {
  return s.status === 'on'
}

export function sort_servers(list: readonly McpServer[]): McpServer[] {
  const rank = (s: McpServer) => (s.status === 'on' ? 0 : s.status === 'off' || s.status === 'held' ? 1 : 2)
  return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

export function mcp_status_label(s: McpServer): string {
  switch (s.status) {
    case 'on':
      return s.tools === undefined ? 'on' : `on · ${s.tools} tool${s.tools === 1 ? '' : 's'}`
    case 'held':
      return 'off (held at start)'
    case 'off':
      return 'off (tools removed)'
    case 'disabled':
      return 'off in /mcp'
    case 'auth':
      return 'needs sign-in'
    case 'failed':
      return 'failed'
    case 'unapproved':
      return 'not approved'
    case 'policy':
      return 'blocked by policy'
    case 'unlisted':
      return 'not listed'
  }
}

// What Claude is told when servers go off mid-session
export function mcp_off_message(names: readonly string[]): string {
  return `The person switched off MCP server${names.length === 1 ? '' : 's'} ${names.join(', ')} in the conversation pane: ${names.length === 1 ? 'its' : 'their'} tools are gone from this session; don't call them.`
}

export function mcp_on_message(name: string): string {
  return `The person switched on MCP server ${name} in the conversation pane: its tools are available again (load them with ToolSearch if they are deferred).`
}
