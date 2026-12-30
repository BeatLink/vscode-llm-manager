#!/usr/bin/env python3
"""Deletes one Claude Code conversation: closes its editor tab, stops its session, moves its transcript and saved pane to the trash and
removes what the session left outside it (its scratchpad, session environment and file history).

Run with no argument it deletes the conversation it runs inside, which is how the /delete command uses it.

--sweep lists the leftovers of sessions whose conversation is gone; --sweep --remove removes them (the /sweep command).
"""

from __future__ import annotations

import base64
import json
import os
import secrets
import shutil
import signal
import socket
import sqlite3
import struct
import sys
import tempfile
import re
import time
from pathlib import Path

session_id_pattern = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
trash_transcript_pattern = re.compile(
    r"^(\d{8}-\d{6})-(.+)-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$"
)
trash_pane_pattern = re.compile(r"^(\d{8}-\d{6})-pane-(.+)$")

# ======================================================================================================================================================
# Locations
# ======================================================================================================================================================

home = Path.home()
claude_dir = home / ".claude"
projects_dir = claude_dir / "projects"
sessions_dir = claude_dir / "sessions"
bridge_lock_dir = claude_dir / "ide"
trash_dir = home / ".local/share/vscode-llm-manager/trash"
panes_dir = home / ".local/share/vscode-llm-manager/panes"
imported_dir = home / ".local/share/vscode-llm-manager/imported"
temp_dir = claude_dir / "tmp"
session_env_dir = claude_dir / "session-env"
file_history_dir = claude_dir / "file-history"
# a session this young may not have written its transcript yet, so the sweep leaves it alone
sweep_min_age_seconds = 24 * 60 * 60
log_path = home / ".local/state/claude-delete/delete.log"
editor_storage_dirs = [
    home / ".config/VSCodium/User/workspaceStorage",
    home / ".config/Code/User/workspaceStorage",
]

extension_key = "Anthropic.claude-code"
open_tabs_field = "panelTabSessions"
rebirth_watch_seconds = 8.0


class delete_error(Exception):
    """Raised when the conversation cannot be found or deleted."""


# ======================================================================================================================================================
# Finding the conversation
# ======================================================================================================================================================


def session_record(pid: int) -> dict:
    """The session record Claude Code keeps for one of its running processes, or nothing."""
    try:
        return json.loads((sessions_dir / f"{pid}.json").read_text())
    except (OSError, ValueError):
        return {}


def parent_pid(pid: int) -> int:
    """The parent of a running process, or zero when it cannot be read."""
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return 0
    return int(stat[stat.rfind(")") + 2 :].split()[1])


def own_session_id() -> str:
    """The id of the conversation this script runs inside, from the environment or the nearest Claude ancestor."""
    from_environment = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    if from_environment:
        return from_environment
    pid = os.getppid()
    while pid > 1:
        found = str(session_record(pid).get("sessionId") or "")
        if found:
            return found
        pid = parent_pid(pid)
    raise delete_error("no conversation was named and this is not running inside one")


def find_transcript(session_prefix: str) -> Path:
    """The one transcript whose session id starts with this prefix."""
    matches = sorted(projects_dir.glob(f"*/{session_prefix}*.jsonl"))
    if not matches:
        raise delete_error(f"no conversation matching {session_prefix!r}")
    if len(matches) > 1:
        raise delete_error(f"{session_prefix!r} matches {len(matches)} conversations; give more of the id")
    return matches[0]


def transcript_details(transcript: Path) -> tuple[str, list[str]]:
    """The conversation's title and every directory it has worked in, read from its transcript."""
    title, working_dirs = "", []
    with transcript.open(errors="replace") as lines:
        for line in lines:
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if entry.get("type") == "ai-title":
                title = str(entry.get("aiTitle") or title)
            if entry.get("cwd") and str(entry["cwd"]) not in working_dirs:
                working_dirs.append(str(entry["cwd"]))
    return title, working_dirs


