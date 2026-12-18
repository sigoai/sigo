#!/usr/bin/env bash
# PROTOTYPE (SIGO-1041): build a native static libghostty-vt plus Sigo's sigo_vt.zig adapter
# from the ghostty commit pinned for herdr-core (packages/terminal-vt/ghostty.json) with the
# wasm patch set (search, kitty graphics, output cwd). Output: prototypes/nsh-poc/target/ghostty-vt/
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
VT="$REPO/packages/terminal-vt"
COMMIT=$(node -p "require('$VT/ghostty.json').commit")
SHA=$(node -p "require('$VT/ghostty.json').sha256")
SRC_CACHE="$HOME/.cache/sigo/ghostty/$COMMIT-$SHA"
ZIG="$(ls -d "$HOME"/.cache/sigo/zig/zig-aarch64-macos-0.16.0-*/zig 2>/dev/null | head -1)"
[ -x "$ZIG" ] || ZIG=zig
[ -d "$SRC_CACHE" ] || node "$VT/scripts/ghostty.ts" --prepare-source
OUT="$HERE/target/ghostty-vt"
SRC="$OUT/src-tree"
rm -rf "$SRC"; mkdir -p "$OUT"
rsync -a --exclude .git --exclude zig-out --exclude .zig-cache "$SRC_CACHE/" "$SRC/"
for p in search-case-sensitive wasm-kitty-graphics wasm-output-cwd; do
  (cd "$SRC" && GIT_CEILING_DIRECTORIES="$OUT" git apply --no-index "$VT/patches/$p.patch")
done
sed 's/std.heap.wasm_allocator/std.heap.c_allocator/' "$VT/zig/sigo_vt.zig" > "$SRC/src/sigo_vt.zig"
python3 - "$SRC/src/lib_vt.zig" <<'PY'
import sys
p=sys.argv[1]; t=open(p).read()
hook='        @export(&c.alloc_free, .{ .name = "ghostty_free" });\n'
assert t.count(hook)==1, "hook not unique"
t=t.replace(hook, hook+'        _ = @import("sigo_vt.zig");\n')
open(p,'w').write(t)
PY
cd "$SRC"
unset ZIG_LOCAL_CACHE_DIR
GIT_CEILING_DIRECTORIES="$OUT" "$ZIG" build -Demit-lib-vt -Doptimize=ReleaseFast --prefix "$OUT/zig-out"
ls -la "$OUT/zig-out/lib"
echo "ghostty commit $COMMIT"
