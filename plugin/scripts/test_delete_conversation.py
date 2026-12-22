"""Tests for delete-conversation.py's leftovers and sweep, on a home folder of its own: python3 -m unittest discover plugin/scripts"""

import importlib.util
import io
import os
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path

HOME = tempfile.mkdtemp(prefix="llm-delete-")
os.environ["HOME"] = HOME
spec = importlib.util.spec_from_file_location("delete_conversation", Path(__file__).with_name("delete-conversation.py"))
dc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dc)

LIVE = "11111111-1111-1111-1111-111111111111"
TRASHED = "22222222-2222-2222-2222-222222222222"
GONE = "33333333-3333-3333-3333-333333333333"
FRESH = "44444444-4444-4444-4444-444444444444"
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


if __name__ == "__main__":
    unittest.main()
