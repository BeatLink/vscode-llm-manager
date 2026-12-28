// Opens a conversation's saved pane as this version holds it, with a question in it when another copy of the pane exists.

import { ANTIGRAVITY_HOST, ask_about_copies, migrate_saved, open_session, pane_path, save_session } from '../../plugin/core/index.ts'
import type { Report, Saved } from '../../plugin/core/index.ts'
import type { PaneStore } from './file-store.ts'

export async function open_pane(store: PaneStore, session_id: string, report: Report): Promise<Saved | undefined> {
  const found: string[] = []
  const pane = await open_and_ask(store, session_id, async (text, problem) => {
    found.push(problem)
    await report(text, problem)
  })
  await store.keepNoticesOf(session_id, found)
  return pane
}

async function open_and_ask(store: PaneStore, session_id: string, report: Report): Promise<Saved | undefined> {
  const { panes } = store
  const opened = await open_session(panes, session_id, store, report)
  if (opened === undefined || opened.is_damaged === true) return undefined
  const pane = migrate_saved(opened.saved)
  if (opened.other_copy === undefined) return pane

  const tasks = ask_about_copies(pane.tasks, [opened.other_copy], pane_path(panes, session_id), ANTIGRAVITY_HOST.defaultAuthor)
  // the question is still open from an earlier opening
  if (tasks === pane.tasks) return pane
  await report(`There is another copy of this pane with other tasks or notes. It is kept in ${opened.other_copy}.`, `other copy ${opened.other_copy}`)
  await save_session(panes, session_id, { ...pane, tasks })
  return { ...pane, tasks }
}
