"""Hardened Ephemeral Docker Code-Execution Sandbox & Read-Only Container Inspector."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
from typing import Any
import uuid

SANDBOX_IMAGE = "jarvis-sandbox:latest"
MAX_CODE_BYTES = 65536
MAX_STDIN_BYTES = 65536
_CONTAINER_NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,63}$")

_STATUS_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}
_IMAGE_CACHE: dict[str, Any] = {"ts": 0.0, "ready": False}

_PY_BOOTSTRAP = (
    "import io, json, sys\n"
    "raw = sys.stdin.read()\n"
    "p = json.loads(raw)\n"
    "sys.stdin = io.StringIO(p.get('stdin', ''))\n"
    "ns = {'__name__': '__main__'}\n"
    "exec(compile(p.get('code', ''), '<jarvis_sandbox>', 'exec'), ns)\n"
)

_NODE_BOOTSTRAP = (
    "const fs = require('fs');\n"
    "const { spawnSync } = require('child_process');\n"
    "const p = JSON.parse(fs.readFileSync(0, 'utf8'));\n"
    "const ext = p.esm ? '.mjs' : '.js';\n"
    "const fp = '/tmp/jarvis_sbx' + ext;\n"
    "fs.writeFileSync(fp, p.code || '', 'utf8');\n"
    "const args = p.syntax_only ? ['--check', fp] : [fp];\n"
    "const r = spawnSync('node', args, { input: p.stdin || '', encoding: 'utf8', maxBuffer: 1024 * 1024 });\n"
    "if (r.stdout) process.stdout.write(r.stdout);\n"
    "if (r.stderr) process.stderr.write(r.stderr);\n"
    "process.exit(r.status === null ? 1 : r.status);\n"
)


def find_docker_bin() -> str | None:
    for cand in ("/usr/local/bin/docker", "/opt/homebrew/bin/docker", shutil.which("docker") or ""):
        if cand and Path(cand).is_file() and os.access(cand, os.X_OK):
            return cand
    return None


def is_docker_sandbox_ready(image: str = SANDBOX_IMAGE, use_cache: bool = True) -> bool:
    now = time.monotonic()
    if use_cache and (now - _IMAGE_CACHE["ts"]) < 25.0:
        return bool(_IMAGE_CACHE["ready"])
    docker_bin = find_docker_bin()
    if not docker_bin:
        _IMAGE_CACHE.update({"ts": now, "ready": False})
        return False
    try:
        proc = subprocess.run(
            [docker_bin, "image", "inspect", "--format", "{{.Id}}", image],
            capture_output=True,
            text=True,
            timeout=2.5,
        )
        ok = proc.returncode == 0 and bool(proc.stdout.strip())
    except Exception:
        ok = False
    _IMAGE_CACHE.update({"ts": now, "ready": ok})
    return ok


def invalidate_cache() -> None:
    _STATUS_CACHE["ts"] = 0.0
    _IMAGE_CACHE["ts"] = 0.0


def get_docker_status(use_cache: bool = True) -> dict[str, Any]:
    now = time.monotonic()
    if use_cache and _STATUS_CACHE["data"] is not None and (now - _STATUS_CACHE["ts"]) < 12.0:
        return dict(_STATUS_CACHE["data"])

    docker_bin = find_docker_bin()
    if not docker_bin:
        data = {
            "available": False,
            "daemon_up": False,
            "sandbox_image": SANDBOX_IMAGE,
            "sandbox_ready": False,
            "sandbox_mode": "ast_local",
            "containers_running": 0,
            "containers": [],
            "images_count": 0,
        }
        _STATUS_CACHE.update({"ts": now, "data": data})
        return dict(data)

    try:
        info = subprocess.run(
            [docker_bin, "info", "--format", "{{.ServerVersion}}|{{.OSType}}|{{.Architecture}}"],
            capture_output=True,
            text=True,
            timeout=2.5,
        )
        if info.returncode != 0:
            data = {
                "available": True,
                "daemon_up": False,
                "sandbox_image": SANDBOX_IMAGE,
                "sandbox_ready": False,
                "sandbox_mode": "ast_local",
                "containers_running": 0,
                "containers": [],
                "images_count": 0,
            }
            _STATUS_CACHE.update({"ts": now, "data": data})
            return dict(data)
        parts = (info.stdout or "").strip().split("|")
        server_ver = parts[0] if len(parts) > 0 else ""
        os_type = parts[1] if len(parts) > 1 else ""
        arch = parts[2] if len(parts) > 2 else ""

        ps_proc = subprocess.run(
            [docker_bin, "ps", "--format", "{{json .}}"],
            capture_output=True,
            text=True,
            timeout=2.5,
        )
        containers: list[dict[str, str]] = []
        for ln in (ps_proc.stdout or "").splitlines():
            if not ln.strip():
                continue
            try:
                obj = json.loads(ln)
                containers.append(
                    {
                        "name": str(obj.get("Names") or ""),
                        "image": str(obj.get("Image") or ""),
                        "status": str(obj.get("Status") or ""),
                        "ports": str(obj.get("Ports") or ""),
                    }
                )
            except Exception:
                continue

        img_proc = subprocess.run(
            [docker_bin, "images", "-q"],
            capture_output=True,
            text=True,
            timeout=2.5,
        )
        images_count = len([x for x in (img_proc.stdout or "").splitlines() if x.strip()])
        sbx_ready = is_docker_sandbox_ready(SANDBOX_IMAGE, use_cache=False)

        data = {
            "available": True,
            "daemon_up": True,
            "server_version": server_ver,
            "os_type": os_type,
            "arch": arch,
            "sandbox_image": SANDBOX_IMAGE,
            "sandbox_ready": sbx_ready,
            "sandbox_mode": "docker" if sbx_ready else "ast_local",
            "containers_running": len(containers),
            "containers": containers[:20],
            "images_count": images_count,
        }
    except Exception as exc:
        data = {
            "available": True,
            "daemon_up": False,
            "sandbox_image": SANDBOX_IMAGE,
            "sandbox_ready": False,
            "sandbox_mode": "ast_local",
            "containers_running": 0,
            "containers": [],
            "images_count": 0,
            "error": str(exc)[:160],
        }
    _STATUS_CACHE.update({"ts": now, "data": data})
    return dict(data)


def get_container_logs(container_name: str, lines: int = 25) -> dict[str, Any]:
    name = (container_name or "").strip()
    if not _CONTAINER_NAME_RE.fullmatch(name):
        return {"ok": False, "error": "Invalid container name"}
    tail_n = max(1, min(100, int(lines)))
    docker_bin = find_docker_bin()
    if not docker_bin:
        return {"ok": False, "error": "Docker CLI not found"}
    try:
        chk = subprocess.run(
            [docker_bin, "ps", "-a", "--format", "{{.Names}}"],
            capture_output=True,
            text=True,
            timeout=2.5,
        )
        known = {ln.strip() for ln in (chk.stdout or "").splitlines() if ln.strip()}
        if name not in known:
            return {"ok": False, "error": f"Unknown container '{name}'"}
        proc = subprocess.run(
            [docker_bin, "logs", "--tail", str(tail_n), "--", name],
            capture_output=True,
            text=True,
            timeout=3.5,
        )
        combined = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()
        return {"ok": proc.returncode == 0, "container": name, "lines": tail_n, "logs": combined[-4000:]}
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:180]}


def run_in_docker_sandbox(
    code: str,
    lang: str = "python",
    stdin_data: str = "",
    timeout_sec: float = 3.0,
    syntax_only: bool = False,
    esm: bool = False,
    image: str = SANDBOX_IMAGE,
) -> dict[str, Any]:
    """Execute untrusted code inside a locked-down ephemeral Docker container (no net, RO root, nobody)."""
    docker_bin = find_docker_bin()
    if not docker_bin:
        return {"ok": False, "error": "Docker unavailable", "used_docker": False}

    code_bytes = (code or "").encode("utf-8")
    stdin_bytes = (stdin_data or "").encode("utf-8")
    if len(code_bytes) > MAX_CODE_BYTES or len(stdin_bytes) > MAX_STDIN_BYTES:
        return {"ok": False, "error": "Code or stdin exceeds 64KB sandbox limit", "used_docker": False}

    t_lim = max(0.5, min(8.0, float(timeout_sec)))
    cname = f"jarvis-sbx-{uuid.uuid4().hex[:12]}"
    l_norm = (lang or "python").strip().lower()
    if l_norm in ("nodejs", "javascript", "js"):
        runtime_cmd = ["node", "-e", _NODE_BOOTSTRAP]
        payload = json.dumps({"code": code, "stdin": stdin_data, "syntax_only": bool(syntax_only), "esm": bool(esm)})
    else:
        runtime_cmd = ["python3", "-I", "-c", _PY_BOOTSTRAP]
        payload = json.dumps({"code": code, "stdin": stdin_data})

    cmd = [
        docker_bin,
        "run",
        "--rm",
        "-i",
        "--name",
        cname,
        "--network=none",
        "--read-only",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,size=32m",
        "--memory=128m",
        "--memory-swap=128m",
        "--cpus=0.5",
        "--pids-limit=48",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user=65534:65534",
        "-e",
        "PYTHONDONTWRITEBYTECODE=1",
        "-e",
        "PYTHONNOUSERSITE=1",
        "-e",
        "HOME=/tmp",
        "-e",
        "TMPDIR=/tmp",
        image,
        *runtime_cmd,
    ]
    t0 = time.monotonic()
    try:
        proc = subprocess.run(
            cmd,
            input=payload,
            capture_output=True,
            text=True,
            timeout=t_lim + 2.5,
        )
        return {
            "ok": proc.returncode == 0,
            "returncode": proc.returncode,
            "stdout": (proc.stdout or "")[:8000],
            "stderr": (proc.stderr or "")[:4000],
            "timed_out": False,
            "used_docker": True,
            "duration_ms": round((time.monotonic() - t0) * 1000.0, 1),
        }
    except subprocess.TimeoutExpired:
        try:
            subprocess.run([docker_bin, "rm", "-f", cname], capture_output=True, timeout=3.0)
        except Exception:
            pass
        return {
            "ok": False,
            "returncode": -1,
            "stdout": "",
            "stderr": f"Execution timed out after {t_lim:.1f}s inside isolated Docker sandbox.",
            "timed_out": True,
            "used_docker": True,
            "duration_ms": round((time.monotonic() - t0) * 1000.0, 1),
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200], "used_docker": False}


def run_sandbox_self_test() -> dict[str, Any]:
    """Prove isolation guarantees inside a real ephemeral jarvis-sandbox container."""
    if not is_docker_sandbox_ready(use_cache=False):
        return {"ok": False, "error": f"Image {SANDBOX_IMAGE} not built or Docker daemon unavailable"}
    py_res = run_in_docker_sandbox(
        "import os, socket\n"
        "uid = os.getuid()\n"
        "ro_blocked = False\n"
        "try:\n"
        "    open('/etc/jarvis_probe', 'w').write('x')\n"
        "except OSError:\n"
        "    ro_blocked = True\n"
        "net_blocked = False\n"
        "try:\n"
        "    s = socket.create_connection(('1.1.1.1', 443), timeout=1.0)\n"
        "    s.close()\n"
        "except OSError:\n"
        "    net_blocked = True\n"
        "print(f'UID={uid}|RO={ro_blocked}|NET={net_blocked}')\n",
        lang="python",
        timeout_sec=4.0,
    )
    js_res = run_in_docker_sandbox(
        "const a = Number(require('fs').readFileSync(0,'utf8').trim()); console.log(a * 7);",
        lang="nodejs",
        stdin_data="6\n",
        timeout_sec=4.0,
    )
    py_out = (py_res.get("stdout") or "").strip()
    js_out = (js_res.get("stdout") or "").strip()
    isolated_ok = py_res.get("ok") and py_out == "UID=65534|RO=True|NET=True"
    node_ok = js_res.get("ok") and js_out == "42"
    return {
        "ok": bool(isolated_ok and node_ok),
        "image": SANDBOX_IMAGE,
        "python_probe": py_out,
        "node_probe": js_out,
        "python_ms": py_res.get("duration_ms"),
        "node_ms": js_res.get("duration_ms"),
        "isolation": {"non_root_65534": "UID=65534" in py_out, "readonly_fs": "RO=True" in py_out, "network_none": "NET=True" in py_out},
    }
