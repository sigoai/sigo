"""Replay against a fresh local core using two real framed attach clients."""

import json
import os
import socket
import struct
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path

BASE = Path(__file__).resolve().parent
HEADER = struct.Struct("<IBI")
GRID = struct.Struct("<HH")
DATA, CREDIT, CLOSE, RESIZE = range(4)


class Viewer:
    def __init__(self, stack, path, terminal, size, **options):
        self.sock = stack.enter_context(socket.socket(socket.AF_UNIX))
        self.sock.settimeout(4)
        self.sock.connect(str(path))
        self.reader = stack.enter_context(self.sock.makefile("rb"))
        hello = self.request(1, "hello", dict(generation=1, framed=True))
        self.sock.sendall(hello + b"\n")
        self.hello = json.loads(self.reader.readline())["result"]
        attach = dict(terminal=terminal, cols=size[0], rows=size[1], **options)
        self.send(0, DATA, self.request(2, "terminal.attach", attach))
        channel, kind, reply = self.frame()
        assert (channel, kind) == (0, DATA), (channel, kind)
        result = json.loads(reply)["result"]
        self.channel = result["channel"]
        self.resize_notifications = result.get("resize_notifications", False)

    @staticmethod
    def request(seq, method, params):
        return json.dumps(dict(jsonrpc="2.0", id=seq, method=method, params=params)).encode()

    def send(self, channel, kind, data):
        self.sock.sendall(HEADER.pack(channel, kind, len(data)) + data)

    def frame(self):
        header = self.reader.read(HEADER.size)
        if len(header) != HEADER.size:
            raise EOFError("viewer 连接提前关闭")
        channel, kind, length = HEADER.unpack(header)
        data = self.reader.read(length)
        if len(data) != length:
            raise EOFError("viewer 帧不完整")
        return channel, kind, data

    def expect_paint(self, keys):
        marker = b"KEYS[" + keys.hex().encode() + b"]"
        data = bytearray()
        while marker not in data:
            channel, kind, payload = self.frame()
            assert channel == self.channel and kind in (DATA, RESIZE), (channel, kind)
            if kind == DATA:
                data.extend(payload)
                self.send(channel, CREDIT, struct.pack("<I", len(payload)))
            else:
                data.clear()

    def expect_grid(self, size):
        channel, kind, data = self.frame()
        assert (channel, kind, data) == (self.channel, RESIZE, GRID.pack(*size))

    def type(self, data):
        self.send(self.channel, DATA, data)

    def resize(self, size):
        self.send(self.channel, RESIZE, GRID.pack(*size))

    def disconnect(self):
        # Close only the transport directly, keeping the core, PTY, and the other viewer connection alive.
        self.reader.close()
        self.sock.close()


def sample(path):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(2)
        sock.connect(str(path))
        with sock.makefile("rb") as stream:
            return json.load(stream)


def check(path, step, size, keys, hold=0):
    deadline = time.monotonic() + 4
    stable_since = None
    state = None
    while time.monotonic() < deadline:
        try:
            state = sample(path)
        except (FileNotFoundError, ConnectionRefusedError):
            time.sleep(0.02)
            continue
        if state["grid"] == list(size) and state["keys"] == keys.hex():
            if stable_since is None:
                stable_since = time.monotonic()
            if time.monotonic() - stable_since >= hold:
                print(step, json.dumps(state), flush=True)
                return state["pid"]
        elif stable_since is not None:
            break
        time.sleep(0.02)
    raise AssertionError(f"{step}: expected {size}, {keys.hex()}, observed {state}")


def experiment(stack, core, monitor, terminal):
    def attach(size, **opts):
        return Viewer(stack, core, terminal, size, **opts)

    a = attach((96, 30))
    a.expect_paint(b"")
    a.type(b"A")
    a.expect_paint(b"A")
    pid = check(monitor, "A active", (96, 30), b"A")

    b = attach((40, 12), observe=True, resize_notifications=True)
    assert b.resize_notifications
    b.expect_grid((96, 30))
    b.expect_paint(b"A")
    b.type(b"X")
    b.resize((47, 13))
    check(monitor, "B observe DATA X + RESIZE 47x13", (96, 30), b"A", hold=0.4)
    a.resize((98, 31))
    b.expect_grid((98, 31))
    b.expect_paint(b"A")
    a.type(b"B")
    b.expect_paint(b"AB")
    check(monitor, "B observe live repaint + delta", (98, 31), b"AB")
    b.disconnect()

    b = attach((72, 22))
    b.expect_paint(b"AB")
    check(monitor, "B active attach", (72, 22), b"AB")
    a.type(b"C")
    b.expect_paint(b"ABC")
    check(monitor, "older A DATA C", (98, 31), b"ABC")
    b.type(b"D")
    a.expect_paint(b"ABCD")
    check(monitor, "B DATA D", (72, 22), b"ABCD")
    a.resize((107, 34))
    check(monitor, "older A RESIZE", (107, 34), b"ABCD")
    a.disconnect()
    check(monitor, "A transport closed", (72, 22), b"ABCD")
    b.type(b"E")
    b.expect_paint(b"ABCDE")
    a = attach((52, 16), resumed=True)
    a.expect_paint(b"ABCDE")
    check(monitor, "A resumed first paint", (72, 22), b"ABCDE", hold=0.4)
    a.type(b"F")
    b.expect_paint(b"ABCDEF")
    assert check(monitor, "resumed A DATA F", (52, 16), b"ABCDEF") == pid


def main():
    with tempfile.TemporaryDirectory(prefix="hb-", dir="/tmp") as name:
        root = Path(name)
        env = {"PATH": os.environ["PATH"], "HOME": name, "HC_SESSION": root.name}
        for key in ("RUNTIME_DIR", "CONFIG_HOME", "STATE_HOME", "DATA_HOME", "CACHE_HOME"):
            directory = root / key.lower()
            directory.mkdir(mode=0o700)
            env["XDG_" + key] = str(directory)
        core = root / "core.sock"
        env["HC_SOCKET"] = str(core)

        def hc(*args):
            return subprocess.check_output(["hc", *args], env=env, cwd=BASE, timeout=20,
                                           stdin=subprocess.DEVNULL, text=True).strip()

        print(hc("--version"), env["HC_SESSION"], flush=True)
        with ExitStack() as stack:
            hc("server", "start")
            stack.callback(hc, "server", "stop")
            monitor = root / "probe.sock"
            launch = json.loads(hc("run", "--bg", "--no-parent", "--no-notify", "--cwd",
                                   name, sys.executable, str(BASE / "probe.py"), str(monitor)))
            terminal = launch["address"]
            stack.callback(hc, "kill", terminal)
            experiment(stack, core, monitor, terminal)
        print("PASS · 两个 viewer 已关闭，测试 core 已停止", flush=True)


if __name__ == "__main__":
    main()
