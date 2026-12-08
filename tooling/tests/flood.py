"""Background flood load: writes HISTORY lines of history first, then continuously outputs numbered lines at RATE bytes/s.

Usage: python3 flood.py <history_lines> <rate_bytes_per_sec> [bytes_written_log_file]. Used as background load for SIGO-174 warmup acceptance
and SIGO-183 100MB/s flood-echo acceptance; does not read input. At high rates (>= 4 MB/s), switches to repeatedly writing a pre-generated 64 KiB block of lines
(per-line formatting cannot keep up), so line numbers stop incrementing. When a log file is given, overwrites cumulative bytes written every 0.5s
(when the PTY cannot keep up, write blocks, so actual rate reflects that).
"""

import os
import sys
import time

FAST_RATE = 4 * 1024 * 1024


def main():
    history = int(sys.argv[1])
    rate = int(sys.argv[2])
    stats = sys.argv[3] if len(sys.argv) > 3 else None
    line = 0
    written = 0
    reported = time.monotonic()

    def chunk(count):
        nonlocal line
        rows = []
        for _ in range(count):
            line += 1
            rows.append(f"\x1b[3{line % 7 + 1}mflood {line:08d} " + "x" * 60 + "\x1b[0m\r\n")
        return "".join(rows).encode()

    def emit(data):
        nonlocal written, reported
        view = memoryview(data)
        while view:
            sent = os.write(1, view)
            view = view[sent:]
        written += len(data)
        now = time.monotonic()
        if stats and now - reported >= 0.5:
            reported = now
            with open(stats + ".tmp", "w") as out:
                out.write(str(written))
            os.replace(stats + ".tmp", stats)

    for start in range(0, history, 500):
        emit(chunk(min(500, history - start)))
    if rate <= 0:
        while True:
            time.sleep(3600)
    if rate >= FAST_RATE:
        block = chunk(64 * 1024 // len(chunk(1)))
        started = time.monotonic()
        sent = 0
        while True:
            if sent > (time.monotonic() - started) * rate:
                time.sleep(0.001)
                continue
            emit(block)
            sent += len(block)
    per_line = len(chunk(1))
    tick = 0.05
    budget = 0.0
    while True:
        time.sleep(tick)
        budget += rate * tick
        count = int(budget // per_line)
        if count:
            budget -= count * per_line
            emit(chunk(count))


if __name__ == "__main__":
    main()
