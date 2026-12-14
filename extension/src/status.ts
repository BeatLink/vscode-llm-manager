// What `claude plugin list --json` says about the vscode-llm-manager plugin. No VS Code imports, so
// the tests run it under plain Node.

export type PluginStatus = { state: 'missing' } | { state: 'disabled'; version: string } | { state: 'installed'; version: string }

// Reads `claude plugin list --json`; undefined when the output isn't the list expected.
export function plugin_status(json: string): PluginStatus | undefined {
  let list: unknown
  try {
    list = JSON.parse(json)
  } catch {
    return undefined
  }
  if (!Array.isArray(list)) return undefined
  const mine = list.find(p => typeof p === 'object' && p !== null && typeof (p as { id?: unknown }).id === 'string' && (p as { id: string }).id.startsWith('vscode-llm-manager@')) as
    | { version?: unknown; enabled?: unknown }
    | undefined
  if (mine === undefined) return { state: 'missing' }
  const version = typeof mine.version === 'string' ? mine.version : ''
  return mine.enabled === false ? { state: 'disabled', version } : { state: 'installed', version }
}
