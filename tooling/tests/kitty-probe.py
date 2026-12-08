"""Kitty query probe for SIGO-353 acceptance: asks the terminal the same questions `kitten icat` asks before drawing.

Sends a kitty graphics support query (`a=q`, image id 31) and a window pixel-size query (CSI 14 t), collects every answer that
arrives within the window, and prints one line: `kitty-answers=<count> window=<width>x<height>` (`window=none` without an answer).
The count proves answers are neither lost (0) nor duplicated (2+); the window size comes from core, which answers it from the
holder's cell pixels (FACTS).

Usage: kitty-probe.py [seconds]
"""

import os
import re
import select
import sys
import termios
import time
import tty


def main():
    window = float(sys.argv[1]) if len(sys.argv) > 1 else 2.0
    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    tty.setraw(fd)
    received = b""
    try:
        os.write(1, b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[14t")
        deadline = time.monotonic() + window
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                break
            ready, _, _ = select.select([fd], [], [], left)
            if ready:
                received += os.read(fd, 4096)
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, saved)
    answers = received.count(b"\x1b_Gi=31;")
    size = re.search(rb"\x1b\[4;(\d+);(\d+)t", received)
    shown = f"{int(size.group(2))}x{int(size.group(1))}" if size else "none"
    print(f"kitty-answers={answers} window={shown}")


if __name__ == "__main__":
    main()
