// The page in Antigravity is the VS Code extension's view, unchanged. The view talks to its host
// through acquireVsCodeApi().postMessage and listens for 'show' messages; this stands in for VS Code:
// it answers with the MCP server's pane_state and pane_act tools, sends what a click asks the agent
// through the MCP App's own message and context calls, and opens links through the host.

import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps'
import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps'

import type { FromView, ToView } from '../../extension/src/view/messages.ts'
import type { PageEffect, Snapshot } from '../server/pane.ts'

const app = new App({ name: 'LLM Manager', version: '__VERSION__' }, {})

let current: string | undefined
let picked = false
let latest: Snapshot | undefined

function show(snap: Snapshot): void {
  latest = snap
  current = snap.sessionId
  const view: ToView = {
    type: 'show',
    repos: [],
    sessions: snap.sessions,
    current: snap.sessionId,
    via: picked ? 'picked' : 'active',
    pane: snap.pane,
    now: Date.now(),
    cwd: snap.cwd,
    home: snap.home,
    // pictures by path have no file address in an MCP App
    files: '',
  }
  window.postMessage(view, '*')
}

function toast(text: string): void {
  let el = document.getElementById('toast')
  if (el === null) {
    el = document.createElement('div')
    el.id = 'toast'
    document.body.append(el)
  }
  el.textContent = text
  el.hidden = false
  window.setTimeout(() => {
    if (el !== null && el.textContent === text) el.hidden = true
  }, 2600)
}

// Words that were not sent, stacked over the pane until each is put away
function keep(text: string, said: string): void {
  let stack = document.getElementById('undelivered-stack')
  if (stack === null) {
    stack = document.createElement('div')
    stack.id = 'undelivered-stack'
    document.body.append(stack)
  }
  const notice = document.createElement('section')
  notice.className = 'undelivered'
  const why = document.createElement('p')
  why.textContent = said
  const words = document.createElement('textarea')
  words.readOnly = true
  words.value = text
  words.setAttribute('aria-label', 'Your text')
  const button = (label: string, press: () => void): HTMLButtonElement => {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'btn secondary'
    el.textContent = label
    el.addEventListener('click', press)
    return el
  }
  const copy = () => navigator.clipboard.writeText(text).then(
    () => toast('Copied your text'),
    () => {
      words.select()
      toast('Your text is selected: copy it with the keyboard.')
    },
  )
  const dismiss = () => {
    notice.remove()
    if (stack !== null && stack.childElementCount === 0) stack.remove()
  }
  notice.append(why, words, button('Copy', () => void copy()), button('Put away', dismiss))
  stack.append(notice)
}

function snapshot_of(x: unknown): Snapshot | undefined {
  const s = x as Snapshot | undefined
  return s !== undefined && s !== null && typeof s.sessionId === 'string' && s.pane !== undefined ? s : undefined
}

let busy = false
async function refresh(): Promise<void> {
  if (busy) return
  try {
    const res = await app.callServerTool({ name: 'pane_state', arguments: current === undefined ? {} : { sessionId: current } })
    const snap = snapshot_of(res.structuredContent)
    if (snap !== undefined) show(snap)
  } catch {
    // the server restarting: the next round reads it again
  }
}

async function carry_out(effect: PageEffect): Promise<void> {
  const caps = app.getHostCapabilities()
  switch (effect.type) {
    case 'submit':
      if (caps?.message === undefined) {
        toast('Antigravity does not take messages from this pane; type it in the chat.')
        return
      }
      await app.sendMessage({ role: 'user', content: [{ type: 'text', text: effect.text }] })
      return
    case 'fill':
      if (caps?.updateModelContext !== undefined) {
        await app.updateModelContext({ content: [{ type: 'text', text: `The person points at ${effect.text.trim()} in the LLM Manager pane.` }] })
        toast(`Attached ${effect.text.trim()} to your next message`)
        return
      }
      try {
        await navigator.clipboard.writeText(effect.text)
        toast(`Copied ${effect.text.trim()}`)
      } catch {
        toast(effect.text.trim())
      }
      return
    case 'toast':
      toast(effect.text)
      return
    case 'undelivered':
      keep(effect.text, effect.said)
      return
  }
}

async function act(m: Extract<FromView, { type: 'act' }>): Promise<void> {
  busy = true
  try {
    const res = await app.callServerTool({ name: 'pane_act', arguments: { ...(current === undefined ? {} : { sessionId: current }), action: m.action } })
    const out = res.structuredContent as { snapshot?: unknown; effects?: PageEffect[] } | undefined
    const snap = snapshot_of(out?.snapshot)
    if (snap !== undefined) show(snap)
    for (const effect of out?.effects ?? []) await carry_out(effect)
  } catch (e) {
    toast(`Could not do that: ${e instanceof Error ? e.message : String(e)}`)
  } finally {
    busy = false
  }
}

async function open(target: string): Promise<void> {
  const url = /^https?:\/\//i.test(target) ? target : `file://${target.replace(/:(\d+)$/, '')}`
  try {
    await app.openLink({ url })
  } catch {
    toast(`Could not open ${target}`)
  }
}

function theme(ctx: McpUiHostContext | undefined): void {
  if (ctx === undefined) return
  if (ctx.theme !== undefined) {
    applyDocumentTheme(ctx.theme)
    // the view and its diagrams read VS Code's body classes
    document.body.classList.toggle('vscode-dark', ctx.theme === 'dark')
    document.body.classList.toggle('vscode-light', ctx.theme !== 'dark')
  }
  if (ctx.styles?.variables !== undefined) applyHostStyleVariables(ctx.styles.variables)
  if (ctx.styles?.css?.fonts !== undefined) applyHostFonts(ctx.styles.css.fonts)
}

let started = false
async function start(): Promise<void> {
  if (started) return
  started = true
  app.ontoolresult = result => {
    const snap = snapshot_of(result.structuredContent)
    if (snap !== undefined && (!picked || snap.sessionId === current)) show(snap)
  }
  app.onhostcontextchanged = ctx => {
    theme(ctx)
    if (latest !== undefined) show(latest)
  }
  await app.connect()
  theme(app.getHostContext())
  await refresh()
  window.addEventListener('focus', () => void refresh())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh()
  })
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void refresh()
  }, 5_000)
}

;(globalThis as { acquireVsCodeApi?: () => { postMessage(m: FromView): void } }).acquireVsCodeApi = () => ({
  postMessage(m: FromView): void {
    switch (m.type) {
      case 'ready':
        void start()
        return
      case 'pick':
        picked = true
        current = m.session
        void refresh()
        return
      case 'act':
        void act(m)
        return
      case 'open':
        void open(m.target)
        return
      case 'copy':
        navigator.clipboard.writeText(m.text).then(
          () => toast(`Copied the ${m.what}`),
          () => toast(m.text),
        )
        return
    }
  },
})
