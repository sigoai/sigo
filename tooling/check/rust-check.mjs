// Root Rust quality gate (invoked by `pnpm rust:check`). Add a check by appending to CHECKS.
// `-p <crate>` limits the run to those crates; `pnpm check:affected` passes the affected ones.
// `--affected-base <ref>` prunes crates from git changes; `--plan-only --github-output` publishes the plan.
// Missing tools fail the gate under CI or --strict. Local runs degrade only where LOCAL_FALLBACKS allows it (ADR-0080).
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  computeAffectedRustCrates,
  loadRustWorkspaceMetadata,
  WASM_RENDERER_CRATE,
} from "./rust-affected.mjs";
import { inspectRustTools, WASM_TARGET } from "./rust-toolchain.mjs";


const DEFAULT_WORKSPACE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CHANNEL_CRATE = "sigo-channel";
const SERVICE_CLIENT_CRATE = "sigo-service-client";
const CHANNEL_INTEROP_SCRIPT = "tooling/check/channel-interop.mjs";
const workspaceRoot = DEFAULT_WORKSPACE_ROOT;

function probe(command, args, root = DEFAULT_WORKSPACE_ROOT) {
  try {
    return execFileSync(command, args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

function parseAllArgs(argv = [], env = {}) {
  let affectedBase = env.SIGO_RUST_AFFECTED_BASE?.trim() || undefined;
  let planOnly = false;
  let githubOutput = env.GITHUB_OUTPUT?.trim() || undefined;
  let writeGithubOutput = false;
  const packages = [];
  let strict = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--strict") {
      strict = true;
    } else if (arg === "--affected-base") {
      const value = argv[++i]?.trim();
      if (!value) throw new Error("--affected-base requires a git ref argument.");
      affectedBase = value;
    } else if (arg.startsWith("--affected-base=")) {
      const value = arg.slice("--affected-base=".length).trim();
      if (!value) throw new Error("--affected-base requires a git ref argument.");
      affectedBase = value;
    } else if (arg === "--plan-only") {
      planOnly = true;
    } else if (arg === "--github-output") {
      writeGithubOutput = true;
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        githubOutput = next.trim();
        i++;
      }
    } else if (arg.startsWith("--github-output=")) {
      writeGithubOutput = true;
      githubOutput = arg.slice("--github-output=".length).trim();
    } else if (arg === "-p") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) throw new Error("-p requires a crate name.");
      packages.push(next);
      i++;
    } else {
      throw new Error(`Unknown rust-check argument: ${arg}`);
    }
  }

  return {
    affectedBase,
    planOnly,
    githubOutput: writeGithubOutput ? githubOutput : undefined,
    packages,
    strict,
  };
}

export function parseRustCheckArgs(argv = [], env = {}) {
  const parsed = parseAllArgs(argv, env);
  return {
    affectedBase: parsed.affectedBase,
    planOnly: parsed.planOnly,
    githubOutput: parsed.githubOutput,
  };
}

