"""Simulates herdr-app (SIGO-299 acceptance): runs `hc attach` in an isolated PTY, holding the terminal at the given cols and rows. One command per line on stdin:
`reclaim` makes hc attach resend its dimensions to core (like clicking a terminal in herdr-app to reclaim size); exits on EOF.
hc attach does not resend unchanged dimensions, so decrement rows by 1 and then restore it.

Usage: sized-viewer.py <hc> <address> <cols> <rows>
"""

import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

hc, address, cols, rows = sys.argv[1:]
pid, master = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", int(rows), int(cols), 0, 0))
    os.execl(hc, hc, "attach", address)

try:
    deadline = time.monotonic() + 5
    seen = 0
    while seen == 0 and time.monotonic() < deadline:
        if select.select([master], [], [], 0.1)[0]:
            seen += len(os.read(master, 65536))
    if seen == 0:
        raise RuntimeError("hc attach 没有输出")
    print("ready", flush=True)
    while True:
        ready, _, _ = select.select([master, sys.stdin], [], [], 0.5)
        if master in ready:
            try:
                os.read(master, 65536)
            except OSError:
                break
        if sys.stdin in ready:
            line = sys.stdin.readline()
            if not line:
                break
            if line.strip() == "reclaim":
                for height in (int(rows) - 1, int(rows)):
                    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", height, int(cols), 0, 0))
                    time.sleep(0.1)
                print("reclaimed", flush=True)
    os.write(master, b"\x1c")
finally:
    os.close(master)
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    os.waitpid(pid, 0)
