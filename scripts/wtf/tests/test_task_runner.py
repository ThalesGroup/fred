"""Regression coverage for stopping sibling tasks when startup fails."""

import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import suppress
from pathlib import Path


class TaskRunnerTest(unittest.TestCase):
    def test_interrupt_during_failure_cleanup_reaps_uncooperative_task(self):
        for grafana in (False, True):
            with (
                self.subTest(grafana=grafana),
                tempfile.TemporaryDirectory() as directory,
            ):
                self.exercise_shutdown(Path(directory), grafana)

    def exercise_shutdown(self, root: Path, grafana: bool) -> None:
        """Send Ctrl+C after failure cleanup has already sent SIGTERM."""
        (root / ".vscode").mkdir()
        (root / "worker.py").write_text(
            "import os, signal\n"
            "from pathlib import Path\n"
            "signal.signal(signal.SIGTERM, lambda *_: Path('terminating').touch())\n"
            "Path('worker.pid').write_text(str(os.getpid()))\n"
            "while True:\n"
            "    signal.pause()\n"
        )
        tasks = [
            {"label": "all", "dependsOn": ["worker", "failure"]},
            {
                "label": "worker",
                "type": "process",
                "command": sys.executable,
                "args": ["worker.py"],
            },
            {
                "label": "failure",
                "type": "process",
                "command": sys.executable,
                "args": [
                    "-c",
                    "\n".join(
                        (
                            "import pathlib,subprocess,sys,time",
                            "while not pathlib.Path('worker.pid').is_file(): time.sleep(0.01)",
                            "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])",
                            "raise SystemExit(17)",
                        )
                    ),
                ],
            },
        ]
        (root / ".vscode/tasks.json").write_text(json.dumps({"tasks": tasks}))
        supervisor = subprocess.Popen(
            [
                sys.executable,
                "-c",
                "\n".join(
                    (
                        "import click",
                        "from pathlib import Path",
                        "from wtf.task_runner import read_tasks, run_tasks",
                        "root = Path.cwd()",
                        "try:",
                        f"    run_tasks(root, read_tasks(root), 'all', grafana_ports={(1, 3002) if grafana else None!r})",
                        "except click.ClickException as error:",
                        "    error.show()",
                        "    raise SystemExit(error.exit_code)",
                    )
                ),
            ],
            cwd=root,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            deadline = time.monotonic() + 5
            while not (root / "terminating").exists() and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertTrue((root / "terminating").exists())
            supervisor.send_signal(signal.SIGINT)
            _, stderr = supervisor.communicate(timeout=10)
            self.assertEqual(supervisor.returncode, 1, stderr)
            self.assertIn("status 17", stderr)
            worker = int((root / "worker.pid").read_text())
            with self.assertRaises(ProcessLookupError):
                os.kill(worker, 0)
        finally:
            if supervisor.poll() is None:
                supervisor.kill()
            supervisor.communicate()
            pid_file = root / "worker.pid"
            if pid_file.exists():
                with suppress(ProcessLookupError):
                    os.kill(int(pid_file.read_text()), signal.SIGKILL)
