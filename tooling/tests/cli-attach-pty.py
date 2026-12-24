"""Drive the compiled CLI with a real, independently sized PTY."""

import fcntl
import os
import pty
import selectors
import signal
import struct
import subprocess
import sys
import termios


def main():
    master, slave = pty.openpty()
    initial = termios.tcgetattr(slave)

    def resize(cols, rows):
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    resize(101, 31)
    args = sys.argv[1:]
    stderr_tty = args[:1] == ["--stderr-tty"]
    if stderr_tty:
        args = args[1:]
    structured = "--json" in args
    child = subprocess.Popen(args, stdin=slave, stdout=None if structured else slave,
                             stderr=slave if structured or stderr_tty else None)
    channels = selectors.DefaultSelector()
    channels.register(0, selectors.EVENT_READ)
    channels.register(master, selectors.EVENT_READ)
    commands = b""
    stopping = False

    def forward():
        os.write(2 if structured else 1, os.read(master, 65536))

    try:
        while child.poll() is None:
            for ready, _ in channels.select(0.05):
                if ready.fd == master:
                    forward()
                    continue
                data = os.read(0, 4096)
                if not data:
                    channels.unregister(0)
                    if not stopping:
                        child.terminate()
                        stopping = True
                    continue
                commands += data
                while b"\n" in commands:
                    line, commands = commands.split(b"\n", 1)
                    kind, *value = line.split()
                    if kind == b"input":
                        os.write(master, bytes.fromhex(value[0].decode()))
                    elif kind == b"resize":
                        resize(*map(int, value))
                        child.send_signal(signal.SIGWINCH)
                    elif kind == b"interrupt":
                        # The child has no controlling terminal, so the line discipline sends no SIGINT.
                        child.send_signal(signal.SIGINT)
                    elif kind == b"stop" and not stopping:
                        child.send_signal(signal.SIGTERM)
                        stopping = True
        for ready, _ in channels.select(0):
            if ready.fd == master:
                forward()
        if termios.tcgetattr(slave) != initial:
            print("CLI left its PTY in raw mode", file=sys.stderr)
            return 99
        return child.returncode
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()
        os.close(master)
        os.close(slave)


sys.exit(main())
