"""A sandbox cut short is stopped, and git's setup is compared between tickets (TOD-235)."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import todoom_agent as agent

agent.CONFIG_PATH = Path(__file__).with_name("no-config-in-tests.json")

# Stands for docker: « run » writes its --name then waits, « rm » writes what it removed.
FAKE_DOCKER = r'''
import sys, time, pathlib
log = pathlib.Path(sys.argv[1])
if sys.argv[2] == "run":
    log.with_name("ran").write_text(sys.argv[sys.argv.index("--name") + 1])
    time.sleep(60)
elif sys.argv[2] == "rm":
    log.write_text(sys.argv[-1])
    sys.exit(int(sys.argv[3]) if sys.argv[3].isdigit() else 0)
'''


class Temp(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)


class StopSandboxTest(Temp):
    def test_a_call_that_times_out_stops_its_own_container(self):
        fake = self.tmp / "docker.py"
        fake.write_text(FAKE_DOCKER)
        log = self.tmp / "removed"
        sandbox = [sys.executable, str(fake), str(log), "run", "--name", "{name}", "image"]
        with mock.patch.object(agent, "SANDBOX", sandbox), \
             mock.patch.object(agent, "SANDBOX_STOP", [sys.executable, str(fake), str(log), "rm", "--force", "{name}"]), \
             mock.patch.object(agent, "REPO", self.tmp), mock.patch.object(agent, "SETUP", None):
            with self.assertRaises(subprocess.TimeoutExpired):
                agent.run_with_prompt("ticket", timeout=3)
        name = (self.tmp / "ran").read_text()
        self.assertRegex(name, r"^todoom-agent-[0-9a-f]{12}$")
        self.assertEqual(log.read_text(), name)

    def test_docker_or_podman_with_a_name_is_stopped_with_rm_force(self):
        with mock.patch.object(agent, "SANDBOX", ["C:/Docker/docker.exe", "run", "--name", "{name}", "img"]), \
             mock.patch.object(agent, "SANDBOX_STOP", []):
            self.assertEqual(agent.sandbox_stop_cmd("n1"), ["C:/Docker/docker.exe", "rm", "--force", "n1"])
        with mock.patch.object(agent, "SANDBOX", ["docker", "run", "img"]), mock.patch.object(agent, "SANDBOX_STOP", []):
            self.assertIsNone(agent.sandbox_stop_cmd("n1"))
            with self.assertRaisesRegex(agent.SandboxNotStopped, "sandbox_stop"):
                agent.stop_sandbox("n1")

    def test_nothing_left_to_stop_is_fine_a_refusal_is_not(self):
        done = lambda code, err="": subprocess.CompletedProcess([], code, "", err)  # noqa: E731
        with mock.patch.object(agent, "SANDBOX_STOP", ["stop", "{name}"]):
            with mock.patch.object(agent.subprocess, "run", return_value=done(1, "Error: No such container: n1")):
                agent.stop_sandbox("n1")
            with mock.patch.object(agent.subprocess, "run", return_value=done(1, "permission denied")):
                with self.assertRaisesRegex(agent.SandboxNotStopped, "permission denied"):
                    agent.stop_sandbox("n1")
            with mock.patch.object(agent.subprocess, "run", side_effect=FileNotFoundError("stop")):
                with self.assertRaises(agent.SandboxNotStopped):
                    agent.stop_sandbox("n1")


class SetupBetweenTicketsTest(Temp):
    def setUp(self):
        super().setUp()
        self.repo = self.tmp / "repo"
        self.git_dir = self.repo / ".git"
        (self.git_dir / "hooks").mkdir(parents=True)
        (self.git_dir / "config").write_text("[core]\n")
        for p in (mock.patch.object(agent, "REPO", self.repo), mock.patch.object(agent, "SANDBOX", ["docker"]),
                  mock.patch.object(agent, "SETUP_SEEN_PATH", self.tmp / "seen.json"),
                  mock.patch.object(agent, "SETUP", {"dir": self.git_dir, "included": []}),
                  mock.patch.object(agent, "write_status")):
            p.start()
            self.addCleanup(p.stop)

    def test_a_setup_changed_since_the_last_ticket_stops_the_agent_before_any_git_command(self):
        agent.remember_setup()
        agent.check_setup_since_last_ticket()  # unchanged: goes on
        # Written after the ticket by a sandbox still running: a commondir to a folder with its own config.
        (self.git_dir / "commondir").write_text("../planted")
        target = {"board_dir": self.tmp / "board", "repo": self.repo, "project": "p", "checks": "", "base_branch": "main",
                  "remote": "origin", "tools": [], "forge": "auto", "protected_paths": [], "ci_on_push": False}
        # use() sets the board being handled: put back as it was after the test.
        kept = {k: getattr(agent, k) for k in ("BOARD_DIR", "PROJECT", "CHECKS", "BASE_BRANCH", "REMOTE", "TOOLS", "FORGE", "PROTECTED", "CI_ON_PUSH")}
        self.addCleanup(lambda: [setattr(agent, k, v) for k, v in kept.items()])
        with mock.patch.object(agent, "git", side_effect=AssertionError("git ran")) as git, self.assertRaises(SystemExit) as stop:
            agent.use(target)
        git.assert_not_called()
        self.assertIn("a changé depuis la fin du dernier ticket", str(stop.exception))

    def test_nothing_to_compare_before_the_first_ticket(self):
        agent.check_setup_since_last_ticket()
        self.assertFalse(agent.SETUP_SEEN_PATH.exists())
        agent.remember_setup()
        self.assertEqual(list(json.loads(agent.SETUP_SEEN_PATH.read_text())), [str(self.repo)])


if __name__ == "__main__":
    unittest.main()
