"""--card follows a board's former keys too (TOD-277)."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import todoom_agent as agent

agent.CONFIG_PATH = Path(__file__).with_name("no-config-in-tests.json")


class FormerKeysTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.targets = []
        for name, board in (("a", {"id": "a", "name": "Tightscope", "key": "TS", "formerKeys": ["AS"]}),
                            ("b", {"id": "b", "name": "Astre", "key": "AST"})):
            folder = root / "boards" / name
            folder.mkdir(parents=True)
            (folder / "board.json").write_text(json.dumps(board), encoding="utf-8")
            self.targets.append({"board_dir": folder})
        patch = mock.patch.object(agent, "TARGETS", self.targets)
        patch.start()
        self.addCleanup(patch.stop)

    def test_an_old_short_id_leads_to_the_board_as_it_is_now(self):
        self.assertEqual(agent.card_target("as-30"), (self.targets[0], 30))
        self.assertEqual(agent.card_target("TS-30"), (self.targets[0], 30))
        self.assertEqual(agent.card_target("AST-2"), (self.targets[1], 2))
        with self.assertRaises(SystemExit):
            agent.card_target("ZZ-1")

    def test_a_board_s_own_key_wins_over_another_s_former_key(self):
        (self.targets[1]["board_dir"] / "board.json").write_text(json.dumps({"id": "b", "name": "Astre", "key": "AS"}), encoding="utf-8")
        self.assertEqual(agent.card_target("AS-1"), (self.targets[1], 1))


if __name__ == "__main__":
    unittest.main()
