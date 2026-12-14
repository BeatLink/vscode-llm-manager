// Renders the pictures and diagrams a pane text names, once each, into files under the user's cache
// directory, and keeps what is ready in memory. A draw asks drawn(): ready, pending (the pane is
// drawn again when it is) or failed.
import type { EngineInterface } from 'claude-code'

import { DATA_LIMIT, SVG_LIMIT, locate, media_key, picture_svg } from '../core/media.ts'
import type { Part } from '../core/media.ts'

export type Drawn =
  | { state: 'pending' }
  | { state: 'ready'; svg: string }
  | { state: 'ready'; png: string; width: number; height: number }
  | { state: 'failed'; why: string }

type Place = { dir: string; home: string }

const cache = new Map<string, Drawn>()
let place: Promise<Place> | undefined
let mmdc: Promise<string[]> | undefined

let home_known: string | undefined

// The home directory once known; until then '~', and the pane is drawn again when it is
export function home_now($: EngineInterface): string {
  if (home_known === undefined) {
    void where($).then(
      p => {
        home_known = p.home
        return $.ui.invalidate('ui.render')
      },
      () => undefined,
    )
  }
  return home_known ?? '~'
}

// The cache directory and home, read once from the environment
export function where($: EngineInterface): Promise<Place> {
  place = place ?? $.process
    .run(['sh', '-c', 'd="${XDG_CACHE_HOME:-$HOME/.cache}/vscode-llm-manager/media"; mkdir -p "$d" && printf "%s\\n%s" "$d" "$HOME"'])
    .then(r => {
      const [dir = '', home = '/'] = r.stdout.split('\n')
      return { dir, home }
    })
  return place
}

function dims(text: string): [number, number] {
  const [w = 1, h = 1] = text.trim().split(' ').map(Number)
  return [w || 1, h || 1]
}

// mermaid-cli from PATH, else from nixpkgs
function mermaid_cli($: EngineInterface): Promise<string[]> {
  mmdc ??= $.process
    .run(['sh', '-c', 'command -v mmdc'])
    .then(r => (r.exitCode === 0 && r.stdout.trim() !== '' ? [r.stdout.trim()] : ['nix', 'shell', 'nixpkgs#mermaid-cli', '-c', 'mmdc']))
  return mmdc
}

// What a media part looks like now; a first ask starts its render and redraws the pane when done
export function drawn($: EngineInterface, part: Part, cwd: string, home: string, terminal: boolean): Drawn {
  if (part.kind === 'md') return { state: 'failed', why: 'not media' }
  if (part.kind === 'svg' && !terminal) {
    return part.source.length <= SVG_LIMIT ? { state: 'ready', svg: part.source } : { state: 'failed', why: 'drawing too large' }
  }

  const source = part.kind === 'image' ? JSON.stringify(locate(part.src, cwd, home) ?? part.src) : part.source
  const key = `${media_key(part.kind, source)}${terminal ? '-t' : ''}`
  const got = cache.get(key)
  if (got !== undefined) return got

  cache.set(key, { state: 'pending' })
  void produce($, part, cwd, terminal, key)
    .catch((e: unknown): Drawn => ({ state: 'failed', why: e instanceof Error ? e.message : String(e) }))
    .then(d => {
      cache.set(key, d)
      return $.ui.invalidate('ui.render')
    })
    .catch(() => undefined)
  return { state: 'pending' }
}

async function run($: EngineInterface, argv: string[], timeoutMs = 60_000): Promise<string> {
  const r = await $.process.run(argv, { timeoutMs })
  if (r.exitCode !== 0) throw new Error(`${argv[0] === 'nix' ? 'mmdc' : (argv[0] ?? '').split('/').pop()}: ${(r.stderr || r.stdout).trim().split('\n').pop() || 'failed'}`)
  return r.stdout
}

