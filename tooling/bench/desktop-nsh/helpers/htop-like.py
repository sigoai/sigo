#!/usr/bin/env python3
"""60 FPS ANSI + CJK partial-redraw workload for Gate 2 and Gate 7 benchmarks."""
import os
import random
import sys
import time

duration = float(sys.argv[1]) if len(sys.argv) > 1 else 60.0
try:
    size = os.get_terminal_size()
    rows, cols = max(size.lines, 16), max(size.columns, 40)
except OSError:
    rows, cols = 24, 80

w = sys.stdout.write
w("\x1b[?1049h\x1b[2J\x1b[?25l")
random.seed(1)
end = time.monotonic() + duration
frame = 0
try:
    while time.monotonic() < end:
        frame += 1
        w(
            f"\x1b[1;1H\x1b[1;37;44m htop-like  frame {frame:8d}  {time.strftime('%H:%M:%S')} "
            "中文 列 \x1b[0m\x1b[K"
        )
        bar_max = max(cols - 20, 10)
        for i in range(min(24, rows - 2)):
            pct = random.randint(0, 100)
            bar = "|" * (pct * bar_max // 100)
            color = 32 if pct < 50 else 33 if pct < 80 else 31
            w(
                f"\x1b[{i + 2};1H{i:3d}[\x1b[{color}m{bar}\x1b[0m\x1b[K"
                f"\x1b[{i + 2};{max(cols - 6, 10)}H{pct:3d}%]"
            )
        for i in range(26, rows):
            if random.random() < 0.3:
                w(
                    f"\x1b[{i};1H\x1b[36m{random.randint(1, 99999):6d}\x1b[0m user  "
                    f"{random.random() * 100:5.1f} {random.random() * 10:4.1f}  "
                    f"进程-{i:03d} /usr/bin/proc --arg {random.random():.6f}\x1b[K"
                )
        sys.stdout.flush()
        time.sleep(1.0 / 60.0)
finally:
    w("\x1b[?25h\x1b[?1049l")
    sys.stdout.flush()
