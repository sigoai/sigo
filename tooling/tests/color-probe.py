"""Color query probe: what Codex asks the terminal about its colors.

Enables mode 2031 (color-scheme change reports), asks for the default background (OSC 11), and asks again after every
`CSI ? 997 ; 1|2 n` push. Prints `color-bg=<rgb>` per answer and `color-push=<1 dark|2 light>` per push as they arrive, and
exits after the second background answer or when the window ends. Core answers both from the holder's reported colors.

Usage: color-probe.py [seconds]
"""

import os
import re
import select
import sys
import termios
import time
import tty


def main():
    window = float(sys.argv[1]) if len(sys.argv) > 1 else 10.0
    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    tty.setraw(fd)
    answers = 0
    pending = b""
    try:
        os.write(1, b"\x1b[?2031h\x1b]11;?\x07")
        deadline = time.monotonic() + window
        while answers < 2:
            left = deadline - time.monotonic()
            if left <= 0:
                break
            ready, _, _ = select.select([fd], [], [], left)
            if not ready:
                continue
            pending += os.read(fd, 4096)
            end = 0
            for match in re.finditer(rb"\x1b\]11;(rgb:[0-9a-f/]+)(?:\x07|\x1b\\)|\x1b\[\?997;(\d)n", pending):
                end = match.end()
                if match.group(1):
                    answers += 1
                    os.write(1, b"color-bg=" + match.group(1) + b"\r\n")
                else:
                    os.write(1, b"color-push=" + match.group(2) + b"\r\n\x1b]11;?\x07")
            # Keep only a sequence still arriving.
            rest = pending[end:]
            pending = rest[rest.rfind(b"\x1b") :] if b"\x1b" in rest else b""
    finally:
        os.write(1, b"\x1b[?2031l")
        termios.tcsetattr(fd, termios.TCSADRAIN, saved)


if __name__ == "__main__":
    main()