def message_count(transcript: Path) -> int:
    """How many user and assistant messages a transcript holds."""
    count = 0
    with transcript.open(errors="replace") as lines:
        for line in lines:
            try:
                count += json.loads(line).get("type") in ("user", "assistant")
            except (ValueError, AttributeError):
                continue
    return count


# ======================================================================================================================================================
# Finding its editor tab
# ======================================================================================================================================================


def open_tabs(database: Path) -> list:
    """The conversation tabs one editor workspace lists as open, read from a copy since the editor holds the database."""
    with tempfile.TemporaryDirectory(prefix="claude-delete-") as workdir:
        copy = Path(workdir) / "state.vscdb"
        try:
            shutil.copy2(database, copy)
            wal = database.with_name(database.name + "-wal")
            if wal.exists():
                shutil.copy2(wal, copy.with_name(copy.name + "-wal"))
            with sqlite3.connect(copy) as connection:
                row = connection.execute("SELECT value FROM ItemTable WHERE key = ?", (extension_key,)).fetchone()
        except (OSError, sqlite3.Error):
            return []
    try:
        tabs = json.loads(row[0]).get(open_tabs_field) if row else None
    except (ValueError, AttributeError):
        return []
    return tabs if isinstance(tabs, list) else []


def tab_label(session_id: str) -> str:
    """The label of this conversation's tab in whichever editor workspace has it open, newest workspace first."""
    databases = [path for storage in editor_storage_dirs if storage.is_dir() for path in storage.glob("*/state.vscdb")]
    databases.sort(key=lambda path: path.stat().st_mtime, reverse=True)
    for database in databases:
        for tab in open_tabs(database):
            if isinstance(tab, dict) and tab.get("sessionId") == session_id and tab.get("title"):
                return str(tab["title"])
    return ""


def live_bridges(project_dirs: list[str]) -> list[dict]:
    """The running editor windows that have any of these directories open, or every running window when none does."""
    targets = [os.path.realpath(project_dir) for project_dir in project_dirs]
    found, others = [], []
    for lock in sorted(bridge_lock_dir.glob("*.lock")):
        try:
            record = json.loads(lock.read_text())
            port = int(lock.stem)
        except (OSError, ValueError):
            continue
        pid = int(record.get("pid") or 0)
        if not record.get("authToken") or not pid or not Path(f"/proc/{pid}").is_dir():
            continue
        folders = [os.path.realpath(str(folder)) for folder in record.get("workspaceFolders") or []]
        bridge = {"port": port, "token": str(record["authToken"]), "name": str(record.get("ideName") or "editor")}
        covers = any(target == folder or target.startswith(folder + os.sep) for target in targets for folder in folders)
        (found if covers else others).append(bridge)
    return found or others


# ======================================================================================================================================================
# Talking to the editor
# ======================================================================================================================================================


