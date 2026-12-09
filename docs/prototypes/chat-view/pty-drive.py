#!/usr/bin/env python3
"""Run an interactive TUI (codex, claude) under a pseudo-terminal so a probe can type into it.

    python3 pty-drive.py <dir> -- <command> [args...]

Creates in <dir>:
  in   FIFO. Each line written to it is typed, then Enter is pressed a moment later (TUIs treat
       Enter inside a fast burst of keys as a pasted newline). A line starting with "!" is sent
       as-is after Python escape decoding, without Enter: "!\\x03" is Ctrl-C, "!\\x1b[B" is Down.
  out  Raw terminal output.
  pid  The child's process ID.
Exits when the child exits. Stdlib only; `script` is not usable for this here.
"""

import codecs
import fcntl
import os
import pty
import select
import struct
import sys
import termios
import time

ROWS, COLS = 40, 120
# Terminal queries TUIs block on at startup, and fixed answers from a plain VT220-like terminal.
# shortcut: a query split across two reads is missed; buffer the output if a TUI ever hangs.
REPLIES = [(b"\x1b[6n", b"\x1b[1;1R"), (b"\x1b[c", b"\x1b[?62;22c")]


def main():
    if len(sys.argv) < 4 or sys.argv[2] != "--":
        sys.exit("usage: pty-drive.py <dir> -- <command> [args...]")
    folder, cmd = sys.argv[1], sys.argv[3:]
    fifo = os.path.join(folder, "in")
    os.mkfifo(fifo)
    pid, fd = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
        os.environ["TERM"] = "xterm-256color"
        os.execvp(cmd[0], cmd)
    with open(os.path.join(folder, "pid"), "w") as f:
        f.write(str(pid))
    # O_RDWR keeps the FIFO open between writers, so a closed writer is not an EOF here.
    ctl = os.open(fifo, os.O_RDWR | os.O_NONBLOCK)
    pending = b""
    with open(os.path.join(folder, "out"), "ab", buffering=0) as out:
        while True:
            ready, _, _ = select.select([fd, ctl], [], [])
            if fd in ready:
                try:
                    data = os.read(fd, 65536)
                except OSError:  # EIO: the child closed the terminal
                    break
                if not data:
                    break
                out.write(data)
                for query, reply in REPLIES:
                    os.write(fd, reply * data.count(query))
            if ctl in ready:
                pending += os.read(ctl, 4096)
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    text = line.decode()
                    if text.startswith("!"):
                        os.write(fd, codecs.decode(text[1:], "unicode_escape").encode("latin-1"))
                    else:
                        os.write(fd, line)
                        time.sleep(0.8)
                        os.write(fd, b"\r")
    _, status = os.waitpid(pid, 0)
    sys.exit(os.waitstatus_to_exitcode(status))


if __name__ == "__main__":
    main()
