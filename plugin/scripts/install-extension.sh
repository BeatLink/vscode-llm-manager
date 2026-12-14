#!/bin/sh
# Installs the LLM Manager VS Code extension into the editor this Claude Code session runs in.
# install-extension.sh <VSCODE_PID or ""> <extension id> <.vsix URL>
# The editor's own command line is found beside its main process (VSCODE_PID), so the extension goes
# into the editor in use even with several installed; else the first of codium and code on PATH.
# The marketplace (Open VSX for VSCodium) is tried first, then the .vsix from the GitHub release.
pid="$1"; id="$2"; url="$3"
cli=""
if [ -n "$pid" ]; then
  exe=$(readlink "/proc/$pid/exe" 2>/dev/null || ps -o comm= -p "$pid" 2>/dev/null)
  dir=$(dirname "$exe")
  for c in "$dir/bin/codium" "$dir/bin/code" "$dir/bin/code-insiders" "$dir/bin/cursor" "$dir/bin/windsurf" \
           "$dir/../Resources/app/bin/codium" "$dir/../Resources/app/bin/code"; do
    if [ -x "$c" ]; then cli="$c"; break; fi
  done
fi
if [ -z "$cli" ]; then
  for c in codium code; do
    if command -v "$c" >/dev/null 2>&1; then cli="$c"; break; fi
  done
fi
if [ -z "$cli" ]; then echo "No VS Code command line was found to install with."; exit 2; fi

if "$cli" --install-extension "$id" --force >/dev/null 2>&1; then
  echo "Installed the LLM Manager extension from the marketplace."; exit 0
fi
tmp=$(mktemp -d) || exit 1
trap 'rm -rf "$tmp"' EXIT
if curl -fsSL -o "$tmp/vscode-llm-manager.vsix" "$url" && "$cli" --install-extension "$tmp/vscode-llm-manager.vsix" --force >/dev/null 2>&1; then
  echo "Installed the LLM Manager extension from the GitHub release."; exit 0
fi
echo "Could not install the LLM Manager extension; get it from $url"
exit 1