class bridge_socket:
    """Just enough of a websocket client to send the editor a few JSON-RPC messages."""

    def __init__(self, port: int, token: str) -> None:
        self.raw = socket.create_connection(("127.0.0.1", port), timeout=5)
        self.buffer = b""
        key = base64.b64encode(secrets.token_bytes(16)).decode()
        self.raw.sendall(
            (
                f"GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: mcp\r\n"
                f"x-claude-code-ide-authorization: {token}\r\n\r\n"
            ).encode()
        )
        while b"\r\n\r\n" not in self.buffer:
            self.buffer += self.read_some()
        head, _, self.buffer = self.buffer.partition(b"\r\n\r\n")
        if b" 101 " not in head.split(b"\r\n", 1)[0] + b" ":
            raise delete_error(f"the editor refused the connection: {head.splitlines()[0].decode(errors='replace')}")

    def read_some(self) -> bytes:
        """Read whatever the socket has, failing if the editor hung up."""
        chunk = self.raw.recv(65536)
        if not chunk:
            raise delete_error("the editor closed the connection")
        return chunk

    def read_exactly(self, count: int) -> bytes:
        """Read exactly this many bytes."""
        while len(self.buffer) < count:
            self.buffer += self.read_some()
        out, self.buffer = self.buffer[:count], self.buffer[count:]
        return out

    def send_frame(self, opcode: int, body: bytes) -> None:
        """Write one masked frame, as a websocket client must."""
        header = bytearray([0x80 | opcode])
        if len(body) < 126:
            header.append(0x80 | len(body))
        elif len(body) < 1 << 16:
            header += bytes([0x80 | 126]) + struct.pack(">H", len(body))
        else:
            header += bytes([0x80 | 127]) + struct.pack(">Q", len(body))
        mask = secrets.token_bytes(4)
        self.raw.sendall(bytes(header) + mask + bytes(byte ^ mask[i % 4] for i, byte in enumerate(body)))

    def send(self, message: dict) -> None:
        """Send one JSON message."""
        self.send_frame(0x1, json.dumps(message).encode())

    def receive(self) -> dict:
        """Read frames until one whole JSON message arrives, answering pings on the way."""
        parts = []
        while True:
            first, second = self.read_exactly(2)
            length = second & 0x7F
            if length == 126:
                length = struct.unpack(">H", self.read_exactly(2))[0]
            elif length == 127:
                length = struct.unpack(">Q", self.read_exactly(8))[0]
            mask = self.read_exactly(4) if second & 0x80 else b""
            body = self.read_exactly(length)
            if mask:
                body = bytes(byte ^ mask[i % 4] for i, byte in enumerate(body))
            opcode = first & 0x0F
            if opcode == 0x9:
                self.send_frame(0xA, body)
            elif opcode == 0x8:
                raise delete_error("the editor closed the connection")
            else:
                parts.append(body)
                if first & 0x80:
                    return json.loads(b"".join(parts))

    def reply_to(self, message_id: int) -> dict:
        """Read messages until the reply with this id arrives."""
        for _ in range(50):
            message = self.receive()
            if message.get("id") == message_id:
                if "error" in message:
                    raise delete_error(f"the editor refused: {message['error']}")
                return message.get("result") or {}
        raise delete_error("the editor never answered")

    def close(self) -> None:
        """Hang up, ignoring an editor that already has."""
        try:
            self.send_frame(0x8, b"")
        except OSError:
            pass
        self.raw.close()


def call_editor(bridge: dict, method: str, params: dict) -> dict:
    """Open an MCP session with one editor window and make a single request in it."""
    connection = bridge_socket(bridge["port"], bridge["token"])
    try:
        connection.send(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "claude-delete", "version": "1"}},
            }
        )
        connection.reply_to(1)
        connection.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        connection.send({"jsonrpc": "2.0", "id": 2, "method": method, "params": params})
        return connection.reply_to(2)
    finally:
        connection.close()


def close_tab(session_id: str, project_dirs: list[str]) -> str:
    """Ask the editor showing this conversation to close its tab, and say what happened."""
    label = tab_label(session_id)
    if not label:
        return "no editor tab was open for it"
    bridges = live_bridges(project_dirs)
    if not bridges:
        return f"its tab {label!r} is listed, but no editor is running"
    results = []
    for bridge in bridges:
        try:
            call_editor(bridge, "tools/call", {"name": "close_tab", "arguments": {"tab_name": label}})
            results.append(f"asked {bridge['name']} to close the tab {label!r}")
        except (OSError, ValueError, delete_error) as error:
            results.append(f"could not reach {bridge['name']} on port {bridge['port']}: {error}")
    return "; ".join(results)


# ======================================================================================================================================================
# Stopping the session and moving the transcript
# ======================================================================================================================================================


def running_pid(session_id: str) -> int:
    """The pid of the Claude process still running this conversation, or zero."""
    for record_path in sessions_dir.glob("*.json"):
        record = session_record(int(record_path.stem)) if record_path.stem.isdigit() else {}
        pid = int(record.get("pid") or 0)
        if pid and record.get("sessionId") == session_id and Path(f"/proc/{pid}").is_dir():
            return pid
    return 0


