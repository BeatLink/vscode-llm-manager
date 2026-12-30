"""Tests for delete-conversation.py's leftovers, sweep and saved pane, on a home folder of its own: python3 -m unittest discover plugin/scripts"""

import contextlib
import importlib.util
import io
import os
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

HOME = tempfile.mkdtemp(prefix="llm-delete-")
os.environ["HOME"] = HOME
spec = importlib.util.spec_from_file_location("delete_conversation", Path(__file__).with_name("delete-conversation.py"))
dc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dc)

LIVE = "11111111-1111-1111-1111-111111111111"
TRASHED = "22222222-2222-2222-2222-222222222222"
GONE = "33333333-3333-3333-3333-333333333333"
FRESH = "44444444-4444-4444-4444-444444444444"
WITH_PANE = "55555555-5555-5555-5555-555555555555"
OLD = time.time() - 3 * 24 * 60 * 60


def folder(path: Path, old: bool = True) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    (path / "f").write_text("x" * 10)
    if old:
        os.utime(path, (OLD, OLD))
    return path


class Leftovers(unittest.TestCase):
    def setUp(self):
        home = Path(HOME)
        for sid in (LIVE, TRASHED, GONE):
            folder(home / f".claude/tmp/claude-1000/-r/{sid}")
            folder(home / f".claude/session-env/{sid}")
        folder(home / f".claude/file-history/{GONE}")
        folder(home / f".claude/tmp/claude-1000/-r/{FRESH}", old=False)
        folder(home / ".claude/tmp/claude-1000/-r/not-a-session")
        (home / ".claude/projects/-r").mkdir(parents=True, exist_ok=True)
        (home / f".claude/projects/-r/{LIVE}.jsonl").write_text("")
        (home / ".local/share/vscode-llm-manager/trash").mkdir(parents=True, exist_ok=True)
        (home / f".local/share/vscode-llm-manager/trash/20261201-000000--r-{TRASHED}.jsonl").write_text("")

    def test_a_session_s_leftovers_are_found_and_removed(self):
        kinds = [kind for kind, _ in dc.leftovers_of(GONE)]
        self.assertEqual(kinds, ["scratchpad", "session environment", "file history"])
        self.assertEqual(dc.remove_leftovers(GONE), "removed its scratchpad, session environment, file history")
        self.assertEqual(dc.leftovers_of(GONE), [])
        self.assertEqual(dc.remove_leftovers(GONE), "")

    def test_the_sweep_takes_only_old_leftovers_of_conversations_gone(self):
        found = dc.orphaned_leftovers(time.time())
        self.assertEqual(sorted((kind, path.name) for kind, path in found), [("file history", GONE), ("scratchpad", GONE), ("session environment", GONE)])
        out = io.StringIO()
        with redirect_stdout(out):
            dc.sweep(remove=False)
        self.assertIn("1 scratchpad, 1 session environment, 1 file history; /sweep remove removes them", out.getvalue())

    def test_sizes_read_as_a_person_reads_them(self):
        self.assertEqual(dc.human(512), "512 B")
        self.assertEqual(dc.human(3 * 1024 * 1024), "3.0 MB")
        self.assertEqual(dc.size_of(Path(HOME) / f".claude/session-env/{LIVE}"), 10)


