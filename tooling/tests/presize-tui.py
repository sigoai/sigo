"""Fullscreen program for pre-sized acceptance (SIGO-299): lays out the screen according to PTY dimensions (colored border + bottom-right color block),
waits `delay_ms` after receiving SIGWINCH before redrawing the full screen (simulating TUI redraw delay). Writes PTY cols/rows and SIGWINCH count to the state file on each redraw.

Usage: presize-tui.py <state_file> <R> <G> <B> <delay_ms>
"""

import json
import os
import select
import signal
import sys
import time

state_path, red, green, blue, delay = sys.argv[1:]
color = f"\x1b[48;2;{red};{green};{blue}m"
delay_s = int(delay) / 1000
winches = 0
pending = False


def paint():
    cols, rows = os.get_terminal_size(0)
    out = ["\x1b[?25l\x1b[2J\x1b[H"]
    edge = color + " " * cols + "\x1b[0m"
    out.append("\x1b[1;1H" + edge)
    out.append(f"\x1b[{rows};1H" + edge)
    for row in range(2, rows):
        out.append(f"\x1b[{row};1H{color} \x1b[0m\x1b[{row};{cols}H{color} \x1b[0m")
    out.append(f"\x1b[3;3HPRESIZE {cols}x{rows}")
    for row in range(rows - 3, rows - 1):
        out.append(f"\x1b[{row};{cols - 9}H{color}{' ' * 8}\x1b[0m")
    os.write(1, "".join(out).encode())
    tmp = state_path + ".tmp"
    with open(tmp, "w") as handle:
        json.dump({"grid": [cols, rows], "winches": winches}, handle)
    os.replace(tmp, state_path)


def on_winch(_signal, _frame):
    global winches, pending
    winches += 1
    pending = True


signal.signal(signal.SIGWINCH, on_winch)
os.write(1, b"\x1b[?1049h")
paint()
while True:
    try:
        ready, _, _ = select.select([0], [], [], 0.02)
    except InterruptedError:
        ready = []
    if pending:
        pending = False
        time.sleep(delay_s)
        paint()
    if ready and not os.read(0, 4096):
        break
