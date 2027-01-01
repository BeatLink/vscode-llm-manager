import { migrate_saved } from './act.ts'
import { LAYOUT, to_lists } from './saved.ts'
import { apply, is_closed } from './tree.ts'
import { emptySaved } from './types.ts'
import type { CommentAuthor, Saved, Tasks } from './types.ts'

// ---------------------------------------------------------------- types

// The small settings every conversation shares.
export interface Store {
  get<T = unknown>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
}

// A store that earlier versions saved panes in, which is only read.
export interface EarlierStore {
  get(key: string): Promise<unknown>
  keys(): Promise<string[]>
}

export type FileEntry = { name: string; modified_at: number }

// The file operations a host gives; each rejects when it fails.
export interface Files {
  // a missing folder is empty
  list(folder: string): Promise<FileEntry[]>
  // undefined when the file is missing
  read(path: string): Promise<string | undefined>
  // makes the folders it needs, and the text is on the disk when it answers
  write(path: string, text: string): Promise<void>
  // replaces the target in one step
  rename(from: string, to: string): Promise<void>
  // gives the file a second name in one step, answering false when that name is taken
  link(from: string, to: string): Promise<boolean>
  remove(path: string): Promise<void>
}

// Where a host keeps its panes: <root>/panes, and what it took over from earlier versions in <root>/imported.
export type PaneFolder = { files: Files; root: string }

// Tells the person something about their saved pane. problem: what is wrong, the same words each time it is found.
export type Report = (text: string, problem: string) => void | Promise<void>

// A pane as it was opened, empty when its file is damaged: the file's text, absent when the file could not be written, and where a copy that is not shown is kept.
export type Opened = { saved: Saved; text?: string; other_copy?: string; is_damaged?: true }

export type Imported = { copied: number; failed: string[]; refused: string[] }

// ---------------------------------------------------------------- names

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const EARLIER_PANE = 'session:'
const EARLIER_INDEX = 'saved'
const DRAFT = '.tmp'
const EARLIER_LAYOUT = '.before-line-items.json'
// no save takes this long, so an older draft belongs to a process that is gone
const DEAD_DRAFT_MS = 24 * 60 * 60 * 1000

export function is_session_id(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID.test(id)
}

// A session id becomes a file name only here, so no id can lead out of the folder.
function path_in(panes: PaneFolder, folder: 'panes' | 'imported', id: string): string {
  if (!is_session_id(id)) throw new Error(`${JSON.stringify(id)} is not a session id`)
  return `${panes.root}/${folder}/${id}.json`
}

export function pane_path(panes: PaneFolder, id: string): string {
  return path_in(panes, 'panes', id)
}

export function imported_path(panes: PaneFolder, id: string): string {
  return path_in(panes, 'imported', id)
}

// Where the file of a pane stays as it was before notes became items of the tree. The dot keeps it from being a session id, so it is never listed as a pane.
export function earlier_layout_path(panes: PaneFolder, id: string): string {
  return `${pane_path(panes, id).slice(0, -'.json'.length)}${EARLIER_LAYOUT}`
}

export function is_earlier_pane(key: string): boolean {
  return key.startsWith(EARLIER_PANE) || key === EARLIER_INDEX
}

function unique_mark(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('')
}

// ---------------------------------------------------------------- whole files

// Writes under a name of its own first, so the target only ever holds a whole file.
async function with_draft<T>(files: Files, path: string, text: string, place: (draft: string) => Promise<T>): Promise<T> {
  const draft = `${path}.${unique_mark()}${DRAFT}`
  try {
    await files.write(draft, text)
    return await place(draft)
  } catch (error) {
    // non-blocking cleanup so a hung filesystem does not stall the error path a second time
    void files.remove(draft).catch(() => undefined)
    throw error
  }
}

async function replace_file(files: Files, path: string, text: string): Promise<void> {
  await with_draft(files, path, text, draft => files.rename(draft, path))
}