function defaultGetChangedFiles(workspaceRoot, baseRef, { ci }) {
  const diffOutput = execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", baseRef, "--"],
    {
      cwd: workspaceRoot,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const files = new Set(
    diffOutput
      .split("\0")
      .filter(Boolean)
      .map((file) => file.replaceAll("\\", "/")),
  );
  if (!ci) {
    const untrackedOutput = execFileSync(
      "git",
      ["ls-files", "--others", "--exclude-standard", "-z"],
      {
        cwd: workspaceRoot,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    for (const file of untrackedOutput.split("\0")) {
      if (file) files.add(file.replaceAll("\\", "/"));
    }
  }
  return [...files].sort((a, b) => a.localeCompare(b));
}

function fullWorkspacePlan(reasons = []) {
  return {
    scope: "all",
    crates: [],
    includesWasmRenderer: true,
    reasons,
    cargoPackages: "workspace",
    runChannelInterop: true,
    runWorkerContract: true,
  };
}

export function resolveRustCheckPlan({
  workspaceRoot = DEFAULT_WORKSPACE_ROOT,
  affectedBase,
  ci = false,
  changedFiles,
  metadata,
  getChangedFiles = defaultGetChangedFiles,
  loadMetadata = loadRustWorkspaceMetadata,
  warn = (message) => console.error(message),
} = {}) {
  if (!affectedBase) {
    return fullWorkspacePlan();
  }

  let files;
  try {
    files = changedFiles ?? getChangedFiles(workspaceRoot, affectedBase, { ci });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warn(
      `rust-check: unable to diff against ${affectedBase} (${message}); running full workspace.`,
    );
    return fullWorkspacePlan([`Diff against ${affectedBase} unavailable`]);
  }

  let workspaceMetadata;
  try {
    workspaceMetadata = metadata ?? loadMetadata(workspaceRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warn(`rust-check: unable to load Cargo metadata (${message}); running full workspace.`);
    return fullWorkspacePlan([`Cargo metadata unavailable: ${message}`]);
  }

  const affected = computeAffectedRustCrates({
    changedFiles: files,
    metadata: workspaceMetadata,
    workspaceRoot,
  });

  if (affected.scope === "all") {
    return {
      ...affected,
      cargoPackages: "workspace",
      runChannelInterop: true,
      runWorkerContract: true,
    };
  }

  const normalizedFiles = files.map((file) => file.replaceAll("\\", "/").replace(/^\.\//, ""));
  const interopHarnessChanged = normalizedFiles.includes(CHANNEL_INTEROP_SCRIPT);

  if (affected.scope === "none") {
    return {
      ...affected,
      cargoPackages: "",
      runChannelInterop: interopHarnessChanged,
      runWorkerContract: false,
    };
  }

  return {
    ...affected,
    cargoPackages: affected.crates.join(","),
    runChannelInterop: affected.crates.includes(CHANNEL_CRATE) || interopHarnessChanged,
    runWorkerContract: affected.crates.includes(SERVICE_CLIENT_CRATE),
  };
}

export function formatGithubOutputs(plan) {
  return [
    `scope=${plan.scope}`,
    `crates=${plan.crates.join(",")}`,
    `cargo-packages=${plan.cargoPackages}`,
    `run-channel-interop=${plan.runChannelInterop}`,
    `run-worker-contract=${plan.runWorkerContract}`,
  ].join("\n");
}

export function buildRustCheckCommands(
  plan,
  { ci = false, hasNextest = false, hasWasmTarget = false, hasDeny = false, warn = () => {} } = {},
) {
  if (plan.scope === "none") {
    return [];
  }

  const isPartial = plan.scope === "partial";
  const scopeArgs = isPartial ? plan.crates.flatMap((crate) => ["-p", crate]) : ["--workspace"];

  const commands = [];

  commands.push({
    name: "fmt",
    args: isPartial ? ["fmt", ...scopeArgs, "--check"] : ["fmt", "--all", "--check"],
  });

  commands.push({
    name: "clippy",
    args: ["clippy", "--locked", ...scopeArgs, "--all-targets", "--", "-D", "warnings"],
  });

  if (hasNextest) {
    const nextestArgs = ["nextest", "run", "--locked", ...scopeArgs];
    if (ci) nextestArgs.push("--profile", "ci");
    commands.push({ name: "nextest", args: nextestArgs });
    commands.push({ name: "doctest", args: ["test", "--doc", "--locked", ...scopeArgs] });
  } else if (ci) {
    throw new Error(
      "CI requires cargo-nextest to run Rust workspace tests in parallel (install via taiki-e/install-action).",
    );
  } else {
    warn(
      "cargo-nextest not found (install with `cargo install cargo-nextest --locked`): falling back to cargo test.",
    );
    commands.push({ name: "test", args: ["test", "--locked", ...scopeArgs] });
  }

  if (plan.includesWasmRenderer) {
    if (hasWasmTarget) {
      commands.push({
        name: "clippy-wasm",
        args: [
          "clippy",
          "--locked",
          "-p",
          WASM_RENDERER_CRATE,
          "--target",
          WASM_TARGET,
          "--",
          "-D",
          "warnings",
        ],
      });
    } else if (ci) {
      throw new Error(`CI requires the ${WASM_TARGET} target to check ${WASM_RENDERER_CRATE}.`);
    } else {
      warn(`Missing ${WASM_TARGET} (rustup target add ${WASM_TARGET}): skipping wasm clippy.`);
    }
  }

  if (hasDeny) {
    commands.push({ name: "deny", args: ["deny", "check"] });
  } else if (ci) {
    throw new Error("CI requires cargo-deny to verify Rust advisories, licenses, and sources.");
  } else {
    warn(
      "cargo-deny not found (install with `cargo install cargo-deny --locked`): skipping cargo deny check.",
    );
  }

  return commands;
}

function runCargo(args, workspaceRoot = DEFAULT_WORKSPACE_ROOT) {
  console.error(`$ cargo ${args.join(" ")}`);
  execFileSync("cargo", args, { cwd: workspaceRoot, stdio: "inherit" });
}



function buildChecks({ scoped, scope, packages, ci }) {
  return [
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
}

/** Tools a local run may lack; every other required tool is a hard error. */
const LOCAL_FALLBACKS = {
  "cargo-nextest":
    "[WARNING] cargo-nextest not found: falling back to cargo test --locked, without process isolation or test groups.",
  "cargo-deny": "[SKIP] cargo-deny not found: advisories, licenses, and sources are NOT checked.",
  "cargo-machete": "[SKIP] cargo-machete not found: unused dependencies are NOT checked.",
};

async function main() {
  const ci = process.env.CI !== undefined;
  let options;
  try {
    options = parseAllArgs(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(
      "Usage: pnpm rust:check [--strict] [-p <crate>]... [--affected-base <ref>] [--plan-only] [--github-output]",
    );
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }

  let packages = options.packages;
  const strict = ci || options.strict;

  if (options.affectedBase) {
    if (!probe("cargo", ["--version"])) {
      if (ci) throw new Error("CI requires cargo to run Rust quality gates.");
      console.error("cargo not found: skipping Rust workspace checks (fmt / clippy / test / deny).");
      process.exit(0);
    }
    const plan = resolveRustCheckPlan({
      workspaceRoot,
      affectedBase: options.affectedBase,
      ci,
    });
    if (options.githubOutput) {
      appendFileSync(options.githubOutput, `${formatGithubOutputs(plan)}\n`);
    }
    if (options.planOnly) {
      process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
      return;
    }
    if (plan.scope === "none") {
      console.error(
        `No affected Rust crates since ${options.affectedBase}; skipping Rust workspace checks.`,
      );
      return;
    }
    if (plan.scope === "partial") {
      console.error(
        `Scoped Rust check (${options.affectedBase}): crates=[${plan.crates.join(", ")}] wasm=${plan.includesWasmRenderer}`,
      );
      if (packages.length === 0) packages = plan.crates;
    }
  } else if (options.planOnly) {
    const plan = fullWorkspacePlan();
    if (options.githubOutput) {
      appendFileSync(options.githubOutput, `${formatGithubOutputs(plan)}\n`);
    }
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    return;
  }

  const scoped = packages.length > 0;
  /** Crate selection for this run. Every crate-level check, including a script guard, spreads it into its args. */
  const scope = scoped ? packages.flatMap((name) => ["-p", name]) : ["--workspace"];
  const CHECKS = buildChecks({ scoped, scope, packages, ci });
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

  const printDegraded = () => {
    for (const { name, remedy } of missing) {
      console.error(`\n${LOCAL_FALLBACKS[name]}\n  Install: ${remedy}\n`);
    }
  };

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
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