def wait_for_exit(pid: int, seconds: float) -> bool:
    """Whether the process is gone within this many seconds."""
    deadline = time.time() + seconds
    while time.time() < deadline:
        if not Path(f"/proc/{pid}").is_dir():
            return True
        time.sleep(0.2)
    return not Path(f"/proc/{pid}").is_dir()


def stop_session(session_id: str) -> str:
    """Stop the process running this conversation, since it would otherwise write the transcript back."""
    pid = running_pid(session_id)
    if not pid:
        return ""
    if wait_for_exit(pid, 3):
        return f"its session (pid {pid}) ended with the tab"
    for stop_signal in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.kill(pid, stop_signal)
        except OSError:
            break
        if wait_for_exit(pid, 5):
            return f"stopped its session (pid {pid})"
    return f"its session (pid {pid}) would not stop"


def move_to_trash(transcript: Path) -> Path:
    """Move the transcript and its sidecar folder into the trash, named <time>-<project>-<session id>.jsonl."""
    trash_dir.mkdir(parents=True, exist_ok=True)
    target = trash_dir / f"{time.strftime('%Y%m%d-%H%M%S')}-{transcript.parent.name}-{transcript.stem}.jsonl"
    shutil.move(transcript, target)
    sidecar = transcript.with_suffix("")
    if sidecar.is_dir():
        shutil.move(sidecar, target.with_suffix(""))
    return target


def move_pane_to_trash(session_id: str) -> str:
    """Move the conversation's saved pane, its copies set aside and its unfinished drafts into the trash as <time>-pane-<file name>."""
    found = [path for path in panes_dir.glob("*") if path.name.startswith(f"{session_id}.")]
    # the finished file in imported/ stays: it keeps the plugin store's old copy from being taken over again
    found += [path for path in imported_dir.glob("*") if path.name.startswith(f"{session_id}.") and path.name != f"{session_id}.json"]
    for path in sorted(found):
        trash_dir.mkdir(parents=True, exist_ok=True)
        shutil.move(path, trash_dir / f"{time.strftime('%Y%m%d-%H%M%S')}-pane-{path.name}")
    return "moved its saved pane to the trash" if found else ""


def clear_rebirth(transcript: Path) -> str:
    """Remove the empty transcript a dying session writes back in its last seconds."""
    removed = 0
    deadline = time.time() + rebirth_watch_seconds
    while time.time() < deadline:
        time.sleep(0.5)
        if not transcript.exists():
            continue
        if message_count(transcript):
            return "it came back with messages in it, so it was left in place"
        transcript.unlink(missing_ok=True)
        shutil.rmtree(transcript.with_suffix(""), ignore_errors=True)
        removed += 1
    return "removed the empty transcript its session wrote back" if removed else ""


# ======================================================================================================================================================
# What a session leaves outside its transcript
# ======================================================================================================================================================


def leftovers_of(session_id: str) -> list[tuple[str, Path]]:
    """The scratchpad, session environment and file history a session left, each with its kind."""
    found = [("scratchpad", path) for path in sorted(temp_dir.glob(f"claude-*/*/{session_id}")) if path.is_dir()]
    for kind, root in (("session environment", session_env_dir), ("file history", file_history_dir)):
        if (root / session_id).is_dir():
            found.append((kind, root / session_id))
    return found


def remove_leftovers(session_id: str) -> str:
    """Remove what the session left outside its transcript; scratchpads are not trashed, there is no undo for them."""
    removed = []
    for kind, path in leftovers_of(session_id):
        shutil.rmtree(path, ignore_errors=True)
        if not path.exists():
            removed.append(kind)
    return f"removed its {', '.join(removed)}" if removed else ""


