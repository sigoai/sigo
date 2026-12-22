#!/usr/bin/env python3
"""Isolated Host daemon / herdr-core background hotspot measurement (SIGO-1148).

Runs isolated daemon-only, Desktop-attached, Mobile-attached (real local Relay/account protocol
fixture), and active-terminal scenarios under a temporary /tmp root, sampling CPU, wakeups,
physical footprint, process I/O counters, and client-observed RPC counters. Never touches the
daily core or state. Fixed quiet Apple Silicon reference-runner measurements remain Unverified
in this local development script and must be reproduced with the formal Gate 10 harness.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import tempfile
import threading
import time
from pathlib import Path

BENCH_DIR = Path(__file__).resolve().parent
REPO_ROOT = BENCH_DIR.parent.parent
PROCESS_USAGE_SOURCE = BENCH_DIR / "desktop-nsh" / "helpers" / "process-usage.c"
MOBILE_HOLDER = BENCH_DIR / "desktop-nsh" / "lib" / "idle-mobile-holder.ts"
ATTACH_PTY_SCRIPT = REPO_ROOT / "tooling" / "tests" / "cli-attach-pty.py"
SCENARIOS = ("daemon-only", "desktop-attached", "mobile-attached", "active-terminal")


def ensure_process_usage(binary_dir: Path) -> Path:
    binary = binary_dir / "process-usage"
    if not binary.exists():
        subprocess.run(
            ["clang", "-O2", str(PROCESS_USAGE_SOURCE), "-o", str(binary)],
            check=True,
        )
    return binary


def sample_pids(binary: Path, pids: list[int]) -> dict[int, dict[str, int]]:
    unique = sorted({pid for pid in pids if pid > 0})
    if not unique:
        return {}
    out = subprocess.check_output([str(binary), *[str(pid) for pid in unique]], text=True)
    result: dict[int, dict[str, int]] = {}
    for line in out.strip().splitlines():
        parts = [int(value) for value in line.split()]
        if len(parts) != 11:
            continue
        result[parts[0]] = dict(
            pid=parts[0],
            user_ns=parts[1],
            system_ns=parts[2],
            interrupt_wakeups=parts[3],
            package_idle_wakeups=parts[4],
            physical_footprint=parts[5],
            resident=parts[6],
            pageins=parts[7],
            disk_read_bytes=parts[8],
            disk_write_bytes=parts[9],
            logical_writes=parts[10],
        )
    return result


def aggregate_role(binary: Path, pids: list[int], *, include_io: bool = True) -> dict[str, int]:
    rows = list(sample_pids(binary, pids).values())
    total = {
        "processes": len(rows),
        "user_ns": 0,
        "system_ns": 0,
        "interrupt_wakeups": 0,
        "package_idle_wakeups": 0,
        "physical_footprint": 0,
        "resident": 0,
        "pageins": 0,
        "disk_read_bytes": 0,
        "disk_write_bytes": 0,
        "logical_writes": 0,
    }
    for row in rows:
        for key in total:
            if key != "processes":
                total[key] += row[key]
    if not include_io:
        total["pageins"] = 0
        total["disk_read_bytes"] = 0
        total["disk_write_bytes"] = 0
        total["logical_writes"] = 0
    return total


def role_delta(before: dict[str, int], after: dict[str, int], window_sec: int) -> dict[str, object]:
    def diff(key: str) -> int:
        return max(0, after[key] - before[key])

    cpu_ns = diff("user_ns") + diff("system_ns")
    wakeups = diff("interrupt_wakeups") + diff("package_idle_wakeups")
    scale = 60.0 / max(1, window_sec)
    return {
        "process_count": after["processes"],
        "cpu_ms_per_min": round(cpu_ns / 1e6 * scale, 2),
        "wakeups_per_min": round(wakeups * scale, 2),
        "wakeups_total": wakeups,
        "physical_footprint_mib": round(after["physical_footprint"] / 1024 / 1024, 2),
        "io": {
            "pageins_per_min": round(diff("pageins") * scale, 2),
            "disk_read_bytes_per_min": round(diff("disk_read_bytes") * scale, 2),
            "disk_write_bytes_per_min": round(diff("disk_write_bytes") * scale, 2),
            "logical_writes_per_min": round(diff("logical_writes") * scale, 2),
            "pageins_total": after["pageins"],
            "logical_writes_total": after["logical_writes"],
        },
    }


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def descendant_pids(root_pid: int) -> list[int]:
    try:
        output = subprocess.check_output(["ps", "-Ao", "pid=,ppid="], text=True)
    except (OSError, subprocess.CalledProcessError):
        return []
    children: dict[int, list[int]] = {}
    for line in output.splitlines():
        parts = line.split()
        if len(parts) != 2:
            continue
        pid, ppid = int(parts[0]), int(parts[1])
        children.setdefault(ppid, []).append(pid)
    seen: set[int] = set()
    queue = list(children.get(root_pid, []))
    while queue:
        pid = queue.pop()
        if pid in seen:
            continue
        seen.add(pid)
        queue.extend(children.get(pid, []))
    return sorted(seen)


def isolated_env(root: Path, state_dir: Path, socket_path: Path) -> dict[str, str]:
    return {
        "HOME": str(root),
        "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        "XDG_RUNTIME_DIR": str(root),
        "XDG_CONFIG_HOME": str(root),
        "XDG_STATE_HOME": str(root),
        "XDG_DATA_HOME": str(root),
        "XDG_CACHE_HOME": str(root),
        "SIGO_STATE_DIR": str(state_dir),
        "HC_SOCKET": str(socket_path),
        "SIGO_PORT": "0",
        "SIGO_RELAY_ORIGIN": "https://127.0.0.1:1",
    }


def create_isolated_root(label: str) -> tuple[Path, Path, Path, dict[str, str]]:
    root = Path(tempfile.mkdtemp(prefix=f"sigo-1148-{label}-", dir="/tmp"))
    os.chmod(root, 0o700)
    (root / "herdr-core").mkdir(mode=0o700)
    state_dir = root / "state"
    state_dir.mkdir(mode=0o700)
    socket_path = root / "herdr-core" / "default.sock"
    return root, state_dir, socket_path, isolated_env(root, state_dir, socket_path)


def start_core(env: dict[str, str], root: Path) -> int:
    hc = shutil.which("hc")
    if not hc:
        raise RuntimeError("hc not found on PATH")
    subprocess.run(
        [hc, "server", "start"],
        env=env,
        cwd=root,
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=20,
    )
    status = subprocess.check_output(
        [hc, "server", "status", "--json"], env=env, cwd=root, text=True, timeout=10
    )
    return int(json.loads(status)["pid"])


def stop_core(env: dict[str, str], root: Path) -> None:
    hc = shutil.which("hc")
    if not hc:
        return
    subprocess.run(
        [hc, "server", "stop"],
        env=env,
        cwd=root,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=15,
        check=False,
    )


def start_daemon(sigo_bin: Path, env: dict[str, str], root: Path, state_dir: Path) -> subprocess.Popen[str]:
    daemon = subprocess.Popen(
        [str(sigo_bin), "daemon", "run", "--json"],
        env=env,
        cwd=root,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    deadline = time.time() + 15
    while time.time() < deadline:
        if (state_dir / "daemon.sock").exists() and daemon.poll() is None:
            return daemon
        time.sleep(0.05)
    stderr = daemon.stderr.read() if daemon.stderr else ""
    raise RuntimeError(f"isolated Host daemon did not start: {stderr}")


def stop_process(proc: subprocess.Popen[object] | None, timeout: float = 5.0) -> None:
    if proc is None or proc.poll() is not None:
        return
    proc.send_signal(signal.SIGTERM)
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()


def spawn_core_terminal(env: dict[str, str], root: Path, name: str, argv: list[str]) -> None:
    hc = shutil.which("hc")
    if not hc:
        raise RuntimeError("hc not found on PATH")
    subprocess.run(
        [hc, "run", "--bg", "--no-parent", "--no-notify", "--name", name, *argv],
        env=env,
        cwd=root,
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        timeout=20,
    )


def automation_call(
    socket_path: Path, token: str, method: str, params: dict[str, object] | None = None
) -> dict[str, object]:
    request = {
        "jsonrpc": "2.0",
        "id": 1,
        "token": token,
        "method": method,
        "params": params or {},
    }
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(5.0)
        client.connect(str(socket_path))
        client.sendall((json.dumps(request) + "\n").encode())
        buffer = b""
        while b"\n" not in buffer:
            chunk = client.recv(65536)
            if not chunk:
                raise RuntimeError(f"Automation socket closed before reply for {method}")
            buffer += chunk
    response = json.loads(buffer.split(b"\n", 1)[0])
    if not isinstance(response, dict):
        raise RuntimeError(f"Invalid automation response for {method}")
    if response.get("error"):
        raise RuntimeError(f"Automation RPC {method} failed: {response['error']}")
    result = response.get("result")
    return result if isinstance(result, dict) else {}


def launch_desktop_app(
    desktop_app: Path, stack_env: dict[str, str], root: Path, app_data: Path
) -> tuple[subprocess.Popen[str], Path, str]:
    executable = desktop_app
    if desktop_app.is_dir():
        executable = desktop_app / "Contents" / "MacOS" / "Sigo"
    if not executable.is_file():
        raise FileNotFoundError(f"Desktop app executable not found: {executable}")
    app_data.mkdir(parents=True, mode=0o700, exist_ok=True)
    socket_path = app_data / "automation.sock"
    token = secrets.token_hex(16)
    env = {
        **stack_env,
        "SIGO_MANAGE_HOST_DAEMON": "0",
        "SIGO_DESKTOP_DAEMON_MODE": "external",
        "SIGO_DISABLE_AUTO_UPDATE": "1",
        "SIGO_PRESENT_MODE": "immediate",
        "SIGO_AUTOMATION_SOCKET": str(socket_path),
        "SIGO_AUTOMATION_TOKEN": token,
        "SIGO_TEST_KEYCHAIN_FILE": str(app_data / "keychain.json"),
        "SIGO_TEST_DATA_DIR": str(app_data),
    }
    log_path = app_data / "app.log"
    log_file = log_path.open("w")
    proc = subprocess.Popen(
        [str(executable)],
        env=env,
        cwd=root,
        stdout=log_file,
        stderr=log_file,
        text=True,
    )
    deadline = time.time() + 20
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"Desktop app exited early ({proc.returncode}): {log_file.read_text()}")
        if socket_path.exists():
            try:
                automation_call(socket_path, token, "automation.health")
                break
            except OSError:
                pass
        time.sleep(0.1)
    else:
        stop_process(proc, 1.0)
        raise RuntimeError(f"Desktop automation did not become ready: {log_path.read_text()}")
    connected_deadline = time.time() + 20
    while time.time() < connected_deadline:
        snapshot = automation_call(socket_path, token, "workbench.snapshot")
        if snapshot.get("connectionState") == "connected":
            return proc, socket_path, token
        time.sleep(0.1)
    stop_process(proc, 1.0)
    raise RuntimeError("Desktop app did not connect to the isolated Host daemon.")


def read_rpc_snapshot(socket_path: Path, token: str) -> dict[str, object]:
    return automation_call(socket_path, token, "test.runtimeMetrics.snapshot")


def delta_map(after: dict[str, object], before: dict[str, object]) -> dict[str, int]:
    result: dict[str, int] = {}
    for key, value in after.items():
        if isinstance(value, int) and isinstance(before.get(key), int):
            result[key] = max(0, value - int(before[key]))
    return result


class MetricsPlan:
    def __init__(self, usage_bin: Path, window_sec: int, warmup_sec: float):
        self.usage_bin = usage_bin
        self.window_sec = window_sec
        self.warmup_sec = warmup_sec

    def measure(
        self,
        roles: dict[str, list[int]],
        extra: dict[str, object] | None = None,
    ) -> dict[str, object]:
        time.sleep(self.warmup_sec)
        before = {
            role: aggregate_role(self.usage_bin, pids) for role, pids in roles.items() if pids
        }
        time.sleep(self.window_sec)
        after = {
            role: aggregate_role(self.usage_bin, pids) for role, pids in roles.items() if pids
        }
        result: dict[str, object] = {
            "window_sec": self.window_sec,
            "warmup_sec": self.warmup_sec,
            "roles": {
                role: role_delta(before[role], after[role], self.window_sec)
                for role in after
            },
        }
        if extra:
            result.update(extra)
        return result


def result_entry(
    label: str, binary: Path, plan: MetricsPlan, roles: dict[str, list[int]], **extra: object
) -> dict[str, object]:
    measured = plan.measure(roles, extra)
    return {"label": label, "binary_sha256": sha256(binary), **measured}


def run_daemon_only(binary: Path, usage_bin: Path, window_sec: int, warmup_sec: float) -> dict[str, object]:
    root, state_dir, socket_path, env = create_isolated_root("daemon")
    daemon: subprocess.Popen[str] | None = None
    try:
        core_pid = start_core(env, root)
        daemon = start_daemon(binary, env, root, state_dir)
        plan = MetricsPlan(usage_bin, window_sec, warmup_sec)
        entry = result_entry(
            "daemon-only",
            binary,
            plan,
            {"daemon": [daemon.pid], "core": [core_pid]},
            rpc={
                "source": "no-clients",
                "client_kind": "none",
                "rpc_requests_during_window": 0,
            },
        )
        return {"label": "daemon-only", "status": "measured", **entry}
    finally:
        stop_process(daemon)
        stop_core(env, root)
        shutil.rmtree(root, ignore_errors=True)


def run_desktop_attached(
    binary: Path, usage_bin: Path, window_sec: int, warmup_sec: float, desktop_app: Path | None
) -> dict[str, object]:
    if desktop_app is None:
        return {
            "label": "desktop-attached",
            "status": "unverified",
            "reason": "Pass --desktop-app <packaged automation Sigo.app> to run the Desktop-attached scenario.",
        }
    root, state_dir, socket_path, env = create_isolated_root("desktop")
    daemon: subprocess.Popen[str] | None = None
    app_proc: subprocess.Popen[str] | None = None
    try:
        core_pid = start_core(env, root)
        spawn_core_terminal(
            env,
            root,
            "hotspot-idle",
            ["python3", "-c", "import time; time.sleep(3600)"],
        )
        daemon = start_daemon(binary, env, root, state_dir)
        app_proc, automation_socket, token = launch_desktop_app(
            desktop_app, env, root, root / "app-data"
        )
        plan = MetricsPlan(usage_bin, window_sec, warmup_sec)
        time.sleep(warmup_sec)
        roles = {
            "daemon": [daemon.pid],
            "core": [core_pid],
            "desktop": [app_proc.pid],
        }
        before = {
            role: aggregate_role(usage_bin, pids) for role, pids in roles.items()
        }
        rpc_before = read_rpc_snapshot(automation_socket, token)
        time.sleep(window_sec)
        rpc_after = read_rpc_snapshot(automation_socket, token)
        after = {
            role: aggregate_role(usage_bin, pids) for role, pids in roles.items()
        }
        entry = {
            "label": "desktop-attached",
            "binary_sha256": sha256(binary),
            "window_sec": window_sec,
            "warmup_sec": warmup_sec,
            "roles": {
                role: role_delta(before[role], after[role], window_sec) for role in roles
            },
            "rpc": {
                "source": "desktop-automation-runtime-metrics",
                "client_kind": "packaged-automation-sigo-app",
                "environment": delta_map(
                    rpc_after.get("environment", {}) if isinstance(rpc_after.get("environment"), dict) else {},
                    rpc_before.get("environment", {}) if isinstance(rpc_before.get("environment"), dict) else {},
                ),
                "tray": delta_map(
                    rpc_after.get("tray", {}) if isinstance(rpc_after.get("tray"), dict) else {},
                    rpc_before.get("tray", {}) if isinstance(rpc_before.get("tray"), dict) else {},
                ),
            },
        }
        return {
            "label": "desktop-attached",
            "status": "measured",
            **entry,
            "limitation": (
                "Requires the packaged automation Sigo.app because the release binary intentionally "
                "strips the measurement seam; host daemon and core are real isolated processes."
            ),
        }
    finally:
        stop_process(app_proc)
        stop_process(daemon)
        stop_core(env, root)
        shutil.rmtree(root, ignore_errors=True)


def run_mobile_attached(
    binary: Path, usage_bin: Path, window_sec: int, warmup_sec: float
) -> dict[str, object]:
    if not shutil.which("node"):
        return {
            "label": "mobile-attached",
            "status": "unverified",
            "reason": "node is required to run the local Relay/account protocol fixture.",
        }
    root, state_dir, socket_path, env = create_isolated_root("mobile")
    holder: subprocess.Popen[str] | None = None
    try:
        core_pid = start_core(env, root)
        holder = subprocess.Popen(
            [
                "node",
                str(MOBILE_HOLDER),
                "--sigo-bin",
                str(binary),
                "--root",
                str(root),
                "--state-dir",
                str(state_dir),
                "--core-socket",
                str(socket_path),
            ],
            cwd=REPO_ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        assert holder.stdout is not None
        ready_deadline = time.time() + 60
        ready_line = ""
        while time.time() < ready_deadline:
            if holder.poll() is not None:
                stderr = holder.stderr.read() if holder.stderr else ""
                return {
                    "label": "mobile-attached",
                    "status": "unverified",
                    "reason": (
                        "Local Relay/account fixture could not start (requires built Service/Relay "
                        f"workers and Node): {stderr.strip()[:400]}"
                    ),
                }
            line = holder.stdout.readline()
            if line.startswith("READY "):
                ready_line = line[len("READY ") :].strip()
                break
            if not line:
                time.sleep(0.05)
        if not ready_line:
            stop_process(holder)
            return {
                "label": "mobile-attached",
                "status": "unverified",
                "reason": "Local Relay/account fixture did not report READY within 60 s.",
            }
        ready = json.loads(ready_line)
        daemon_pid = int(ready["daemon_pid"])
        plan = MetricsPlan(usage_bin, window_sec, warmup_sec)
        entry = result_entry(
            "mobile-attached",
            binary,
            plan,
            {"daemon": [daemon_pid], "core": [core_pid], "fixture": [holder.pid]},
            rpc={
                "source": "relay-account-protocol-fixture",
                "client_kind": ready.get("client_kind"),
                "rpc_requests_during_window": 0,
                "note": "Idle encrypted Relay channel held open with no application RPCs during the steady window.",
            },
        )
        snapshot_line = ""
        if holder.stdin:
            holder.stdin.write("snapshot\n")
            holder.stdin.flush()
            snapshot_line = holder.stdout.readline() if holder.stdout else ""
        connected = False
        if snapshot_line:
            try:
                connected = bool(json.loads(snapshot_line).get("connected"))
            except json.JSONDecodeError:
                connected = False
        return {
            "label": "mobile-attached",
            "status": "measured" if connected else "unverified",
            **entry,
            "connected": connected,
            "client_kind": ready.get("client_kind"),
            "limitation": ready.get("limitation"),
        }
    finally:
        if holder is not None and holder.poll() is None:
            try:
                if holder.stdin:
                    holder.stdin.write("quit\n")
                    holder.stdin.flush()
                holder.wait(timeout=5)
            except Exception:
                stop_process(holder)
        stop_core(env, root)
        shutil.rmtree(root, ignore_errors=True)


def run_active_terminal(
    binary: Path, usage_bin: Path, window_sec: int, warmup_sec: float, rate_kib: int
) -> dict[str, object]:
    root, state_dir, socket_path, env = create_isolated_root("active")
    daemon: subprocess.Popen[str] | None = None
    attach: subprocess.Popen[str] | None = None
    try:
        core_pid = start_core(env, root)
        daemon = start_daemon(binary, env, root, state_dir)
        duration = window_sec + int(warmup_sec) + 30
        line = "x" * 4080 + "\n"
        delay = 4096 / (max(1, rate_kib) * 1024)
        producer = (
            "import sys,time\n"
            f"line={line!r}\n"
            f"end=time.time()+{duration}\n"
            "while time.time()<end:\n"
            "    sys.stdout.write(line)\n"
            "    sys.stdout.flush()\n"
            f"    time.sleep({delay:.6f})\n"
        )
        spawn_core_terminal(
            env, root, "hotspot-active", ["python3", "-u", "-c", producer]
        )
        time.sleep(0.5)
        selector_env = {**env, "SIGO_PORT": "0"}
        listed = subprocess.check_output(
            [str(binary), "terminal", "list", "--json"],
            env=selector_env,
            cwd=root,
            text=True,
            timeout=15,
        )
        terminals = json.loads(listed).get("terminals") or []
        selector = next(
            (entry.get("selector") for entry in terminals if entry.get("selector")), None
        )
        if not selector:
            return {
                "label": "active-terminal",
                "status": "unverified",
                "reason": f"No terminal selector in active-terminal stack: {listed[:200]}",
            }
        attach = subprocess.Popen(
            ["python3", str(ATTACH_PTY_SCRIPT), str(binary), "terminal", "attach", selector, "--json"],
            env=selector_env,
            cwd=root,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
        if attach.stdout:
            threading.Thread(
                target=lambda: [None for _ in attach.stdout], daemon=True
            ).start()
        time.sleep(0.8)
        if attach.poll() is not None:
            return {
                "label": "active-terminal",
                "status": "unverified",
                "reason": f"Terminal attach client exited early ({attach.returncode}).",
            }
        plan = MetricsPlan(usage_bin, window_sec, warmup_sec)
        entry = result_entry(
            "active-terminal",
            binary,
            plan,
            {
                "daemon": [daemon.pid],
                "core": [core_pid],
                "attach_client": [attach.pid],
                "pty_children": [
                    pid for pid in descendant_pids(core_pid) if pid != core_pid
                ],
            },
            rpc={
                "source": "harness-client-observed",
                "client_kind": "local-cli-attach-pty",
                "cli_requests_before_window": 2,
                "rpc_requests_during_window": 0,
                "note": (
                    "One terminal.list + terminal.attach client pair; the attach stream receives "
                    "producer output during the window. Daemon-internal RPC counters are not "
                    "exposed by this script."
                ),
            },
            terminal={
                "rate_kib_per_sec": rate_kib,
                "selector": selector,
                "producer": "python3-inline-high-output",
            },
        )
        return {"label": "active-terminal", "status": "measured", **entry}
    finally:
        stop_process(attach)
        stop_process(daemon)
        stop_core(env, root)
        shutil.rmtree(root, ignore_errors=True)


def parse_scenarios(raw: str) -> list[str]:
    tokens = [token.strip() for token in raw.split(",") if token.strip()]
    if not tokens or "all" in tokens:
        return list(SCENARIOS)
    for token in tokens:
        if token not in SCENARIOS:
            raise SystemExit(f"Unknown scenario '{token}'. Expected one of: all, {', '.join(SCENARIOS)}")
    return tokens


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--window-sec", type=int, default=30)
    parser.add_argument("--warmup-sec", type=float, default=3.0)
    parser.add_argument(
        "--scenarios",
        default="daemon-only",
        help=f"Comma-separated scenarios or all: {', '.join(SCENARIOS)} (default: daemon-only)",
    )
    parser.add_argument("--desktop-app", type=Path)
    parser.add_argument("--terminal-rate-kib", type=int, default=128)
    args = parser.parse_args()
    args.before = args.before.resolve()
    args.after = args.after.resolve()
    if args.desktop_app is not None:
        args.desktop_app = args.desktop_app.resolve()
    scenarios = parse_scenarios(args.scenarios)
    binary_dir = Path(tempfile.mkdtemp(prefix="sigo-1148-usage-"))
    try:
        usage_bin = ensure_process_usage(binary_dir)
        outputs: list[dict[str, object]] = []
        for scenario in scenarios:
            try:
                if scenario == "daemon-only":
                    before = run_daemon_only(args.before, usage_bin, args.window_sec, args.warmup_sec)
                    after = run_daemon_only(args.after, usage_bin, args.window_sec, args.warmup_sec)
                    outputs.append(
                        {
                            "scenario": scenario,
                            "status": "measured",
                            "results": [before, after],
                        }
                    )
                elif scenario == "desktop-attached":
                    outputs.append(
                        {
                            "scenario": scenario,
                            "status": "measured"
                            if args.desktop_app is not None
                            else "unverified",
                            "results": [
                                run_desktop_attached(
                                    args.before,
                                    usage_bin,
                                    args.window_sec,
                                    args.warmup_sec,
                                    args.desktop_app,
                                ),
                                run_desktop_attached(
                                    args.after,
                                    usage_bin,
                                    args.window_sec,
                                    args.warmup_sec,
                                    args.desktop_app,
                                ),
                            ],
                        }
                    )
                elif scenario == "mobile-attached":
                    before = run_mobile_attached(
                        args.before, usage_bin, args.window_sec, args.warmup_sec
                    )
                    after = run_mobile_attached(
                        args.after, usage_bin, args.window_sec, args.warmup_sec
                    )
                    status = (
                        "measured"
                        if before.get("status") == "measured" and after.get("status") == "measured"
                        else "unverified"
                    )
                    outputs.append(
                        {"scenario": scenario, "status": status, "results": [before, after]}
                    )
                elif scenario == "active-terminal":
                    before = run_active_terminal(
                        args.before,
                        usage_bin,
                        args.window_sec,
                        args.warmup_sec,
                        args.terminal_rate_kib,
                    )
                    after = run_active_terminal(
                        args.after,
                        usage_bin,
                        args.window_sec,
                        args.warmup_sec,
                        args.terminal_rate_kib,
                    )
                    status = (
                        "measured"
                        if before.get("status") == "measured" and after.get("status") == "measured"
                        else "unverified"
                    )
                    outputs.append(
                        {"scenario": scenario, "status": status, "results": [before, after]}
                    )
            except Exception as error:  # noqa: BLE001 - record honest unverified evidence per scenario
                outputs.append(
                    {
                        "scenario": scenario,
                        "status": "unverified",
                        "reason": f"{type(error).__name__}: {error}",
                    }
                )
        payload = {
            "schemaVersion": 2,
            "measurementScope": {
                "kind": "isolated-local-development-run",
                "fixedQuietAppleSiliconReferenceRunner": "unverified",
                "note": (
                    "Local Apple Silicon development measurements; fixed hardware/quiet-runner "
                    "release evidence must be collected with Gate 10 / the release gate."
                ),
            },
            "scenarios": outputs,
        }
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(payload, indent=2))
    finally:
        shutil.rmtree(binary_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
