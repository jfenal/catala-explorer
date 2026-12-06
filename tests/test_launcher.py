import os
import re
import select
import shutil
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

from explorer.launcher import process_handles, replace_servers


@unittest.skipUnless(
    sys.platform == "linux", "Launcher replacement uses Linux process handles"
)
class LauncherTest(unittest.TestCase):
    def test_replaces_previous_servers_and_preserves_relative_paths(self) -> None:
        with TemporaryDirectory() as temporary:
            outside = Path(temporary)
            project = outside / "checkout with spaces"
            source = Path(__file__).resolve().parents[1]
            for name in ("examples", "explorer", "scripts", "web"):
                shutil.copytree(source / name, project / name)
            for name in ("package.json", "package-lock.json"):
                shutil.copy2(source / name, project / name)
            modules = project / "node_modules"
            modules.mkdir()
            for package in (source / "node_modules").iterdir():
                if not package.name.startswith("."):
                    (modules / package.name).symlink_to(
                        package, target_is_directory=package.is_dir()
                    )
            (modules / ".package-lock.json").touch()
            with self.start(
                [sys.executable, "-m", "explorer.server", "--port", "0"], project
            ) as old:
                try:
                    url = self.address(old)
                    args = [
                        str(project / "scripts/start.sh"),
                        "--port",
                        url.rsplit(":", 1)[-1],
                        "--corpus",
                        os.path.relpath(project / "examples/permit", outside),
                    ]
                    with self.start(args, outside) as current:
                        try:
                            self.assertEqual(self.address(current), url)
                            self.assertEqual(old.wait(timeout=10), 0)
                            with self.start(args, outside) as next_server:
                                try:
                                    self.assertEqual(self.address(next_server), url)
                                    self.assertEqual(current.wait(timeout=10), 0)
                                    with urlopen(
                                        url + "/api/demos", timeout=5
                                    ) as response:
                                        self.assertIn(
                                            b"Permit example", response.read()
                                        )
                                    with replace_servers(project):
                                        self.assertEqual(
                                            next_server.wait(timeout=10), 0
                                        )
                                finally:
                                    self.stop(next_server)
                        finally:
                            self.stop(current)
                finally:
                    self.stop(old)

    def test_invalid_process_identifier(self) -> None:
        open_process, _ = process_handles()
        with self.assertRaises(OSError):
            open_process(0)

    @staticmethod
    def start(args: list[str], cwd: Path) -> subprocess.Popen[str]:
        return subprocess.Popen(
            args,
            cwd=cwd,
            env={**os.environ, "PYTHON": sys.executable},
            stdout=subprocess.PIPE,
            text=True,
        )

    def address(self, process: subprocess.Popen[str]) -> str:
        stdout = process.stdout
        assert stdout is not None
        ready, _, _ = select.select([stdout], [], [], 10)
        self.assertTrue(ready, "server did not print a startup message")
        output = stdout.readline()
        match = re.search(r"http://127\.0\.0\.1:\d+", output)
        if match is None:
            self.fail(f"Server did not announce its address: {output!r}")
        return match.group()

    @staticmethod
    def stop(process: subprocess.Popen[str]) -> None:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=10)
