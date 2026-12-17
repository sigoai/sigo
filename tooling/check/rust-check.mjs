// Root Rust quality gate (invoked by `pnpm rust:check`):
// cargo fmt --check, workspace clippy (-D warnings), workspace tests (via cargo-nextest + doctests),
// wasm32 clippy for sigo-terminal-renderer, and cargo-deny checks.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));
const WASM_TARGET = "wasm32-unknown-unknown";
const ci = process.env.CI !== undefined;

function probe(command, args) {
  try {
    return execFileSync(command, args, {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

function runCargo(args) {
  console.error(`$ cargo ${args.join(" ")}`);
  execFileSync("cargo", args, { cwd: workspaceRoot, stdio: "inherit" });
}

if (!probe("cargo", ["--version"])) {
  if (ci) throw new Error("CI requires cargo to run Rust quality gates.");
  console.error("cargo not found: skipping Rust workspace checks (fmt / clippy / test / deny).");
  process.exit(0);
}

runCargo(["fmt", "--all", "--check"]);
runCargo(["clippy", "--locked", "--workspace", "--all-targets", "--", "-D", "warnings"]);

if (probe("cargo", ["nextest", "--version"])) {
  const nextestArgs = ["nextest", "run", "--locked", "--workspace"];
  if (ci) nextestArgs.push("--profile", "ci");
  runCargo(nextestArgs);
  runCargo(["test", "--doc", "--locked", "--workspace"]);
} else if (ci) {
  throw new Error(
    "CI requires cargo-nextest to run Rust workspace tests in parallel (install via taiki-e/install-action).",
  );
} else {
  console.error(
    "cargo-nextest not found (install with `cargo install cargo-nextest --locked`): falling back to cargo test.",
  );
  runCargo(["test", "--locked", "--workspace"]);
}

const sysroot = probe("rustc", ["--print", "sysroot"]);
const hasWasmTarget =
  sysroot !== undefined && existsSync(join(sysroot, "lib", "rustlib", WASM_TARGET));
if (hasWasmTarget) {
  runCargo([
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
} else if (ci) {
  throw new Error(`CI requires the ${WASM_TARGET} target to check sigo-terminal-renderer.`);
} else {
  console.error(`Missing ${WASM_TARGET} (rustup target add ${WASM_TARGET}): skipping wasm clippy.`);
}

if (probe("cargo", ["deny", "--version"])) {
  runCargo(["deny", "check"]);
} else if (ci) {
  throw new Error("CI requires cargo-deny to verify Rust advisories, licenses, and sources.");
} else {
  console.error(
    "cargo-deny not found (install with `cargo install cargo-deny --locked`): skipping cargo deny check.",
  );
}
