// Rust quality gate for terminal-renderer (runs in `pnpm check`): cargo fmt --check, clippy for native and wasm32 targets (warnings denied),
// and cargo test (native: screen rows, colors, atlas, scenes). Skips with a message locally when cargo or wasm32 target is missing; fails on CI.
import { execFileSync } from "node:child_process";

import { WASM_TARGET, hasCargo, hasWasmTarget, workspaceRoot } from "./toolchain.ts";

function cargo(args: readonly string[]) {
  console.error(`$ cargo ${args.join(" ")}`);
  execFileSync("cargo", args, { cwd: workspaceRoot, stdio: "inherit" });
}

const ci = process.env.CI !== undefined;
if (!hasCargo()) {
  if (ci) throw new Error("CI requires cargo to check terminal-renderer.");
  console.error("cargo not found: skipping terminal-renderer Rust checks (fmt / clippy / test).");
  process.exit(0);
}

cargo(["fmt", "--all", "--check"]);
cargo([
  "clippy",
  "--locked",
  "-p",
  "sigo-terminal-renderer",
  "--all-targets",
  "--",
  "-D",
  "warnings",
]);
cargo(["test", "--locked", "-p", "sigo-terminal-renderer"]);
if (!hasWasmTarget()) {
  if (ci) throw new Error(`CI requires ${WASM_TARGET} to check terminal-renderer.`);
  console.error(`Missing ${WASM_TARGET} (rustup target add ${WASM_TARGET}): skipping wasm clippy.`);
  process.exit(0);
}
cargo([
  "clippy",
  "--locked",
  "-p",
  "sigo-terminal-renderer",
  "--target",
  WASM_TARGET,
  "--",
  "-D",
  "warnings",
]);
