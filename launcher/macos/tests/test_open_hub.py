"""Isolated Finder/model startup checks. Never use the installed Hub or model port."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

HELPER = Path(__file__).resolve().parents[1] / "open_hub.py"
REPO = HELPER.parents[2]
spec = importlib.util.spec_from_file_location("focusdesk_finder", HELPER)
finder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(finder)


class ModelStartupTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="focusdesk-shortcut-test-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.control = self.root / ".cache/releases/.published"
        audit = self.control / "audits/synthetic"
        audit.mkdir(parents=True)
        (self.control / "current").write_text(str(audit))
        self.env_file = audit / "boot-env.json"
        self.env_file.write_text("{}")
        self.starter = self.control / "start-hub.py"
        self.starter.write_text("# Synthetic entry; never starts a Hub.\n")
        self.folder = self.root / ".cache/local-model"
        self.folder.mkdir(parents=True)
        self.script = self.root / "scripts/start-local-model.mjs"
        self.script.parent.mkdir()
        shutil.copyfile(REPO / "scripts/start-local-model.mjs", self.script)
        self.node = Path(shutil.which("node") or "/no-installed-node")
        self.config = {"model": "synthetic.gguf", "projector": "synthetic-projector.gguf", "executable": str(self.root / "fake-server")}
        (self.folder / "synthetic.gguf").write_bytes(b"synthetic weights")
        (self.folder / "synthetic-projector.gguf").write_bytes(b"synthetic projector")
        self.executable = Path(self.config["executable"])
        self.executable.write_text("#!" + sys.executable + "\n" + '''
import json, os, socket, sys, time
from pathlib import Path
root=Path(__file__).parent
args=sys.argv[1:]
assert '--offline' in args
assert args[args.index('--host')+1]=='127.0.0.1'
assert args[args.index('--port')+1]=='18187'
assert Path(args[args.index('-m')+1]).is_file()
assert Path(args[args.index('--mmproj')+1]).is_file()
with (root/'starts.log').open('a') as log:
    log.write('offline-start\\n'); log.flush()
time.sleep(0.7)
server=socket.socket()
server.bind(('127.0.0.1',int(os.environ['SYNTHETIC_MODEL_PORT'])))
server.listen()
(root/'fake-ready').write_text('ready')
while True:
    connection,_=server.accept()
    connection.close()
''')
        self.executable.chmod(0o700)
        self.write_config()
        self.workers = []
        self.addCleanup(self.stop_workers)

    def write_config(self):
        (self.folder / "config.json").write_text(json.dumps(self.config))

    def free_port(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            return listener.getsockname()[1]

    def stop_workers(self):
        for worker in self.workers:
            try:
                os.killpg(worker.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        for worker in self.workers:
            worker.wait(timeout=5)

    def start_worker(self, port):
        code = """
import importlib.util, sys
from pathlib import Path
spec=importlib.util.spec_from_file_location('finder_worker',sys.argv[1])
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
module.run_model_worker(Path(sys.argv[2]),Path(sys.argv[3]),int(sys.argv[4]))
"""
        worker = subprocess.Popen([sys.executable, "-c", code, str(HELPER), str(self.starter), str(self.node), str(port)],
                                  env={**os.environ, "SYNTHETIC_MODEL_PORT": str(port)},
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        self.workers.append(worker)
        return worker

    def wait_for(self, condition):
        until = time.monotonic() + 6
        while time.monotonic() < until:
            if condition():
                return
            time.sleep(0.025)
        self.fail("synthetic process did not reach expected state")

    @unittest.skipUnless(shutil.which("node"), "installed Node required to exercise the existing offline script")
    def test_offline_start_reuse_and_overlapping_double_clicks(self):
        port = self.free_port()
        self.start_worker(port)
        self.wait_for(lambda: (self.root / "starts.log").exists())
        # The fake model is deliberately still warming: the file lock, not the port,
        # must prevent a second launch during this interval.
        overlap = self.start_worker(port)
        overlap.wait(timeout=3)
        self.wait_for(lambda: (self.root / "fake-ready").exists())
        self.assertTrue(finder._model_listening(port))
        reused = self.start_worker(port)
        reused.wait(timeout=3)
        self.assertEqual((self.root / "starts.log").read_text().splitlines(), ["offline-start"])

    def test_an_existing_listener_is_reused_even_without_a_worker_lock(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            port = listener.getsockname()[1]
            with patch.object(finder.subprocess, "Popen") as spawn:
                finder.run_model_worker(self.starter, self.node, port)
                spawn.assert_not_called()
        self.assertFalse((self.root / "starts.log").exists())

    def test_missing_configuration_weights_executable_or_runtime_has_zero_launches(self):
        (self.folder / "empty.gguf").write_bytes(b"")
        variants = [None, {}, {**self.config, "model": "empty.gguf"}, {**self.config, "model": "absent.gguf"},
                    {**self.config, "projector": "absent.gguf"}, {**self.config, "executable": "/absent/server"}]
        with patch.object(finder.subprocess, "Popen") as spawn:
            for value in variants:
                with self.subTest(config=value):
                    config_file = self.folder / "config.json"
                    if value is None:
                        config_file.unlink(missing_ok=True)
                    else:
                        config_file.write_text(json.dumps(value))
                    self.assertFalse(finder.start_model_in_background(self.starter, self.node))
                    self.assertFalse((self.folder / "desktop-model.lock").exists())
                    self.assertFalse((self.folder / "desktop-model.log").exists())
            (self.folder / "config.json").write_text("not valid JSON")
            self.assertFalse(finder.start_model_in_background(self.starter, self.node))
            self.write_config()
            self.assertFalse(finder.start_model_in_background(self.starter, self.root / "missing-node"))
            spawn.assert_not_called()

    def test_custom_or_remote_model_configuration_does_not_start_the_default_model(self):
        with patch.object(finder.subprocess, "Popen") as spawn:
            for endpoint in ("http://127.0.0.1:19223", "https://models.example", "http://127.0.0.1:18187/not-root"):
                self.env_file.write_text(json.dumps({"FOCUSDESK_MODEL_URL": endpoint}))
                self.assertFalse(finder.start_model_in_background(self.starter, self.node))
            spawn.assert_not_called()

    def test_the_optional_worker_is_detached_and_never_waits_for_model_warmup(self):
        with patch.object(finder, "_model_listening", return_value=False), patch.object(finder.subprocess, "Popen") as spawn:
            self.assertTrue(finder.start_model_in_background(self.starter, self.node))
            self.assertTrue(spawn.call_args.kwargs["start_new_session"])
            self.assertEqual(spawn.call_args.args[0][2], "--model-worker")
            spawn.return_value.wait.assert_not_called()

    def test_the_workbench_ready_path_remains_independent_of_model_availability(self):
        with patch.object(finder, "ready", return_value=True), patch.object(finder.subprocess, "Popen") as spawn:
            self.assertEqual(finder.workbench_url(self.starter, 19222), "http://127.0.0.1:19222/")
            spawn.assert_not_called()


if __name__ == "__main__":
    unittest.main()