def kept_session_ids() -> set[str]:
    """The sessions whose leftovers stay: a transcript in a project or in the trash, or a session still running."""
    kept = {path.stem for path in projects_dir.glob("*/*.jsonl")}
    # claude-chat-manager's trash, which this one took over, counts too while it is still there
    for trash in (trash_dir, home / ".local/share/claude-chat-manager/trash"):
        for path in trash.glob("*.jsonl") if trash.is_dir() else []:
            kept.add(path.stem[-36:])
    for record in sessions_dir.glob("*.json"):
        try:
            data = json.loads(record.read_text())
        except (OSError, ValueError):
            continue
        pid = int(data.get("pid") or 0)
        if pid and Path(f"/proc/{pid}").exists() and data.get("sessionId"):
            kept.add(str(data["sessionId"]))
    return kept


def orphaned_leftovers(now: float) -> list[tuple[str, Path]]:
    """Every leftover of a session whose conversation is gone, older than a day."""
    kept = kept_session_ids()
    candidates = [("scratchpad", path) for path in sorted(temp_dir.glob("claude-*/*/*"))]
    candidates += [("session environment", path) for path in sorted(session_env_dir.glob("*"))]
    candidates += [("file history", path) for path in sorted(file_history_dir.glob("*"))]
    out = []
    for kind, path in candidates:
        if not path.is_dir() or not session_id_pattern.match(path.name) or path.name in kept:
            continue
        try:
            if now - path.lstat().st_mtime < sweep_min_age_seconds:
                continue
        except OSError:
            continue
        out.append((kind, path))
    return out


def size_of(path: Path) -> int:
    """Bytes under a path, links not followed."""
    total = 0
    for parent, _dirs, names in os.walk(path, onerror=lambda _error: None):
        for name in names:
            try:
                total += os.lstat(os.path.join(parent, name)).st_size
            except OSError:
                continue
    return total


def human(count: int) -> str:
    """A byte count as a person reads it."""
    size = float(count)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} TB"


def counts(found: list[tuple[str, Path]]) -> str:
    """How many of each kind, as one line."""
    tally: dict[str, int] = {}
    for kind, _path in found:
        tally[kind] = tally.get(kind, 0) + 1
    plural = {"scratchpad": "scratchpads", "session environment": "session environments", "file history": "file histories"}
    return ", ".join(f"{n} {kind if n == 1 else plural.get(kind, kind)}" for kind, n in tally.items())


def sweep(remove: bool) -> int:
    """List the orphaned leftovers, or remove them in the background and log what was freed."""
    found = orphaned_leftovers(time.time())
    if not found:
        print("nothing to sweep: every scratchpad, session environment and file history belongs to a conversation")
        return 0
    if not remove:
        print(f"left by sessions whose conversation is gone (older than a day): {counts(found)}; /sweep remove removes them")
        return 0
    print(f"removing {counts(found)} in the background; the log is {log_path}")
    sys.stdout.flush()
    if not detach():
        return 0
    print(time.strftime("%Y-%m-%d %H:%M:%S"), "sweeping", counts(found), flush=True)
    freed = 0
    for _kind, path in found:
        size = size_of(path)
        shutil.rmtree(path, ignore_errors=True)
        if not path.exists():
            freed += size
    print(f"  freed {human(freed)}", flush=True)
    return 0


# ======================================================================================================================================================
# Managing the trash (list, restore, empty)
# ======================================================================================================================================================


def age_text(timestamp_str: str, now: float) -> str:
    """How long ago a YYYYmmdd-HHMMSS timestamp was, as a person reads it."""
    try:
        deleted_at = time.mktime(time.strptime(timestamp_str, "%Y%m%d-%H%M%S"))
    except ValueError:
        return "unknown age"
    seconds = max(0, int(now - deleted_at))
    if seconds < 60:
        return f"{seconds}s ago"
    if seconds < 3600:
        return f"{seconds // 60}m ago"
    if seconds < 86400:
        return f"{seconds // 3600}h ago"
    return f"{seconds // 86400}d ago"


