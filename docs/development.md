# Development

## Layout

See [How it works](architecture.md) for what each file holds. Logic that does not need the engine
goes in `plugin/core/` as plain, tested functions; `plugin/hooks/register.tsx` wires it to the engine and draws the
pane.

## Checks

From the repo root:

```sh
claude plugin test plugin       # the test suite (plugin/tests/vscode-llm-manager.test.tsx)
claude plugin validate plugin   # the manifest, the hooks module and the state contract
python3 -m unittest discover -s plugin/scripts -p 'test_*.py'   # the delete script's leftovers, sweep and saved pane
```

`validate` passes with warnings: it type-checks without `allowImportingTsExtensions`, so every
`.ts` import is reported, plus a few older type errors in the tests' stand-ins. Real type errors show
in a `tsc` run over `hooks/register.tsx` with the plugin-authoring types and that option on.

The `check` job in `.github/workflows/check.yml` runs all three on every pull request and on `main`,
with the typecheck and tests of the extension and of the Antigravity plugin. The ruleset on `main` requires
the job by its name, `check`, so a failing step blocks the merge. A new check is a step of that job:
a job of its own would not block anything. The plugin's checks need no sign-in and no secret.

The job installs Claude Code from npm at the version in `CLAUDE_CODE_VERSION`, set in that file and
nowhere else. To raise it, run the checks above on the new version, change that line and open a pull
request: its own check then runs on the new version.

The tests mount the pane on each surface with sample data, press its buttons and read what Claude is
sent, with the engine's events answered by test stand-ins (`mock.store`, `mock.session`,
`mock.clock`, or `on('<event>', ...)`).

## The companion extension

The VS Code extension lives in `extension/` (see [the companion design](companion.md)). It bundles
the bridge's types from `plugin/core/protocol.ts`.

```sh
cd extension
npm ci             # in each worktree of its own; never link node_modules from another checkout
npm test           # the bridge server's tests, under plain Node
npm run typecheck
npm run build      # dist/extension.js
```

To try it, start VS Code or VSCodium with `--extensionDevelopmentPath=<clone>/extension`. The
**LLM Manager** output channel logs each session that connects and what it sends; the command
*LLM Manager: Show connected Claude Code sessions* lists them.
The view is the **LLM Manager** tab in the right-hand sidebar. Its page is `src/view/main.ts` and
`src/view/view.css`, bundled to `dist/view.js` and `dist/view.css`; after `npm run build`,
*Developer: Reload Webviews* loads a change without restarting.

## The Antigravity plugin

`antigravity/` builds the Antigravity half from the same core and view (see
[the companion design](companion.md#antigravity)).

```sh
cd antigravity
npm ci
npm run typecheck
npm test                      # the pane service, the built MCP server over stdio, the hooks
npm run build -- --preview    # dist/: server.mjs, hook.mjs, app.html, and preview.html
npm run install:local         # copies it into ~/.gemini/config/plugins/vscode-llm-manager
```

`dist/preview.html` holds the page in a stand-in host (`scripts/preview/host.ts`) that runs the real
`PaneService` over a store in memory, seeded from `scripts/preview/sample.json`; `?theme=dark` and
`?expand=D.2.2` set it up for a screenshot. Chromium's headless `--virtual-time-budget` waits for the
page to draw; Firefox's `--screenshot` fires before it does.

## Trying a change

Install from a local marketplace that points at your working copy:

```
/plugin marketplace add /path/to/your/clone
/plugin install vscode-llm-manager@<marketplace>
```

After an edit, bump the version in `plugin/.claude-plugin/plugin.json`, then:

```
claude plugin marketplace update <marketplace>
claude plugin update vscode-llm-manager@<marketplace>
```

and run `/reload-plugins` in a session to load it. A reload keeps the pane's state; the module's own
variables start over.

## Conventions

- A change that alters the state's shape keeps loading what earlier versions saved (see `to_tree` in
  `core/saved.ts`, and the `?? default` reads in `show_saved`). An earlier version that opens the same pane
  must still show what it holds, until every window is reloaded.
- Every text Claude is given lives in `core/rules.ts`, so it can be read and tested in one place.
- The version follows semver: a feature bumps the minor version, a fix the patch.
- Add or update a test with every behaviour change, and keep the README's feature list in step.

## Releasing

The plugin, the extension and the Antigravity plugin share one version: `plugin/.claude-plugin/plugin.json`,
`extension/package.json` (and lines 3 and 9 of its `package-lock.json`), `antigravity/package.json` and
`antigravity/plugin.json` always say the same (a test checks the first two).

1. Bump every version. Then refresh `npmDepsHash` in `flake.nix` on **every** release, not only when
   dependencies change: the hash covers the lockfile's own version lines
   (`nix run nixpkgs#prefetch-npm-deps -- extension/package-lock.json`). Check it with
   `nix build .#vscode-extension`, and once pushed, build `github:BeatLink/vscode-llm-manager/<rev>#vscode-extension --refresh`:
   a local build can pass on a stale hash.
2. Run the checks above, for both halves.
   Add the release to `CHANGELOG.md` (newest first): it ships inside the extension and shows on its
   marketplace page.
3. Package the extension: `cd extension && npm run package` writes
   `vscode-llm-manager-<version>.vsix` at the repo root.
4. Push the commit, then publish the release with the package, named as the plugin's install offer
   expects:

   ```sh
   gh release create v<version> vscode-llm-manager-<version>.vsix --title "vscode-llm-manager <version>" --notes "…"
   ```

   Publishing the release starts `.github/workflows/open-vsx.yml`, which sends the same `.vsix` to
   Open VSX (namespace `beatlink`) with the `OVSX_PAT` repository secret. Run it by hand for a tag
   with `gh workflow run open-vsx.yml -f tag=v<version>`.
5. Users get the plugin with `/plugin update vscode-llm-manager@vscode-llm-manager`; the extension
   from the release or from Open VSX (`beatlink.vscode-llm-manager`).
