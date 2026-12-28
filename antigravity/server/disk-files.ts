// The file calls of the saved panes, on the disk.

import { link, mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type { FileEntry, Files } from '../../plugin/core/index.ts'

function has_code(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === code
}

export const disk_files: Files = {
  async list(folder) {
    const entries: FileEntry[] = []
    const names = await readdir(folder).catch((error: unknown) => {
      if (has_code(error, 'ENOENT')) return [] as string[]
      throw error
    })
    for (const name of names) {
      // a file another process renamed or removed meanwhile is left out
      const found = await stat(join(folder, name)).catch(() => undefined)
      if (found?.isFile() === true) entries.push({ name, modified_at: found.mtimeMs })
    }
    return entries
  },

  async read(path) {
    try {
      return await readFile(path, 'utf8')
    } catch (error) {
      if (has_code(error, 'ENOENT')) return undefined
      throw error
    }
  },

  async write(path, text) {
    await mkdir(dirname(path), { recursive: true })
    const file = await open(path, 'w', 0o600)
    try {
      await file.writeFile(text, 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
  },

  rename: (from, to) => rename(from, to),

  async link(from, to) {
    try {
      await link(from, to)
      return true
    } catch (error) {
      if (has_code(error, 'EEXIST')) return false
      throw error
    }
  },

  remove: path => rm(path),
}