def trashed_panes_of(session_id: str) -> list[tuple[Path, str]]:
    """Every trashed pane file for this session id, as (trash_path, original_filename)."""
    if not trash_dir.is_dir():
        return []
    found = []
    for path in sorted(trash_dir.iterdir()):
        if not path.is_file():
            continue
        match = trash_pane_pattern.match(path.name)
        if match and match.group(2).startswith(f"{session_id}."):
            found.append((path, match.group(2)))
    return found


def trashed_conversations() -> list[dict]:
    """Every trashed conversation, newest first, with its timestamp, project, session id, title, paths and total size."""
    if not trash_dir.is_dir():
        return []
    entries = []
    for path in trash_dir.glob("*.jsonl"):
        match = trash_transcript_pattern.match(path.stem)
        if not match:
            continue
        stamp, project, session_id = match.group(1), match.group(2), match.group(3)
        sidecar = path.with_suffix("")
        panes = trashed_panes_of(session_id)
        total = 0
        try:
            total += path.lstat().st_size
        except OSError:
            pass
        if sidecar.is_dir():
            total += size_of(sidecar)
        for pane_path, _ in panes:
            try:
                total += pane_path.lstat().st_size
            except OSError:
                pass
        title, _ = transcript_details(path)
        entries.append(
            {
                "stamp": stamp,
                "project": project,
                "session_id": session_id,
                "title": title,
                "transcript": path,
                "sidecar": sidecar if sidecar.is_dir() else None,
                "panes": panes,
                "size": total,
            }
        )
    entries.sort(key=lambda item: (item["stamp"], item["session_id"]), reverse=True)
    return entries


def trash_list(now: float | None = None) -> int:
    """Print every trashed conversation, newest first, with project, age and size."""
    now_ts = time.time() if now is None else now
    entries = trashed_conversations()
    if not entries:
        print("the trash is empty")
        return 0
    total_size = sum(item["size"] for item in entries)
    print(f"{len(entries)} trashed {'conversation' if len(entries) == 1 else 'conversations'} ({human(total_size)} total):")
    for item in entries:
        label = f" {item['title']!r}" if item["title"] else ""
        print(f"  {item['session_id']}{label} | {item['project']} | {age_text(item['stamp'], now_ts)} | {human(item['size'])}")
    print("use /trash restore <session id or prefix> to restore one, or /trash empty to empty the trash")
    return 0


def trash_restore(prefix: str) -> int:
    """Restore a trashed conversation (transcript, sidecar folder and saved pane) without overwriting an existing transcript."""
    query = prefix.strip()
    if not query:
        print("not restored: give a session id or prefix (use /trash to list trashed conversations)")
        return 1
    matches = [item for item in trashed_conversations() if item["session_id"].startswith(query)]
    if not matches:
        print(f"not restored: no trashed conversation matching {query!r}")
        return 1
    if len(matches) > 1:
        print(f"not restored: {query!r} matches {len(matches)} trashed conversations; give more of the id")
        return 1
    item = matches[0]
    session_id = item["session_id"]
    target_dir = projects_dir / item["project"]
    target_transcript = target_dir / f"{session_id}.jsonl"
    if target_transcript.exists():
        print(f"not restored: {target_transcript} already exists")
        return 1
    target_dir.mkdir(parents=True, exist_ok=True)
    shutil.move(item["transcript"], target_transcript)
    restored_parts = ["transcript"]
    if item["sidecar"] is not None:
        target_sidecar = target_dir / session_id
        if not target_sidecar.exists():
            shutil.move(item["sidecar"], target_sidecar)
            restored_parts.append("sidecar folder")
    restored_panes = 0
    if item["panes"]:
        panes_dir.mkdir(parents=True, exist_ok=True)
        for pane_path, original_name in item["panes"]:
            target_pane = panes_dir / original_name
            if not target_pane.exists():
                shutil.move(pane_path, target_pane)
                restored_panes += 1
        if restored_panes:
            restored_parts.append("saved pane" if restored_panes == 1 else f"{restored_panes} saved pane files")
    label = f" ({item['title']})" if item["title"] else ""
    print(
        f"restored {session_id}{label} to {target_transcript} ({', '.join(restored_parts)}). "
        "Note: scratchpad, session environment and file history are not trashed and cannot be restored."
    )
    return 0