class SavedPane(unittest.TestCase):
    def setUp(self):
        self.data = Path(tempfile.mkdtemp(dir=HOME))
        self.panes = self.data / "panes"
        self.trash = self.data / "trash"
        self.imported = self.data / "imported"
        for name, folder_path in (("panes_dir", self.panes), ("trash_dir", self.trash), ("imported_dir", self.imported)):
            replaced = mock.patch.object(dc, name, folder_path)
            replaced.start()
            self.addCleanup(replaced.stop)

    def test_the_pane_goes_to_the_trash_with_what_was_set_aside(self):
        self.panes.mkdir()
        for name in (f"{GONE}.json", f"{GONE}.damaged-ab12.json", f"{GONE}.before-line-items.json", f"{LIVE}.json"):
            (self.panes / name).write_text(name)

        self.assertEqual(dc.move_pane_to_trash(GONE), "moved its saved pane to the trash")

        self.assertEqual([path.name for path in self.panes.iterdir()], [f"{LIVE}.json"])
        self.assertEqual(sorted(path.read_text() for path in self.trash.iterdir()), [f"{GONE}.before-line-items.json", f"{GONE}.damaged-ab12.json", f"{GONE}.json"])
        self.assertTrue(all(path.name.endswith(path.read_text()) for path in self.trash.iterdir()))

    def test_unfinished_drafts_go_too_and_the_mark_of_the_old_store_copy_stays(self):
        self.panes.mkdir()
        self.imported.mkdir()
        for name in (f"{GONE}.json.ab12.tmp", f"{GONE}.json.cd34.tmp.0", f"{LIVE}.json.ef56.tmp"):
            (self.panes / name).write_text("half")
        for name in (f"{GONE}.json", f"{GONE}.json.0a1b.tmp", f"{LIVE}.json"):
            (self.imported / name).write_text("copy")

        dc.move_pane_to_trash(GONE)

        self.assertEqual([path.name for path in self.panes.iterdir()], [f"{LIVE}.json.ef56.tmp"])
        self.assertEqual(sorted(path.name for path in self.imported.iterdir()), [f"{LIVE}.json", f"{GONE}.json"])
        self.assertEqual(len(list(self.trash.iterdir())), 3)

    def test_a_conversation_without_a_pane_moves_nothing(self):
        self.assertEqual(dc.move_pane_to_trash(GONE), "")
        self.assertFalse(self.trash.exists())

    def test_deleting_a_conversation_moves_its_transcript_and_its_pane(self):
        transcript = Path(HOME) / f".claude/projects/-pane/{WITH_PANE}.jsonl"
        transcript.parent.mkdir(parents=True, exist_ok=True)
        transcript.write_text("{}\n")
        self.panes.mkdir()
        (self.panes / f"{WITH_PANE}.json").write_text("pane")
        steps = {"detach": True, "close_tab": "", "stop_session": "", "clear_rebirth": ""}

        with contextlib.ExitStack() as stack, redirect_stdout(io.StringIO()):
            for name, answer in steps.items():
                stack.enter_context(mock.patch.object(dc, name, return_value=answer))
            stack.enter_context(mock.patch.object(dc.sys, "argv", ["delete", WITH_PANE]))
            self.assertEqual(dc.main(), 0)

        self.assertEqual(list(self.panes.iterdir()), [])
        names = sorted(path.name for path in self.trash.iterdir())
        self.assertEqual(len(names), 2)
        self.assertTrue(any(name.endswith(f"-pane-{WITH_PANE}.json") for name in names))
        self.assertTrue(any(name.endswith(f"--pane-{WITH_PANE}.jsonl") for name in names))


