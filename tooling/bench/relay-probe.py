"""Echo single bytes in an isolated PTY and write verifiable bulk output."""

import os
import sys
import threading
import time
import tty

BLOCKS, BLOCK_BYTES, LOAD_SECONDS = map(int, sys.argv[2:])

lock = threading.Lock()
active = False
prepared = None
sequence = 0


def write(data):
    while data:
        data = data[os.write(1, data):]


def output(mode):
    global active
    start = time.monotonic()
    for index in range(BLOCKS):
        if mode == "L" and index % 16 == 0:
            time.sleep(max(0, start + index * LOAD_SECONDS / BLOCKS - time.monotonic()))
        record = f"@{mode}{index:05d}:".encode() + b"~" * (BLOCK_BYTES - 10) + b"\r\n"
        with lock:
            write(record)
    with lock:
        write(f"\r\n@END:{mode}:\r\n".encode())
        active = False


tty.setraw(0)
write(b"SIGO-BENCH-READY\r\n")
with open(sys.argv[1], "x"):
    pass
while key := os.read(0, 1):
    with lock:
        if key == b"e":
            sequence += 1
            phase = "L" if active else "I"
            write(f"\r\n@E{sequence:06d}:{phase}:e\r\n".encode())
        elif key in (b"b", b"l") and not active:
            prepared = key.decode().upper()
            write(f"\r\n@BEGIN:{prepared}:\r\n".encode())
        elif key == b"g" and prepared and not active:
            active = True
            threading.Thread(target=output, args=(prepared,), daemon=True).start()
            prepared = None
