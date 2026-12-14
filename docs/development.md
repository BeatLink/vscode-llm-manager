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
```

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

- A change that alters the state's shape keeps loading what earlier versions saved (see the letter-id
  conversion in `migrate_ids`, and the `?? default` reads in `restore`).
- Every text Claude is given lives in `core/rules.ts`, so it can be read and tested in one place.
- The version follows semver: a feature bumps the minor version, a fix the patch.
- Add or update a test with every behaviour change, and keep the README's feature list in step.

## Releasing

The plugin and the extension share one version: `plugin/.claude-plugin/plugin.json` and
`extension/package.json` always say the same (a test checks it).

1. Bump both versions. If `extension/package-lock.json` changed, refresh `npmDepsHash` in `flake.nix`
   (`nix run nixpkgs#prefetch-npm-deps -- extension/package-lock.json`) and check `nix build .#vscode-extension`.
2. Run the checks above, for both halves.
3. Package the extension: `cd extension && npm run package` writes
   `vscode-llm-manager-<version>.vsix` at the repo root.
4. Push the commit, then publish the release with the package, named as the plugin's install offer
   expects:

   ```sh
   gh release create v<version> vscode-llm-manager-<version>.vsix --title "vscode-llm-manager <version>" --notes "…"
   ```

5. Users get the plugin with `/plugin update vscode-llm-manager@vscode-llm-manager`; the extension
   from the release (and its marketplace, once published there).
