// The files of the saved panes, through the engine's own file calls.

import type { EngineInterface } from 'claude-code'

import type { Files, PaneFolder } from '../core/index.ts'
import { dbg } from './debug.ts'

// ---------------------------------------------------------------- sizes

// $.fs refuses a read or a write over 4 MiB, so a larger file goes in parts.
const READ_BYTES = 4 * 1024 * 1024
// a UTF-16 unit takes at most three bytes, so a part of this length stays under the limit
const WRITE_UNITS = 1024 * 1024
// matches the timeout on external commands so a hung $.fs call cannot block the pane turn queue forever
export const FILE_TIMEOUT_MS = 60_000

function with_timeout<T>($: EngineInterface, label: string, work: Promise<T>, onLate?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = $.clock.after(FILE_TIMEOUT_MS, () => {
      if (settled) return
      settled = true
      reject(new Error(`${label} timed out after ${Math.round(FILE_TIMEOUT_MS / 1000)} s`))
    })
    work.then(
      value => {
        if (settled) {
          onLate?.()
          return
        }
        settled = true
        timer?.cancel?.()
        resolve(value)
      },
      error => {
        if (settled) return
        settled = true
        timer?.cancel?.()
        reject(error)
      },
    )
  })
}

function parts_of(text: string): string[] {
  const parts: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + WRITE_UNITS, text.length)
    const last = text.charCodeAt(end - 1)
    const is_split_pair = end < text.length && last >= 0xd800 && last <= 0xdbff
    if (is_split_pair) end -= 1
    parts.push(text.slice(start, end))
    start = end
  }
  return parts
}

// ---------------------------------------------------------------- file calls

async function run($: EngineInterface, argv: string[]): Promise<void> {
  const ran = await $.process.run(argv, { timeoutMs: FILE_TIMEOUT_MS })
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim() || `${argv[0]} ended with ${ran.exitCode}`)
}

async function read_large($: EngineInterface, path: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = await with_timeout($, `stat ${path}`, $.fs.stat(path))
    // the engine's TextDecoder keeps nothing between calls, so the bytes are joined before they are decoded
    const bytes = new Uint8Array(before.size)
    let offset = 0
    while (offset < before.size) {
      const { base64 } = await with_timeout($, `read ${path}`, $.fs.read(path, { as: 'bytes', offset, length: Math.min(READ_BYTES, before.size - offset) }))
      const part = Uint8Array.from(atob(base64), character => character.charCodeAt(0))
      if (part.length === 0) break
      bytes.set(part, offset)
      offset += part.length
    }
    const after = await with_timeout($, `stat ${path}`, $.fs.stat(path))
    const is_unchanged = after.version === before.version && after.size === before.size && after.mtimeMs === before.mtimeMs
    if (is_unchanged && offset === before.size) return new TextDecoder().decode(bytes)
  }
  throw new Error(`${path} kept changing while it was read`)
}

async function write_parts($: EngineInterface, path: string, parts: string[]): Promise<void> {
  const names = parts.map((_, index) => `${path}.${index}`)
  try {
    for (const [index, name] of names.entries()) {
      await with_timeout($, `write ${name}`, $.fs.write(name, parts[index] ?? ''), () => void $.fs.remove(name).catch(() => undefined))
    }
    await run($, ['sh', '-c', 'umask 077; target=$1; shift; cat -- "$@" > "$target"', 'sh', path, ...names])
  } finally {
    for (const name of names) void $.fs.remove(name).catch(() => undefined)
  }
}

async function has_command($: EngineInterface, command: string): Promise<boolean> {
  return (await $.process.run(['sh', '-c', 'command -v "$1"', 'sh', command], { timeoutMs: FILE_TIMEOUT_MS })).exitCode === 0
}

// Without this, a power cut soon after the rename could leave an empty file, so a failed flush fails the save.
async function flush_to_disk($: EngineInterface, path: string): Promise<void> {
  let ran: { exitCode: number; stderr: string }
  try {
    ran = await $.process.run(['sync', path], { timeoutMs: FILE_TIMEOUT_MS })
  } catch (error) {
    // a call rejects when the command cannot start, and also when it takes too long
    if (await has_command($, 'sync')) throw error
    dbg($, 'save', 'there is no sync command, so the pane is saved without a flush')
    return
  }
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim() || `sync ended with ${ran.exitCode}`)
}

export function engine_files($: EngineInterface): Files {
  return {
    list: async folder => {
      if (!(await with_timeout($, `exists ${folder}`, $.fs.exists(folder)))) return []
      return (await with_timeout($, `list ${folder}`, $.fs.list(folder)))
        .filter(entry => entry.kind === 'file')
        .map(entry => ({ name: entry.name, modified_at: entry.mtimeMs }))
    },
    read: async path => {
      if (!(await with_timeout($, `exists ${path}`, $.fs.exists(path)))) return undefined
      const { size } = await with_timeout($, `stat ${path}`, $.fs.stat(path))
      return size > READ_BYTES ? read_large($, path) : String(await with_timeout($, `read ${path}`, $.fs.read(path)))
    },
    write: async (path, text) => {
      const parts = parts_of(text)
      if (parts.length > 1) await write_parts($, path, parts)
      else await with_timeout($, `write ${path}`, $.fs.write(path, text), () => void $.fs.remove(path).catch(() => undefined))
      await flush_to_disk($, path)
    },
    rename: (from, to) => with_timeout($, `rename ${to}`, $.fs.rename(from, to)),
    link: async (from, to) => {
      try {
        await run($, ['ln', from, to])
        return true
      } catch (error) {
        if (await with_timeout($, `exists ${to}`, $.fs.exists(to))) return false
        throw error
      }
    },
    remove: path => with_timeout($, `remove ${path}`, $.fs.remove(path)),
  }
}

// ---------------------------------------------------------------- folder

export function pane_folder($: EngineInterface, home: string): PaneFolder {
  if (home === '') throw new Error('the home folder is not known')
  return { files: engine_files($), root: `${home}/.local/share/vscode-llm-manager` }
}
