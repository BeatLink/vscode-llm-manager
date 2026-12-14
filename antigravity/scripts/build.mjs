// Builds the Antigravity plugin into dist/: the MCP server, the hook, and the page (the VS Code
// extension's view with this folder's bridge, its stylesheet and mermaid inlined into one file).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = resolve(root, 'dist')
const version = JSON.parse(readFileSync(resolve(root, 'plugin.json'), 'utf8')).version
const stamp = text => text.replaceAll('__VERSION__', version)
// the view's own imports resolve from extension/ first, then from here
const nodePaths = [resolve(root, 'node_modules')]
mkdirSync(dist, { recursive: true })

for (const [entry, out] of [
  ['server/main.ts', 'server.mjs'],
  ['hooks/hook.ts', 'hook.mjs'],
]) {
  const res = await build({
    entryPoints: [resolve(root, entry)],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    nodePaths,
    banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
  })
  writeFileSync(resolve(dist, out), stamp(res.outputFiles[0].text))
}

const js = await build({
  entryPoints: [resolve(root, 'ui/app.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  nodePaths,
})
const css = await build({
  entryPoints: [resolve(root, '../extension/src/view/view.css')],
  bundle: true,
  write: false,
  minify: true,
})
const require = createRequire(resolve(root, 'package.json'))
const mermaid = readFileSync(require.resolve('mermaid/dist/mermaid.min.js'), 'utf8')
const safe = text => text.replace(/<\/script>/gi, '<\\/script>')
const html = readFileSync(resolve(root, 'ui/index.html'), 'utf8')
  .replace('/* __STYLES__ */', () => readFileSync(resolve(root, 'ui/host.css'), 'utf8') + css.outputFiles[0].text)
  .replace('/* __DIAGRAMS__ */', () => safe(mermaid))
  .replace('/* __SCRIPT__ */', () => safe(stamp(js.outputFiles[0].text)))
writeFileSync(resolve(dist, 'app.html'), html)

// dist/preview.html: the page in a stand-in host, to try it in a browser (scripts/preview/host.ts)
if (process.argv.includes('--preview')) {
  const host = await build({
    entryPoints: [resolve(root, 'scripts/preview/host.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    nodePaths,
  })
  writeFileSync(
    resolve(dist, 'preview.html'),
    `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>LLM Manager preview</title><style>
html,body{margin:0;height:100%;font:13px system-ui,sans-serif}body{display:flex;flex-direction:column}
html[data-theme=dark] body{background:#111;color:#ccc}#app{flex:1;border:0;width:100%}
#log{margin:0;padding:6px 12px 6px 28px;max-height:20%;overflow:auto;border-top:1px solid #8884;font-size:12px}
</style></head><body><iframe id="app" title="LLM Manager"></iframe><ol id="log"></ol><script>${safe(host.outputFiles[0].text)}</script></body></html>`,
  )
}

console.log(`Built the Antigravity plugin ${version} into dist/.`)