async function produce($: EngineInterface, part: Part, cwd: string, terminal: boolean, key: string): Promise<Drawn> {
  const { dir, home } = await where($)
  const base = `${dir}/${key}`

  // a result from an earlier session
  if (!terminal && (await $.fs.exists(`${base}.svg`))) return { state: 'ready', svg: String(await $.fs.read(`${base}.svg`)) }
  if (terminal && (await $.fs.exists(`${base}.png`))) return png_drawn($, `${base}.png`)

  let raster: string
  if (part.kind === 'mermaid') {
    await $.fs.write(`${base}.mmd`, part.source)
    await $.fs.write(
      `${dir}/mermaid.json`,
      JSON.stringify({ htmlLabels: false, flowchart: { htmlLabels: false }, fontFamily: 'sans-serif', themeVariables: { fontFamily: 'sans-serif' } }),
    )
    const cli = await mermaid_cli($)
    const common = ['-q', '-i', `${base}.mmd`, '-c', `${dir}/mermaid.json`, '-b', 'white']
    if (!terminal) {
      await run($, [...cli, ...common, '-o', `${base}.raw.svg`, '--no-font-embed'], 600_000)
      const svg = sized(String(await $.fs.read(`${base}.raw.svg`)))
      if (svg.length <= SVG_LIMIT) return keep_svg($, base, svg)
    }
    await run($, [...cli, ...common, '-o', `${base}.raw.png`, '-s', '2'], 600_000)
    raster = `${base}.raw.png`
  } else if (part.kind === 'svg') {
    await $.fs.write(`${base}.raw.svg`, part.source)
    raster = `${base}.raw.svg`
  } else if (part.kind === 'image') {
    const at = locate(part.src, cwd, home)
    if (at === undefined) throw new Error(`cannot load ${part.src}`)
    if ('url' in at) {
      await run($, ['curl', '-fsSL', '--max-time', '30', '--max-filesize', '25000000', '-o', `${base}.src`, at.url], 45_000)
      raster = `${base}.src`
    } else {
      if (!(await $.fs.exists(at.file))) throw new Error(`no such file: ${at.file}`)
      raster = at.file
    }
    if (!terminal && /\.svg$/i.test(raster)) {
      const svg = String(await $.fs.read(raster))
      if (svg.length <= SVG_LIMIT) return keep_svg($, base, svg)
    }
  } else {
    throw new Error('not media')
  }

  if (terminal) {
    await run($, ['magick', `${raster}[0]`, '-auto-orient', '-resize', '1600x1600>', '-strip', `${base}.png`])
    return png_drawn($, `${base}.png`)
  }

  // the largest picture whose data fits an Svg source
  for (const side of [1600, 1200, 900, 700, 500, 350]) {
    const out = `${base}.${side}.webp`
    await run($, ['magick', `${raster}[0]`, '-auto-orient', '-resize', `${side}x${side}>`, '-strip', '-quality', '82', out])
    const { base64 } = (await $.fs.read(out, { as: 'bytes' })) as { base64: string }
    if (base64.length <= DATA_LIMIT) {
      const [w, h] = dims(await run($, ['magick', 'identify', '-format', '%w %h', out]))
      return keep_svg($, base, picture_svg(base64, 'image/webp', w, h))
    }
  }
  throw new Error('picture too large to draw')
}

// mermaid writes width="100%" and a max-width style; a picture drawn at its own size reads better
function sized(svg: string): string {
  const box = /viewBox="[\d.-]+ [\d.-]+ ([\d.]+) ([\d.]+)"/.exec(svg)
  if (box === null) return svg
  return svg.replace(/^(<svg[^>]*?)\swidth="100%"/, `$1 width="${box[1]}" height="${box[2]}"`)
}

async function keep_svg($: EngineInterface, base: string, svg: string): Promise<Drawn> {
  await $.fs.write(`${base}.svg`, svg)
  return { state: 'ready', svg }
}

async function png_drawn($: EngineInterface, file: string): Promise<Drawn> {
  const [width, height] = dims(await run($, ['magick', 'identify', '-format', '%w %h', file]))
  return { state: 'ready', png: file, width, height }
}
