#!/usr/bin/env python3
"""Reproducible daemon-only idle hotspot measurement (SIGO-1148).

Starts an isolated herdr-core and `sigo daemon run` under a temporary /tmp root, then
samples cumulative CPU time, wakeups and physical footprint via the desktop-nsh
`process-usage` helper for a steady window. Never touches the daily core or state.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import signal
import subprocess
import tempfile
import time
from pathlib import Path

BENCH_DIR = Path(__file__).resolve().parent
PROCESS_USAGE_SOURCE = BENCH_DIR / "desktop-nsh" / "helpers" / "process-usage.c"


def ensure_process_usage(binary_dir: Path) -> Path:
    binary = binary_dir / "process-usage"
    if not binary.exists():
        subprocess.run(
            ["clang", "-O2", str(PROCESS_USAGE_SOURCE), "-o", str(binary)],
            check=True,
        )
    return binary


def sample_usage(binary: Path, pid: int) -> dict[str, int]:
    out = subprocess.check_output([str(binary), str(pid)], text=True).strip()
    parts = [int(value) for value in out.split()]
    return dict(
        pid=parts[0],
        user_ns=parts[1],
        system_ns=parts[2],
        interrupt_wakeups=parts[3],
        package_idle_wakeups=parts[4],
        physical_footprint=parts[5],
        resident=parts[6],
    )


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def run_scenario(
    label: str,
    sigo_bin: Path,
    usage_bin: Path,
    window_sec: int,
    warmup_sec: float,
) -> dict[str, object]:
    root = Path(tempfile.mkdtemp(prefix="sigo-1148-idle-", dir="/tmp"))
    os.chmod(root, 0o700)
    (root / "herdr-core").mkdir(mode=0o700)
    (root / "state").mkdir(mode=0o700)
    socket_path = root / "herdr-core" / "default.sock"
    env = {
        "HOME": str(root),
        "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        "XDG_RUNTIME_DIR": str(root),
        "XDG_CONFIG_HOME": str(root),
        "XDG_STATE_HOME": str(root),
        "XDG_DATA_HOME": str(root),
        "XDG_CACHE_HOME": str(root),
        "SIGO_STATE_DIR": str(root / "state"),
        "HC_SOCKET": str(socket_path),
        "SIGO_PORT": "0",
        "SIGO_RELAY_ORIGIN": "https://127.0.0.1:1",
    }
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
    core_pid = int(json.loads(status)["pid"])
    daemon = subprocess.Popen(
        [str(sigo_bin), "daemon", "run", "--json"],
        env=env,
        cwd=root,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        deadline = time.time() + 15
        while time.time() < deadline:
            if (root / "state" / "daemon.sock").exists() and daemon.poll() is None:
                break
            time.sleep(0.05)
        else:
            stderr = daemon.stderr.read() if daemon.stderr else ""
            raise RuntimeError(f"isolated Host daemon did not start: {stderr}")
        time.sleep(warmup_sec)
        before = sample_usage(usage_bin, daemon.pid)
        core_before = sample_usage(usage_bin, core_pid)
        time.sleep(window_sec)
        after = sample_usage(usage_bin, daemon.pid)
        core_after = sample_usage(usage_bin, core_pid)
        return {
            "label": label,
            "binary_sha256": sha256(sigo_bin),
            "window_sec": window_sec,
            "warmup_sec": warmup_sec,
            "daemon": {
                "cpu_ms_per_min": round(
                    (
                        after["user_ns"]
                        + after["system_ns"]
                        - before["user_ns"]
                        - before["system_ns"]
                    )
                    / 1e6
                    / window_sec
                    * 60,
                    2,
                ),
                "wakeups_per_min": round(
                    (
                        after["interrupt_wakeups"]
                        + after["package_idle_wakeups"]
                        - before["interrupt_wakeups"]
                        - before["package_idle_wakeups"]
                    )
                    / window_sec
                    * 60,
                    2,
                ),
                "wakeups_total": after["interrupt_wakeups"]
                + after["package_idle_wakeups"]
                - before["interrupt_wakeups"]
                - before["package_idle_wakeups"],
                "physical_footprint_mib": round(after["physical_footprint"] / 1024 / 1024, 2),
            },
            "core": {
                "cpu_ms_per_min": round(
                    (
                        core_after["user_ns"]
                        + core_after["system_ns"]
                        - core_before["user_ns"]
                        - core_before["system_ns"]
                    )
                    / 1e6
                    / window_sec
                    * 60,
                    2,
                ),
                "wakeups_per_min": round(
                    (
                        core_after["interrupt_wakeups"]
                        + core_after["package_idle_wakeups"]
                        - core_before["interrupt_wakeups"]
                        - core_before["package_idle_wakeups"]
                    )
                    / window_sec
                    * 60,
                    2,
                ),
            },
        }
    finally:
        if daemon.poll() is None:
            daemon.send_signal(signal.SIGTERM)
            try:
                daemon.wait(timeout=5)
            except subprocess.TimeoutExpired:
                daemon.kill()
                daemon.wait()
        subprocess.run(
            [hc, "server", "stop"],
            env=env,
            cwd=root,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
            check=False,
        )
        shutil.rmtree(root, ignore_errors=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--window-sec", type=int, default=30)
    parser.add_argument("--warmup-sec", type=float, default=3.0)
    args = parser.parse_args()
    binary_dir = Path(tempfile.mkdtemp(prefix="sigo-1148-usage-"))
    try:
        usage_bin = ensure_process_usage(binary_dir)
        results = [
            run_scenario("before", args.before, usage_bin, args.window_sec, args.warmup_sec),
            run_scenario("after", args.after, usage_bin, args.window_sec, args.warmup_sec),
        ]
        payload = {
            "scenario": "disconnected-idle-host-daemon-isolated-core",
            "results": results,
        }
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(payload, indent=2))
    finally:
        shutil.rmtree(binary_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
