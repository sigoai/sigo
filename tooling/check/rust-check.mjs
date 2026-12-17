// Root Rust quality gate (invoked by `pnpm rust:check`). Add a check by appending to CHECKS.
// `-p <crate>` limits the run to those crates; `pnpm check:affected` passes the affected ones.
// Missing tools fail the gate under CI or --strict. Local runs degrade only where LOCAL_FALLBACKS allows it (ADR-0080).
import { execFile, spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { inspectRustTools, WASM_TARGET } from "./rust-toolchain.mjs";

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));
const ci = process.env.CI !== undefined;

function parseArgs(argv) {
  const packages = [];
  let strict = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--") continue;
    if (arg === "--strict") {
      strict = true;
    } else if (arg === "-p" && argv[index + 1] && !argv[index + 1].startsWith("-")) {
      packages.push(argv[++index]);
    } else {
      console.error("Usage: pnpm rust:check [--strict] [-p <crate>]...");
      process.exit(2);
    }
  }
  return { packages, strict };
}

const { packages, strict: strictFlag } = parseArgs(process.argv.slice(2));
const strict = ci || strictFlag;
const scoped = packages.length > 0;
/** Crate selection for this run. Every crate-level check, including a script guard, spreads it into its args. */
const scope = scoped ? packages.flatMap((name) => ["-p", name]) : ["--workspace"];

/**
 * Each check runs `<command> <args>` in order; `command` defaults to cargo.
 * - `fallback` replaces the args when a local run lacks the tool.
 * - `crate` limits the check to runs that include that crate.
 * - `workspaceOnly` drops the check from a `-p` run.
 */
const CHECKS = [
  // Reads source text only, so it fails before anything compiles.
  { tool: "cargo", command: process.execPath, args: ["tooling/check/rust-invariants.mjs"] },
  { tool: "rustfmt", args: ["fmt", ...(scoped ? scope : ["--all"]), "--check"] },
  // Production code, including build scripts, must not panic.
  {
    tool: "clippy",
    args: ["clippy", "--locked", ...scope, "--lib", "--bins", "--", "-D", "warnings"],
  },
  // clippy.toml does not cover helpers outside `#[test]` functions (rust-lang/rust-clippy#13981).
  {
    tool: "clippy",
    args: [
      "clippy",
      "--locked",
      ...scope,
      "--tests",
      "--examples",
      "--",
      "-D",
      "warnings",
      ...["unwrap_used", "expect_used", "panic"].flatMap((lint) => ["-A", `clippy::${lint}`]),
    ],
  },
  {
    tool: "cargo-nextest",
    args: [
      "nextest",
      "run",
      "--locked",
      ...scope,
      // A single crate may have no tests; the whole workspace must have some.
      ...(scoped ? ["--no-tests=pass"] : []),
      ...(ci ? ["--profile", "ci"] : []),
    ],
    fallback: ["test", "--locked", ...scope],
  },
  // nextest does not run doctests.
  { tool: "cargo", args: ["test", "--doc", "--locked", ...scope] },
  {
    tool: WASM_TARGET,
    crate: "sigo-terminal-renderer",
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
  { tool: "cargo-deny", workspaceOnly: true, args: ["deny", "check"] },
  // --with-metadata resolves renamed library targets; ignores live in [workspace.metadata.cargo-machete].
  { tool: "cargo-machete", workspaceOnly: true, args: ["machete", "--with-metadata"] },
].filter(
  ({ crate, workspaceOnly }) =>
    !scoped || (!workspaceOnly && (crate === undefined || packages.includes(crate))),
);

/** Tools a local run may lack; every other required tool is a hard error. */
const LOCAL_FALLBACKS = {
  "cargo-nextest":
    "[WARNING] cargo-nextest not found: falling back to cargo test --locked, without process isolation or test groups.",
  "cargo-deny": "[SKIP] cargo-deny not found: advisories, licenses, and sources are NOT checked.",
  "cargo-machete": "[SKIP] cargo-machete not found: unused dependencies are NOT checked.",
};

const REQUIRED_TOOLS = [...new Set(["cargo", ...CHECKS.map(({ tool }) => tool)])];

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
for (const { tool, command = "cargo", args, fallback } of CHECKS) {
  const commandArgs = missingNames.has(tool) ? fallback : args;
  if (!commandArgs) continue;
  console.error(`$ ${command} ${commandArgs.join(" ")}`);
  const { status, error } = spawnSync(command, commandArgs, {
    cwd: workspaceRoot,
    stdio: "inherit",
  });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}
// Repeat after the check output so a degraded pass is not mistaken for a full one.
printDegraded();
