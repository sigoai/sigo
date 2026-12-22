#!/bin/sh
# C toolchain for `rust-check.mjs --linux`: runs the pinned Zig (SIGO_ZIG) as cc, c++ or ar for
# x86_64 glibc Linux. `cc`, `c++` and `ar` in this directory are symlinks to this script, because
# cc-rs and cmake accept only a bare program path.
set -eu
tool=$(basename "$0")
if [ "$tool" = ar ]; then
  exec "$SIGO_ZIG" ar "$@"
fi
# Zig takes its own target name; drop the Rust triple that cc-rs passes to Clang-like compilers.
count=$#
while [ "$count" -gt 0 ]; do
  argument=$1
  shift
  case "$argument" in
    --target=*) ;;
    *) set -- "$@" "$argument" ;;
  esac
  count=$((count - 1))
done
exec "$SIGO_ZIG" "$tool" -target x86_64-linux-gnu "$@"