def trash_empty(confirm: bool) -> int:
    """Empty the trash directory after confirmation."""
    if not trash_dir.is_dir():
        print("the trash is already empty")
        return 0
    children = sorted(trash_dir.iterdir())
    if not children:
        print("the trash is already empty")
        return 0
    total_size = sum(size_of(p) if p.is_dir() else (p.lstat().st_size if p.exists() else 0) for p in children)
    entries = trashed_conversations()
    if not confirm:
        print(
            f"trash holds {len(entries)} {'conversation' if len(entries) == 1 else 'conversations'} "
            f"({len(children)} items, {human(total_size)}); run /trash empty confirm to permanently delete them"
        )
        return 0
    removed = 0
    for child in children:
        if child.is_dir():
            shutil.rmtree(child, ignore_errors=True)
        else:
            child.unlink(missing_ok=True)
        if not child.exists():
            removed += 1
    print(f"emptied the trash: permanently removed {removed} items ({human(total_size)}). /sweep now treats their leftovers as orphaned.")
    return 0


def trash_command(args: list[str]) -> int:
    """Dispatch --trash [list | restore <id> | empty [--confirm]]."""
    if not args or args[0] == "list":
        return trash_list()
    if args[0] == "restore":
        return trash_restore(args[1] if len(args) > 1 else "")
    if args[0] == "empty":
        confirm = any(a in ("--confirm", "confirm") for a in args[1:])
        return trash_empty(confirm)
    print(f"unknown trash action {args[0]!r}; use list, restore <id>, or empty [confirm]")
    return 1


# ======================================================================================================================================================
# Running it
# ======================================================================================================================================================


def detach() -> bool:
    """Carry on in a process outside this session, logging to the log file; true in that process, false in this one."""
    first = os.fork()
    if first:
        os.waitpid(first, 0)
        return False
    os.setsid()
    if os.fork():
        os._exit(0)
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log = os.open(log_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    quiet = os.open(os.devnull, os.O_RDONLY)
    os.dup2(quiet, 0)
    os.dup2(log, 1)
    os.dup2(log, 2)
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    return True


def main() -> int:
    """Delete the named conversation, or the one this runs inside; sweep leftovers; or manage the trash."""
    if len(sys.argv) > 1 and sys.argv[1] == "--sweep":
        return sweep("--remove" in sys.argv[2:])
    if len(sys.argv) > 1 and sys.argv[1] == "--trash":
        return trash_command(sys.argv[2:])
    try:
        session_prefix = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1].strip() else own_session_id()
        transcript = find_transcript(session_prefix.strip())
    except delete_error as error:
        print(f"not deleted: {error}")
        return 1
    session_id = transcript.stem
    title, working_dirs = transcript_details(transcript)
    session_dir = str(session_record(running_pid(session_id)).get("cwd") or "")
    project_dirs = [session_dir] * bool(session_dir) + working_dirs or [str(transcript.parent)]
    print(f"deleting {title or 'untitled'} ({session_id}) in the background; the log is {log_path}")
    sys.stdout.flush()
    if not detach():
        return 0
    print(time.strftime("%Y-%m-%d %H:%M:%S"), "deleting", session_id, title)
    for step in (
        lambda: close_tab(session_id, project_dirs),
        lambda: stop_session(session_id),
        lambda: f"moved to {move_to_trash(transcript)}",
        lambda: move_pane_to_trash(session_id),
        lambda: clear_rebirth(transcript),
        lambda: remove_leftovers(session_id),
    ):
        try:
            outcome = step()
        except Exception as error:
            print("  failed, so nothing further was done:", repr(error), flush=True)
            return 1
        if outcome:
            print(" ", outcome, flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
