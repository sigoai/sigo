#!/usr/bin/env python3
"""Deterministic steady-state coding-agent terminal output workload for Gate 9.

Simulates an ordinary coding agent running in a pane: periodic spinner/status updates,
tool-call banners, unified diff hunks, and occasional CJK/UTF-8 comments at a steady
cadence (~4 Hz updates with realistic burst chunks). Uses a deterministic seed derived
from the agent index so NSH and Electron receive identical byte workloads.
"""
import random
import sys
import time

agent_id = int(sys.argv[1]) if len(sys.argv) > 1 else 0
duration = float(sys.argv[2]) if len(sys.argv) > 2 else 90.0
hz = float(sys.argv[3]) if len(sys.argv) > 3 else 4.0

rng = random.Random(1058 + agent_id * 97)
period = 1.0 / max(hz, 0.5)
spinners = ["|", "/", "-", "\\"]

TEMPLATES = [
    "\x1b[38;5;39m[agent-{id:02d}]\x1b[0m step={step:05d} reading crates/sigo-terminal-client/src/pane.rs\r\n",
    "\x1b[32m+  let elapsed_us = started.elapsed().as_micros() as u32;\x1b[0m // step {step:05d}\r\n",
    "\x1b[31m-  let elapsed_us = 0;\x1b[0m // replaced at step {step:05d}\r\n",
    "\x1b[33m[tool]\x1b[0m cargo test -p sigo-vt -- test_dirty_rows_{sub:02d} ... \x1b[32mok\x1b[0m ({ms}ms)\r\n",
    "\x1b[36m[note]\x1b[0m UTF-8 mixed output: 中文状态更新 agent-{id:02d} chunk={step:05d}\r\n",
]

end = time.monotonic() + duration
step = 0
w = sys.stdout.write
w(f"\x1b[1mSigo Gate 9 steady agent #{agent_id:02d}\x1b[0m\r\n")
sys.stdout.flush()

try:
    while time.monotonic() < end:
        t0 = time.monotonic()
        spin = spinners[step % len(spinners)]
        if step % 6 == 0:
            # Small burst resembling tool output or diff hunk.
            for k in range(3):
                tmpl = TEMPLATES[(step + k + agent_id) % len(TEMPLATES)]
                w(
                    tmpl.format(
                        id=agent_id,
                        step=step,
                        sub=(step + k) % 16,
                        ms=rng.randint(8, 95),
                    )
                )
        else:
            # Ordinary status tick + one streamed line.
            tmpl = TEMPLATES[(step + agent_id) % len(TEMPLATES)]
            w(
                f"\x1b[2K\r\x1b[90m{spin} working agent-{agent_id:02d} tick={step:05d}\x1b[0m\r\n"
            )
            w(
                tmpl.format(
                    id=agent_id,
                    step=step,
                    sub=step % 16,
                    ms=rng.randint(12, 120),
                )
            )
        sys.stdout.flush()
        step += 1
        rem = period - (time.monotonic() - t0)
        if rem > 0.001:
            time.sleep(rem)
except KeyboardInterrupt:
    pass
