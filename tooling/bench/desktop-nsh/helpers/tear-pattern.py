#!/usr/bin/env python3
"""Deterministic high-contrast moving vertical bar for Gate 8 tearing detection.

Draws a bright white vertical bar (4 columns wide) on a solid black background,
stepping horizontally across the terminal at ~240 updates/sec wrapped in DEC 2026
synchronized output so any horizontal shear indicates display/presentation tearing.
"""
import os
import sys
import time

duration = float(sys.argv[1]) if len(sys.argv) > 1 else 15.0
fps_target = float(sys.argv[2]) if len(sys.argv) > 2 else 240.0
period = 1.0 / max(fps_target, 1.0)

try:
    size = os.get_terminal_size()
    cols, rows = max(size.columns, 40), max(size.lines, 16)
except OSError:
    cols, rows = 80, 24

bar_w = 4
sys.stdout.write("\x1b[?25l\x1b[48;2;0;0;0m\x1b[2J")
sys.stdout.flush()

end = time.monotonic() + duration
step = 0
try:
    while time.monotonic() < end:
        t0 = time.monotonic()
        if step % 60 == 0:
            try:
                s = os.get_terminal_size()
                if s.columns >= 40 and s.lines >= 16:
                    cols, rows = s.columns, s.lines
            except OSError:
                pass
        span = max(cols - bar_w - 2, 1)
        x = 1 + (step * 3) % span
        left = " " * x
        bar = "\x1b[48;2;255;255;255m" + (" " * bar_w) + "\x1b[48;2;0;0;0m"
        right = " " * max(cols - x - bar_w, 0)
        line = left + bar + right
        buf = ["\x1b[?2026h\x1b[H\x1b[48;2;0;0;0m"]
        buf.append("\r\n".join([line] * rows))
        buf.append("\x1b[?2026l")
        sys.stdout.write("".join(buf))
        sys.stdout.flush()
        step += 1
        rem = period - (time.monotonic() - t0)
        if rem > 0.0005:
            time.sleep(rem)
finally:
    sys.stdout.write("\x1b[0m\x1b[?25h\x1b[2J\x1b[H")
    sys.stdout.flush()
