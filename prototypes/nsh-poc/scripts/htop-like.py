#!/usr/bin/env python3
# PROTOTYPE (SIGO-1041): htop-style partial redraw: alt screen, fixed header, 30 bar rows and a
# process table whose cells change every ~16 ms via cursor addressing (no full-screen repaint).
import os, random, sys, time
rows, cols = os.get_terminal_size().lines, os.get_terminal_size().columns
w = sys.stdout.write
w("\x1b[?1049h\x1b[2J\x1b[?25l")
random.seed(1)
end = time.time() + float(sys.argv[1] if len(sys.argv) > 1 else 60)
frame = 0
try:
    while time.time() < end:
        frame += 1
        w(f"\x1b[1;1H\x1b[1;37;44m htop-like  frame {frame:8d}  {time.strftime('%H:%M:%S')} 中文 列 \x1b[0m\x1b[K")
        for i in range(min(24, rows - 2)):
            pct = random.randint(0, 100)
            bar = "|" * (pct * (cols - 20) // 100)
            color = 32 if pct < 50 else 33 if pct < 80 else 31
            w(f"\x1b[{i + 2};1H{i:3d}[\x1b[{color}m{bar}\x1b[0m\x1b[K\x1b[{i + 2};{cols - 6}H{pct:3d}%]")
        for i in range(24 + 2, rows):
            if random.random() < 0.3:
                w(f"\x1b[{i};1H\x1b[36m{random.randint(1, 99999):6d}\x1b[0m user  {random.random() * 100:5.1f} {random.random() * 10:4.1f}  进程-{i:03d} /usr/bin/proc --arg {random.random():.6f}\x1b[K")
        sys.stdout.flush()
        time.sleep(1 / 60)
finally:
    w("\x1b[?25h\x1b[?1049l")
    sys.stdout.flush()