class TrashManagement(unittest.TestCase):
    def setUp(self):
        self.data = Path(tempfile.mkdtemp(dir=HOME))
        self.projects = self.data / "projects"
        self.panes = self.data / "panes"
        self.trash = self.data / "trash"
        self.temp_dir = self.data / "tmp"
        self.session_env = self.data / "session-env"
        self.file_history = self.data / "file-history"
        for name, folder_path in (
            ("projects_dir", self.projects),
            ("panes_dir", self.panes),
            ("trash_dir", self.trash),
            ("temp_dir", self.temp_dir),
            ("session_env_dir", self.session_env),
            ("file_history_dir", self.file_history),
        ):
            replaced = mock.patch.object(dc, name, folder_path)
            replaced.start()
            self.addCleanup(replaced.stop)

    def _seed_trashed(self, stamp: str, project: str, sid: str, title: str, with_sidecar: bool = True, with_pane: bool = True):
        self.trash.mkdir(parents=True, exist_ok=True)
        base = f"{stamp}-{project}-{sid}"
        (self.trash / f"{base}.jsonl").write_text(f'{{"type":"ai-title","aiTitle":"{title}"}}\n')
        if with_sidecar:
            sidecar = self.trash / base / "subagents"
            sidecar.mkdir(parents=True, exist_ok=True)
            (sidecar / "agent-1.jsonl").write_text("subagent")
        if with_pane:
            (self.trash / f"{stamp}-pane-{sid}.json").write_text('{"tasks":{"items":[]}}')

    def test_trash_list_orders_newest_first_with_project_age_and_size(self):
        older = "aaaaaaaa-1111-1111-1111-111111111111"
        newer = "bbbbbbbb-2222-2222-2222-222222222222"
        self._seed_trashed("20261228-100000", "-Storage-Project-A", older, "Older chat")
        self._seed_trashed("20261230-100000", "-Storage-Project-B", newer, "Newer chat")

        now_ts = time.mktime(time.strptime("20261230-120000", "%Y%m%d-%H%M%S"))
        out = io.StringIO()
        with redirect_stdout(out):
            code = dc.trash_list(now=now_ts)
        self.assertEqual(code, 0)
        text = out.getvalue()
        self.assertIn("2 trashed conversations", text)
        self.assertLess(text.index(newer), text.index(older))
        self.assertIn("-Storage-Project-B | 2h ago", text)
        self.assertIn("-Storage-Project-A | 2d ago", text)
        self.assertIn("Newer chat", text)

    def test_trash_restore_brings_back_transcript_sidecar_and_pane_and_refuses_overwrite(self):
        sid = "cccccccc-3333-3333-3333-333333333333"
        self._seed_trashed("20261230-100746", "-Storage-Files-X-Tech-Labs", sid, "Active audit")

        out = io.StringIO()
        with redirect_stdout(out):
            code = dc.trash_restore(sid[:8])
        self.assertEqual(code, 0)
        self.assertIn("restored", out.getvalue())
        self.assertIn("scratchpad, session environment and file history are not trashed", out.getvalue())

        restored_transcript = self.projects / "-Storage-Files-X-Tech-Labs" / f"{sid}.jsonl"
        restored_sidecar = self.projects / "-Storage-Files-X-Tech-Labs" / sid / "subagents" / "agent-1.jsonl"
        restored_pane = self.panes / f"{sid}.json"
        self.assertTrue(restored_transcript.is_file())
        self.assertTrue(restored_sidecar.is_file())
        self.assertTrue(restored_pane.is_file())
        self.assertEqual(list(self.trash.iterdir()), [])

        # Refuses to restore over an existing transcript
        self._seed_trashed("20261230-110000", "-Storage-Files-X-Tech-Labs", sid, "Duplicate")
        out2 = io.StringIO()
        with redirect_stdout(out2):
            code2 = dc.trash_restore(sid)
        self.assertEqual(code2, 1)
        self.assertIn("already exists", out2.getvalue())

    def test_trash_empty_requires_confirmation_and_makes_leftovers_orphaned_for_sweep(self):
        sid = "dddddddd-4444-4444-4444-444444444444"
        self._seed_trashed("20261228-090000", "-repo", sid, "Old chat")
        folder(self.session_env / sid, old=True)

        # While in trash, sweep treats its leftovers as kept
        self.assertEqual(dc.orphaned_leftovers(time.time()), [])

        # Without confirmation, nothing is deleted
        out_dry = io.StringIO()
        with redirect_stdout(out_dry):
            self.assertEqual(dc.trash_empty(confirm=False), 0)
        self.assertIn("/trash empty confirm", out_dry.getvalue())
        self.assertGreater(len(list(self.trash.iterdir())), 0)

        # With confirmation, trash is emptied and sweep now sees leftovers as orphaned
        out_yes = io.StringIO()
        with redirect_stdout(out_yes):
            self.assertEqual(dc.trash_empty(confirm=True), 0)
        self.assertIn("emptied the trash", out_yes.getvalue())
        self.assertEqual(list(self.trash.iterdir()), [])
        self.assertEqual([(k, p.name) for k, p in dc.orphaned_leftovers(time.time())], [("session environment", sid)])


if __name__ == "__main__":
    unittest.main()
