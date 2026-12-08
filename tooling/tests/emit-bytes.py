"""Output helper for data-channel acceptance: sets PTY to raw (no \n -> \r\n output processing), waits for the trigger file,
then writes a deterministic byte stream (all 256 byte values, UTF-8, SGR escapes, ~200 KB) to `<payload>` first and then verbatim to stdout with markers.
The test uses `<payload>` as an independent source of core output to compare byte-for-byte against bytes received over the data channel.

Usage: emit-bytes.py <seed> <trigger> <payload>
"""

import os
import sys
import time
import tty


def main():
    seed, trigger, payload_path = int(sys.argv[1]), sys.argv[2], sys.argv[3]
    tty.setraw(0)
    os.write(1, b"ready\r\n")
    while not os.path.exists(trigger):
        time.sleep(0.02)
    payload = bytes(range(256)) * 4 + b"".join(
        f"seed{seed}-中文\x1b[3{seed % 8}m{i:05d}\x1b[0m\r\n".encode() for i in range(8000)
    )
    with open(payload_path, "wb") as file:
        file.write(payload)
    data = b"<<BEGIN>>" + payload + b"<<END>>"
    while data:
        data = data[os.write(1, data):]
    while True:
        time.sleep(60)


main()
