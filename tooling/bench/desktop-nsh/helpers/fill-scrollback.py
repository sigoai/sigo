#!/usr/bin/env python3
"""Fill terminal scrollback with 5,000 deterministic colorful CJK+ASCII lines for Gate 8d."""
import sys

lines = int(sys.argv[1]) if len(sys.argv) > 1 else 5000
w = sys.stdout.write
for i in range(lines):
    color = 31 + (i % 6)
    w(
        f"\x1b[{color}m{i:04d}\x1b[0m | ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 | "
        f"中文滚动性能测试行 {i:04d} | 日本語テスト | "
        + ("#" * 24)
        + "\r\n"
    )
w("\x1b[1;32mSCROLLBACK_READY\x1b[0m\r\n")
sys.stdout.flush()
