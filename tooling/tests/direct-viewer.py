"""Launch a real hc attach in an isolated PTY and report the PTY status while connected."""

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
    output = bytearray()
    while b"KEYS[" not in output and time.monotonic() < deadline:
        if select.select([master], [], [], 0.1)[0]:
            output.extend(os.read(master, 65536))
    if b"KEYS[" not in output:
        raise RuntimeError("直连 CLI 未收到探针画面")
    os.write(master, b"C")
    while b"43]" not in output and time.monotonic() < deadline:
        if select.select([master], [], [], 0.1)[0]:
            output.extend(os.read(master, 65536))
    if b"43]" not in output:
        raise RuntimeError("直连 CLI 未收到输入后的画面")
    print("ready", flush=True)
    sys.stdin.read(1)
    os.write(master, b"\x1c")
finally:
    os.close(master)
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    os.waitpid(pid, 0)
