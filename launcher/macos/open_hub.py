"""Resolve the local workbench for the Finder shortcut."""

from http.client import HTTPConnection, HTTPException
from pathlib import Path
import errno
import fcntl
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from urllib.parse import urlsplit


MODEL_PORT = 18187


def _model_plan(starter, node):
    """Resolve installed artifacts only; a Finder launch must never install anything."""
    try:
        control = starter.resolve().parent
        if control.name != ".published" or control.parent.name != "releases" or control.parent.parent.name != ".cache":
            return None
        root = control.parents[2]
        audit = Path((control / "current").read_text().strip()).resolve(strict=True)
        if audit.parent != control / "audits":
            return None
        published_env = json.loads((audit / "boot-env.json").read_text())
        endpoint = published_env.get("FOCUSDESK_MODEL_URL", os.environ.get("FOCUSDESK_MODEL_URL", "http://127.0.0.1:18187"))
        address = urlsplit(endpoint)
        if (address.scheme != "http" or address.hostname not in ("127.0.0.1", "localhost") or
                address.port != MODEL_PORT or address.path not in ("", "/") or
                address.username or address.password or address.query or address.fragment):
            return None
        folder = root / ".cache/local-model"
        config = json.loads((folder / "config.json").read_text())
        for key in ("model", "projector"):
            value = config.get(key)
            if not isinstance(value, str) or not value.strip():
                return None
            weight = folder / value
            if not weight.is_file() or weight.stat().st_size == 0:
                return None
        executable = published_env.get("FOCUSDESK_LLAMA_SERVER", os.environ.get("FOCUSDESK_LLAMA_SERVER", config.get("executable", "llama-server")))
        if not isinstance(executable, str) or not executable.strip():
            return None
        installed = shutil.which(executable, path=os.environ.get("PATH", "") + ":/opt/homebrew/bin:/usr/local/bin")
        script = root / "scripts/start-local-model.mjs"
        if not installed or not node.is_file() or not os.access(node, os.X_OK) or not script.is_file():
            return None
        return {"folder": folder, "root": root, "script": script, "node": node, "executable": installed}
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def _model_listening(port=MODEL_PORT):
    # Any listener owns the address; never replace or probe its inference endpoint.
    for host in ("127.0.0.1", "::1"):
        try:
            with socket.create_connection((host, port), timeout=0.15):
                return True
        except OSError as error:
            if error.errno not in (errno.ECONNREFUSED, errno.EAFNOSUPPORT, errno.EADDRNOTAVAIL):
                return True  # An uncertain address is not permission to start another service.
    return False


def run_model_worker(starter, node, port=MODEL_PORT):
    """Hold a cross-launch lock until the existing offline runner exits."""
    plan = _model_plan(starter, node)
    if not plan:
        return
    try:
        descriptor = os.open(plan["folder"] / "desktop-model.lock", os.O_CREAT | os.O_RDWR, 0o600)
        with os.fdopen(descriptor, "a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
            if _model_listening(port):
                return
            # Pass the discovered executable explicitly, so Finder's short PATH is sufficient.
            environment = {**os.environ, "FOCUSDESK_LLAMA_SERVER": plan["executable"]}
            subprocess.run([str(plan["node"]), str(plan["script"])], cwd=plan["root"], env=environment,
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except OSError:
        return  # An optional model must never prevent the workbench from opening.


def start_model_in_background(starter, node):
    if not _model_plan(starter, node) or _model_listening():
        return False
    try:
        subprocess.Popen(
            [sys.executable, str(Path(__file__).resolve()), "--model-worker", str(starter), str(node)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return True
    except OSError:
        return False


def ready(port):
    connection = HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        connection.request("GET", "/")
        page = connection.getresponse()
        if page.status == 200 and b"<title>FocusDesk" in page.read(8192):
            return True
        raise RuntimeError("工作台地址已被其他服务占用。")
    except ConnectionRefusedError:
        return False
    except (OSError, HTTPException) as error:
        raise RuntimeError("本机工作台暂时没有响应，请稍后再打开。") from error
    finally:
        connection.close()


def workbench_url(starter, port=8787):
    url = f"http://127.0.0.1:{port}/"
    if ready(port):
        return url
    if not starter.is_file():
        raise RuntimeError("找不到已安装的 FocusDesk 工作台，请检查项目是否已移动。")

    # The published entry selects the current release and its existing data.
    # The server must outlive this short-lived Finder app.
    process = subprocess.Popen(
        [sys.executable, str(starter)],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True,
    )
    until = time.monotonic() + 12
    while time.monotonic() < until:
        if ready(port):
            return url
        if process.poll() is not None:
            break
        time.sleep(0.2)
    raise RuntimeError("本机工作台未能启动，请检查正式版本是否仍在安装位置。")


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--model-worker":
        run_model_worker(Path(sys.argv[2]), Path(sys.argv[3]))
        sys.exit(0)
    try:
        entry = Path(__file__).with_name("hub-entry.txt").read_text().strip()
        url = workbench_url(Path(entry))
        try:
            node = Path(__file__).with_name("model-node.txt").read_text().strip()
            if node:
                start_model_in_background(Path(entry), Path(node))
        except OSError:
            pass
        print(url)
    except (OSError, RuntimeError) as error:
        sys.exit(str(error))
