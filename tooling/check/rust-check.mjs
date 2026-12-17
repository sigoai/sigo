// Root Rust quality gate (invoked by `pnpm rust:check`):
// cargo fmt --check, clippy (-D warnings), tests (via cargo-nextest + doctests),
// wasm32 clippy for sigo-terminal-renderer, and cargo-deny checks.
// Supports optional affected-crate pruning via SIGO_RUST_AFFECTED_BASE or --affected-base <ref>.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  computeAffectedRustCrates,
  loadRustWorkspaceMetadata,
  WASM_RENDERER_CRATE,
} from "./rust-affected.mjs";

const DEFAULT_WORKSPACE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WASM_TARGET = "wasm32-unknown-unknown";
const CHANNEL_CRATE = "sigo-channel";
const SERVICE_CLIENT_CRATE = "sigo-service-client";
const CHANNEL_INTEROP_SCRIPT = "tooling/check/channel-interop.mjs";

function probe(command, args, workspaceRoot = DEFAULT_WORKSPACE_ROOT) {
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

export function parseRustCheckArgs(argv = [], env = {}) {
  let affectedBase = env.SIGO_RUST_AFFECTED_BASE?.trim() || undefined;
  let planOnly = false;
  let githubOutput = env.GITHUB_OUTPUT?.trim() || undefined;
  let writeGithubOutput = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--affected-base") {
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
    } else {
      throw new Error(`Unknown rust-check argument: ${arg}`);
    }
  }

  return {
    affectedBase,
    planOnly,
    githubOutput: writeGithubOutput ? githubOutput : undefined,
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

function main() {
  const ci = process.env.CI !== undefined;
  const options = parseRustCheckArgs(process.argv.slice(2), process.env);

  if (!probe("cargo", ["--version"])) {
    if (ci) throw new Error("CI requires cargo to run Rust quality gates.");
    console.error("cargo not found: skipping Rust workspace checks (fmt / clippy / test / deny).");
    process.exit(0);
  }

  const plan = resolveRustCheckPlan({
    workspaceRoot: DEFAULT_WORKSPACE_ROOT,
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
  }

  const sysroot = probe("rustc", ["--print", "sysroot"]);
  const hasWasmTarget =
    sysroot !== undefined && existsSync(join(sysroot, "lib", "rustlib", WASM_TARGET));
  const commands = buildRustCheckCommands(plan, {
    ci,
    hasNextest: probe("cargo", ["nextest", "--version"]) !== undefined,
    hasWasmTarget,
    hasDeny: probe("cargo", ["deny", "--version"]) !== undefined,
    warn: (message) => console.error(message),
  });

  for (const command of commands) {
    runCargo(command.args);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
