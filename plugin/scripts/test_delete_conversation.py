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


if __name__ == "__main__":
    unittest.main()