// Answers false, changing nothing, when the file is already there.
async function create_file(files: Files, path: string, text: string): Promise<boolean> {
  return with_draft(files, path, text, async draft => {
    const is_created = await files.link(draft, path)
    await files.remove(draft).catch(() => undefined)
    return is_created
  })
}

export function parse_pane(text: string): Saved | undefined {
  try {
    const value = JSON.parse(text) as Saved | null
    return Array.isArray(value?.tasks?.items) ? (value as Saved) : undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------- saving and loading

export function pane_text_of(saved: Saved): string {
  return JSON.stringify({ ...saved, tasks: to_lists(saved.tasks) })
}

// Keeps a file of the earlier layout beside the pane, word for word and once, before the first save in this layout replaces it.
async function keep_earlier_layout(panes: PaneFolder, id: string): Promise<void> {
  const text = await panes.files.read(pane_path(panes, id))
  if (text === undefined || parse_pane(text)?.tasks.counters?.layout === LAYOUT) return
  await create_file(panes.files, earlier_layout_path(panes, id), text)
}

export async function save_session(panes: PaneFolder, id: string, saved: Saved): Promise<void> {
  await keep_earlier_layout(panes, id)
  await replace_file(panes.files, pane_path(panes, id), pane_text_of(saved))
}

// Moves a pane file out of the way under a name that says why, and answers the new path.
export async function set_aside(panes: PaneFolder, id: string, reason: 'damaged' | 'other'): Promise<string> {
  const path = pane_path(panes, id)
  const kept = `${path.slice(0, -'.json'.length)}.${reason}-${unique_mark()}.json`
  await panes.files.rename(path, kept)
  return kept
}

type PaneRead = { text: string; saved: Saved }

async function read_pane(panes: PaneFolder, id: string, report: Report): Promise<PaneRead | 'damaged' | undefined> {
  const text = await panes.files.read(pane_path(panes, id))
  if (text === undefined) return undefined
  const saved = parse_pane(text)
  if (saved !== undefined) return { text, saved }
  const kept = await set_aside(panes, id, 'damaged')
  await report(`The saved pane of this conversation is damaged. The file is kept as ${kept}.`, `damaged ${kept}`)
  return 'damaged'
}

// A damaged file is reported and set aside; a file that cannot be read rejects and stays where it is.
export async function load_session(panes: PaneFolder, id: string, report: Report): Promise<Saved | undefined> {
  const found = await read_pane(panes, id, report)
  return found === 'damaged' ? undefined : found?.saved
}

// Every saved conversation, the last saved one last.
export async function list_session_ids(panes: PaneFolder): Promise<string[]> {
  return (await panes.files.list(`${panes.root}/panes`))
    .filter(entry => entry.name.endsWith('.json') && is_session_id(entry.name.slice(0, -'.json'.length)))
    .sort((a, b) => a.modified_at - b.modified_at || a.name.localeCompare(b.name))
    .map(entry => entry.name.slice(0, -'.json'.length))
}

export async function delete_session(panes: PaneFolder, id: string): Promise<void> {
  for (const path of [pane_path(panes, id), earlier_layout_path(panes, id)]) {
    if ((await panes.files.read(path)) !== undefined) await panes.files.remove(path)
  }
  await remove_drafts(panes, entry => entry.name.startsWith(`${id}.`))
}

async function remove_drafts(panes: PaneFolder, is_unwanted: (entry: FileEntry) => boolean): Promise<void> {
  for (const folder of [`${panes.root}/panes`, `${panes.root}/imported`]) {
    for (const entry of await panes.files.list(folder)) {
      const is_draft = entry.name.endsWith(DRAFT) || /\.tmp\.\d+$/.test(entry.name)
      if (is_draft && is_unwanted(entry)) await panes.files.remove(`${folder}/${entry.name}`).catch(() => undefined)
    }
  }
}

// Removes what saves that were cut off left behind, more than a day ago.
export async function remove_dead_drafts(panes: PaneFolder, now: number): Promise<void> {
  await remove_drafts(panes, entry => now - entry.modified_at > DEAD_DRAFT_MS)
}

// ---------------------------------------------------------------- panes from earlier versions

// imported/<id>.json holds the store's copy as it was last taken over. A copy that differs from it was
// saved since by a session on an earlier version, and one that equals it is never taken over again.

// The same tasks and notes, whatever the layout an earlier version saved them in.
function has_same_tasks(a: Saved, b: Saved): boolean {
  const text = (saved: Saved) => JSON.stringify(to_lists(migrate_saved(saved).tasks))
  return text(a) === text(b)
}

// Remembers a store copy as taken over, and answers where that copy can be found.
async function keep_import(panes: PaneFolder, id: string, copy: string, report: Report): Promise<string> {
  const path = imported_path(panes, id)
  try {
    await replace_file(panes.files, path, copy)
    return path
  } catch (error) {
    await report(`The copy of this pane in the plugin store could not be written to ${path}: ${error instanceof Error ? error.message : String(error)}.`, `not written ${path}`)
    return `the plugin store, entry ${EARLIER_PANE}${id}`
  }
}

// Puts the store's copy in the place of a file that still reads as expected; answers false when another window saved meanwhile.
async function replace_untouched(panes: PaneFolder, id: string, expected: string, copy: string): Promise<boolean> {
  const { files } = panes
  const path = pane_path(panes, id)
  const taken = await set_aside(panes, id, 'other')
  const put_back = async () => {
    await files.link(taken, path)
    await files.remove(taken)
  }
  // a save that landed in the free place is the later one, and then this file stays beside it
  const give_back = async () => {
    if (await files.link(taken, path)) await files.remove(taken)
  }
  let found: string | undefined
  try {
    found = await files.read(taken)
  } catch (error) {
    await give_back()
    throw error
  }
  if (found !== expected) {
    await give_back()
    return false
  }
  try {
    const is_created = await create_file(files, path, copy)
    await files.remove(taken)
    return is_created
  } catch (error) {
    await put_back()
    throw error
  }
}

// Loads a conversation's own pane, first taking over a newer copy from the store of an earlier version.
export async function open_session(panes: PaneFolder, id: string, earlier: EarlierStore, report: Report): Promise<Opened | undefined> {
  const { files } = panes
  const path = pane_path(panes, id)
  const value = await earlier.get(`${EARLIER_PANE}${id}`)
  const copy = value === undefined ? undefined : JSON.stringify(value)
  const saved = copy === undefined ? undefined : parse_pane(copy)
  const imported = await files.read(imported_path(panes, id))
  const found = await read_pane(panes, id, report)
  const current = found === 'damaged' ? undefined : found
  const shown: Opened | undefined = found === 'damaged' ? { saved: emptySaved(), is_damaged: true } : found
  if (copy === undefined || copy === imported) return shown

  const is_untouched = current === undefined || current.text === imported
  if (saved === undefined || !is_untouched) {
    const other_copy = await keep_import(panes, id, copy, report)
    const is_same = saved === undefined || current === undefined || has_same_tasks(current.saved, saved)
    return current === undefined || is_same ? shown : { ...current, other_copy }
  }

  try {
    const is_placed = current === undefined ? await create_file(files, path, copy) : await replace_untouched(panes, id, current.text, copy)
    // another window opened or saved this pane meanwhile, so it is read again
    if (!is_placed) return open_session(panes, id, earlier, report)
  } catch (error) {
    await report(`The pane could not be written to ${path}: ${error instanceof Error ? error.message : String(error)}. It is shown from the plugin store.`, `not written ${path}`)
    return { saved, ...(current === undefined ? {} : { text: current.text }) }
  }
  await keep_import(panes, id, copy, report)
  return { saved, text: copy }
}

// What the pane in memory knows of its file: whether it knows a text, and whether it knows the copy last taken over from the store.
export type Known = { is_known: (text: string) => Promise<boolean>; is_import_known: boolean }

// Makes the file free for a pane that is in memory already. A file that memory does not know is set aside, never replaced.
// Answers whether the file is the one memory knows, and where the copies with other tasks are kept.
export async function make_room(
  panes: PaneFolder,
  id: string,
  memory: Saved,
  { is_known, is_import_known }: Known,
  earlier: EarlierStore,
  report: Report,
): Promise<{ is_known_file: boolean; other_copies: string[] }> {
  // all is read before the file is moved, so a failure leaves nothing set aside that nobody is told of
  const imported = await panes.files.read(imported_path(panes, id))
  const value = await earlier.get(`${EARLIER_PANE}${id}`)
  const copy = value === undefined ? undefined : JSON.stringify(value)
  const found = await read_pane(panes, id, report)
  const current = found === 'damaged' ? undefined : found
  const is_known_file = current !== undefined && (await is_known(current.text))
  const is_free = current === undefined || is_known_file || (is_import_known && current.text === imported) || has_same_tasks(current.saved, memory)

  const other_copies: string[] = []
  if (!is_free) other_copies.push(await set_aside(panes, id, 'other'))
  if (copy !== undefined && copy !== imported) {
    const saved = parse_pane(copy)
    const kept = await keep_import(panes, id, copy, report)
    if (saved !== undefined && !has_same_tasks(saved, memory)) other_copies.push(kept)
  }
  return { is_known_file, other_copies }
}

export const COPY_REF = 'copy:'
export const COPY_OPTIONS = ['Keep the pane shown', 'Compare the two and bring over what is missing']

function has_open_question(tasks: Tasks, copy: string): boolean {
  return tasks.items.some(item => item.ref === `${COPY_REF}${copy}` && !is_closed(item.status))
}

// Adds a decision that waits for the person for each copy that has none open; with none to add, the same object comes back.
export function ask_about_copies(tasks: Tasks, copies: string[], shown: string, author: CommentAuthor): Tasks {
  return copies.filter(copy => !has_open_question(tasks, copy)).reduce(
    (state, copy) =>
      apply(
        state,
        [
          {
            op: 'add',
            kind: 'decision',
            title: 'There is another copy of this pane with other tasks or notes',
            description: `Shown here: ${shown}. Not shown: ${copy}.`,
            explanation: `This pane was changed in two places, by another window or an earlier version of the plugin. The pane you see is the one saved in ${shown}. The other copy is kept in ${copy}; nothing of it was added here and nothing was deleted.`,
            options: COPY_OPTIONS,
            ref: `${COPY_REF}${copy}`,
          },
        ],
        author,
      ).state,
    tasks,
  )
}

// Copies every pane of an earlier version's store that has no file yet; it only adds files, so it can stop anywhere and run again.
export async function import_sessions(panes: PaneFolder, earlier: EarlierStore): Promise<Imported> {
  const { files } = panes
  const result: Imported = { copied: 0, failed: [], refused: [] }
  const index = await earlier.get(EARLIER_INDEX)
  const order = Array.isArray(index) ? index.map(String) : []
  const ids = (await earlier.keys())
    .filter(key => key.startsWith(EARLIER_PANE))
    .map(key => key.slice(EARLIER_PANE.length))
    .sort((a, b) => order.indexOf(a) - order.indexOf(b))
  const done = new Set((await files.list(`${panes.root}/imported`)).map(entry => entry.name))

  for (const id of ids) {
    if (done.has(`${id}.json`)) continue
    if (!is_session_id(id)) {
      result.refused.push(id)
      continue
    }
    try {
      const value = await earlier.get(`${EARLIER_PANE}${id}`)
      if (value === undefined) continue
      const copy = JSON.stringify(value)
      if (parse_pane(copy) === undefined) {
        result.refused.push(id)
      } else {
        const is_created = await create_file(files, pane_path(panes, id), copy)
        // the conversation's own session settles a file that differs from the copy
        if (!is_created && (await files.read(pane_path(panes, id))) !== copy) continue
        if (is_created) result.copied += 1
      }
      await create_file(files, imported_path(panes, id), copy)
    } catch (error) {
      result.failed.push(`${id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return result
}
