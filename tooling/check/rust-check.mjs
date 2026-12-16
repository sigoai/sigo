// Root Rust quality gate (invoked by `pnpm rust:check`). Add a check by appending to CHECKS.
// Missing tools fail the gate under CI or --strict. Local runs degrade only where LOCAL_FALLBACKS allows it (ADR-0080).
import { execFile, spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { inspectRustTools, WASM_TARGET } from "./rust-toolchain.mjs";

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));
const ci = process.env.CI !== undefined;
const args = process.argv.slice(2).filter((arg) => arg !== "--");
if (args.some((arg) => arg !== "--strict")) {
  console.error("Usage: pnpm rust:check [--strict]");
  process.exit(2);
}
const strict = ci || args.includes("--strict");

/** Each check runs `cargo <args>` in order; `fallback` replaces the args when a local run lacks the tool. */
const CHECKS = [
  { tool: "rustfmt", args: ["fmt", "--all", "--check"] },
  {
    tool: "clippy",
    args: ["clippy", "--locked", "--workspace", "--all-targets", "--", "-D", "warnings"],
  },
  {
    tool: "cargo-nextest",
    args: ["nextest", "run", "--locked", "--workspace", ...(ci ? ["--profile", "ci"] : [])],
    fallback: ["test", "--locked", "--workspace"],
  },
  // nextest does not run doctests.
  { tool: "cargo", args: ["test", "--doc", "--locked", "--workspace"] },
  {
    tool: WASM_TARGET,
    args: [
      "clippy",
      "--locked",
      "-p",
      "sigo-terminal-renderer",
      "--target",
      WASM_TARGET,
      "--",
      "-D",
      "warnings",
    ],
  },
  { tool: "cargo-deny", args: ["deny", "check"] },
  // --with-metadata resolves renamed library targets; ignores live in [workspace.metadata.cargo-machete].
  { tool: "cargo-machete", args: ["machete", "--with-metadata"] },
];

/** Tools a local run may lack; every other required tool is a hard error. */
const LOCAL_FALLBACKS = {
  "cargo-nextest":
    "[WARNING] cargo-nextest not found: falling back to cargo test --locked, without process isolation or test groups.",
  "cargo-deny": "[SKIP] cargo-deny not found: advisories, licenses, and sources are NOT checked.",
  "cargo-machete": "[SKIP] cargo-machete not found: unused dependencies are NOT checked.",
};

const REQUIRED_TOOLS = [
  ...new Set(["cargo", ...CHECKS.map(({ tool }) => tool), ...Object.keys(LOCAL_FALLBACKS)]),
];

const execFileAsync = promisify(execFile);
const tools = await inspectRustTools(REQUIRED_TOOLS, {
  run: (command, commandArgs) => execFileAsync(command, commandArgs, { cwd: workspaceRoot }),
});
const missing = tools.filter(({ available }) => !available);
const fatal = missing.filter(({ name }) => strict || !Object.hasOwn(LOCAL_FALLBACKS, name));
if (fatal.length > 0) {
  console.error(`Missing required Rust tools${strict ? " (CI or --strict)" : ""}:`);
  for (const { name, remedy } of fatal) console.error(`  ${name}: ${remedy}`);
  process.exit(1);
}

function printDegraded() {
  for (const { name, remedy } of missing) {
    console.error(`\n${LOCAL_FALLBACKS[name]}\n  Install: ${remedy}\n`);
  }
}

printDegraded();
const missingNames = new Set(missing.map(({ name }) => name));
for (const { tool, args: checkArgs, fallback } of CHECKS) {
  const cargoArgs = missingNames.has(tool) ? fallback : checkArgs;
  if (!cargoArgs) continue;
  console.error(`$ cargo ${cargoArgs.join(" ")}`);
  const { status, error } = spawnSync("cargo", cargoArgs, {
    cwd: workspaceRoot,
    stdio: "inherit",
  });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}
// Repeat after the check output so a degraded pass is not mistaken for a full one.
printDegraded();
