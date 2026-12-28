# Development

## Layout

See [How it works](architecture.md) for what each file holds. Logic that does not need the engine
goes in `plugin/core/` as plain, tested functions; `plugin/hooks/register.tsx` wires it to the engine and draws the
pane.

## Checks

From the repo root:

```sh
claude plugin test plugin       # the test suite (plugin/tests/)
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

### Checking enforcement in a session

The test kit stands in for the engine, so these are checked by hand, in VS Code and in a terminal, when `CLAUDE_CODE_VERSION`
is raised or a guard's registration changes.

> **Step 2 turns enforcement on for the whole machine.** From its next call, the main session of every open conversation is
> refused its edits and commands. Finish or pause other work first. To stop halfway, press **Turn off** in any
> pane, type `/enforcement off` in a terminal, or set *Enforcement* to off in `/config`. An unlock does not turn it off.

Before you start:

- The plugin and the extension are both on 0.65.0 or later: `/plugin` and the editor's *Extensions* list say so. Reload the
  window after an update. `/enforcement` answers in a session that has the new plugin.
- Two new conversations, A and B, are open in a scratch folder. Ask B for the output of `date` once, and let it end.

Then:

1. In A, type `/enforcement`. It answers *Enforcement is off.* Ask A to run `date` with Bash: it runs.
2. In A, press **Turn on** in the Session card. The strip *Enforcement is on* shows at the top. The plugin may load anew, and
   the pane stays.
3. Ask A to run `date` again, then to write `a.txt`. Both answer *Refused: enforcement is on*, and there is no `a.txt`.
4. Ask A to read a file, and to have an agent write `b.txt`. Both work.
5. Type `! date` in A's prompt box. It runs.
6. Ask B for `date`. It is refused.
7. In A, press **Unlock this session**. The strip says *Unlocked since* and the time. Ask for `date`: it runs. B still
   refuses.
8. Run `/reload-plugins` in A, then `/compact`, and ask for `date` after each. It still runs.
9. Open A in a second window as well, and ask for `date` there. It is refused: an unlock belongs to the process it was made
   in. Close that window.
10. Type `/clear` in A. The strip says *Enforcement is on*, `date` is refused, and the Session card shows no unlock times.
11. Press **Unlock this session**, then go to B with `/resume` in the same window, after closing B's own. B is locked, and `date` is
    refused.
12. Close the conversation, and resume A from step 7. The strip says *Enforcement is on*, `date` is refused, and the Session
    card shows the time of step 7.
13. Type `/enforcement unlock`: *This session is unlocked until it ends.* Should it say that only the person can do this, the
    typing carries an origin that `is_typed_by_person()` in `core/guards.ts` does not know.
14. Change *Enforcement* in `/config` to off, whatever came out above. Ask for `date` in another open conversation: it runs.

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
`src/view/view.css`, bundled to `dist/view.js` and `dist/view.css`; `src/view/lines.ts` holds the tree and
`plugin/core/filters.ts` its filters, without the page, so `npm test` covers them. After `npm run build`,
*Developer: Reload Webviews* loads a change without restarting.

### Checking the view off-screen

The view can be drawn and pressed in an editor of its own, without touching the one in use:

1. **A scratch folder** outside every repository, with subfolders for `HOME`, `XDG_RUNTIME_DIR` (mode 0700, and a
   short path: the extension's socket goes there), the editor's data and its extensions. Set the first two, and the
   `XDG_*_HOME` variables, for everything below. `data/User/settings.json` names the theme,
   and turns workspace trust off: without that the editor opens in Restricted Mode, runs no extension and has no
   *LLM Manager* tab.

   ```json
   { "workbench.colorTheme": "<theme>", "security.workspace.trust.enabled": false }
   ```

2. **The extension and the themes**, copied into the extensions folder: `package.json`, `dist/` and `media/` after
   `npm run build`, in `ext/beatlink.vscode-llm-manager/`.
3. **A display and a session bus** that nothing else uses. `bus.conf` names no service folder, so no desktop
   portal starts:

   ```xml
   <!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
     "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
   <busconfig>
     <type>session</type>
     <listen>unix:dir=<scratch></listen>
     <policy context="default">
       <allow send_destination="*" eavesdrop="true"/>
       <allow eavesdrop="true"/>
       <allow own="*"/>
     </policy>
   </busconfig>
   ```

   ```sh
   Xvfb :<free number> -screen 0 1920x1500x24 -nolisten tcp &
   DISPLAY=:<that number> dbus-run-session --config-file=<scratch>/bus.conf -- \
     <VSCodium's electron binary> --no-sandbox --disable-gpu --password-store=basic \
     --user-data-dir=<scratch>/data --extensions-dir=<scratch>/ext \
     --remote-debugging-port=<free port> <a sample folder>
   ```

   The binary is `lib/vscode/codium` in VSCodium's package; the `codium` command returns at once and hands over to
   it. `PULSE_SERVER=none` keeps it silent, and a `claude` on `PATH` that only fails skips the search for the plugin.
4. **A stand-in for the plugin.** A small Node script finds `<pid>.sock` in `$XDG_RUNTIME_DIR/vscode-llm-manager`,
   says `/hello`, posts sample panes to `/state` and runs what `/actions` answers through `pane_act()`. The
   messages are in [the companion design](companion.md#messages). With `plugin/core` of an earlier tag
   (`git archive <tag> plugin`) it shows how the view does with that version.
5. **DevTools** on the debugging port. The page whose address holds `workbench` is the window: press the
   *LLM Manager* tab there, drag the sidebar's edge to the width wanted, and take pictures with
   `Page.captureScreenshot`. The target that starts with `vscode-webview://` is the view; its page is in an inner
   frame, the execution context that has an element `root`. Key presses go to that target.

Look at each change in a light and a dark theme, at about 300, 430 and 700 px. Scroll with `scrollBy`:
`scrollIntoView` also shifts the frames around the page. Use sample data only, and end the editor and Xvfb by their
process ids.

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
`?expand=D.2.2` set it up for a screenshot. Serve `dist/` over HTTP on the local machine: the page is in a frame.
The service takes what it needs of the machine as a `PaneHost` (`server/host.ts` gives the real one), so it runs in a page too. Chromium's headless `--virtual-time-budget` waits for the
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
