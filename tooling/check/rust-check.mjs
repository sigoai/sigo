// Root Rust quality gate (invoked by `pnpm rust:check`). Add a check by appending to CHECKS.
// `-p <crate>` limits the run to those crates; `pnpm check:affected` passes the affected ones.
// `--affected-base <ref>` prunes crates from git changes; `--plan-only --github-output` publishes the plan.
// `--macos` plans and runs the macOS job (ADR-0096 section 7); `--only <tool>,...` keeps the checks run by those tools.
// Missing tools fail the gate under CI or --strict. Local runs degrade only where LOCAL_FALLBACKS allows it (ADR-0080).
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { computeAffectedRustCrates, loadRustWorkspaceMetadata } from "./rust-affected.mjs";
import { inspectRustTools } from "./rust-toolchain.mjs";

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
  let macos = false;
  let only;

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
    } else if (arg === "--macos") {
      macos = true;
    } else if (arg === "--only" || arg.startsWith("--only=")) {
      const value = arg === "--only" ? argv[++i] : arg.slice("--only=".length);
      const tools = (value ?? "").split(",").map((tool) => tool.trim());
      if (tools.some((tool) => !tool || tool.startsWith("-"))) {
        throw new Error("--only requires a comma-separated list of check tools.");
      }
      only = [...(only ?? []), ...tools];
    } else if (arg === "-p") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) throw new Error("-p requires a crate name.");
      packages.push(next);
      i++;
    } else {
      throw new Error(`Unknown rust-check argument: ${arg}`);
    }
  }

  if (macos && packages.length > 0) {
    throw new Error("--macos selects its own crates and cannot be combined with -p.");
  }

  return {
    affectedBase,
    planOnly,
    githubOutput: writeGithubOutput ? githubOutput : undefined,
    packages,
    strict,
    macos,
    only,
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

function defaultLoadMacosCrates(root) {
  return execFileSync("cargo", ["xtask", "macos-crates"], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Adds the macOS job decision (ADR-0096 section 7): the macOS-specific crates the plan touches.
 * A full plan (main pushes, scheduled runs, forced PRs) checks every macOS-specific crate. The set
 * comes only from `cargo xtask macos-crates`, so a failure to compute it fails the job.
 */
export function resolveMacosPlan(
  plan,
  { workspaceRoot = DEFAULT_WORKSPACE_ROOT, loadMacosCrates = defaultLoadMacosCrates } = {},
) {
  if (plan.scope === "none") return { ...plan, macos: false, macosCrates: [] };
  const macosSet = loadMacosCrates(workspaceRoot);
  const macosCrates =
    plan.scope === "all" ? macosSet : macosSet.filter((crate) => plan.crates.includes(crate));
  return { ...plan, macos: macosCrates.length > 0, macosCrates };
}

export function formatGithubOutputs(plan) {
  return [
    `scope=${plan.scope}`,
    `crates=${plan.crates.join(",")}`,
    `cargo-packages=${plan.cargoPackages}`,
    `run-channel-interop=${plan.runChannelInterop}`,
    `run-worker-contract=${plan.runWorkerContract}`,
    ...(plan.macos === undefined
      ? []
      : [`macos=${plan.macos}`, `macos-crates=${plan.macosCrates.join(",")}`]),
  ].join("\n");
}

export function buildRustCheckCommands(
  plan,
  { ci = false, hasNextest = false, hasDeny = false, warn = () => {} } = {},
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

function buildChecks({ scoped, scope, packages, ci }) {
  return [
    // Dependency graph, manifest, NSH version and lock rules in seconds, before the heavy checks
    // (ADR-0096 section 4). It always checks the whole workspace.
    { tool: "cargo", args: ["xtask", "invariants"] },
    // Source-text rules not yet in the xtask; reads files only (removed by SIGO-1182).
    { tool: "cargo", command: process.execPath, args: ["tooling/check/rust-invariants.mjs"] },
    { tool: "rustfmt", args: ["fmt", ...(scoped ? scope : ["--all"]), "--check"] },
    // Production code, including build scripts, must not panic.
    {
      tool: "clippy",
      args: ["clippy", "--locked", ...scope, "--lib", "--bins", "--", "-D", "warnings"],
    },
    // clippy.toml does not cover helpers outside `#[test]` functions (rust-lang/rust-clippy#13981).
    // Tests may also spawn detached tasks and threads (clippy.toml disallowed-methods), index
    // directly (an out-of-bounds index fails the test), and test helpers and example peers may print
    // and exit.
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
        ...[
          "unwrap_used",
          "expect_used",
          "panic",
          "indexing_slicing",
          "disallowed_methods",
          "print_stdout",
          "print_stderr",
          "exit",
        ].flatMap((lint) => ["-A", `clippy::${lint}`]),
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
    // Rustdoc warnings beyond the [workspace.lints.rustdoc] deny set fail the gate too.
    {
      tool: "cargo",
      args: ["doc", "--no-deps", "--locked", ...scope],
      env: { RUSTDOCFLAGS: "-D warnings" },
    },
    { tool: "cargo-deny", workspaceOnly: true, args: ["deny", "check"] },
    // --with-metadata resolves renamed library targets; ignores live in [workspace.metadata.cargo-machete].
    { tool: "cargo-machete", workspaceOnly: true, args: ["machete", "--with-metadata"] },
  ].filter(
    ({ crate, workspaceOnly }) =>
      !scoped || (!workspaceOnly && (crate === undefined || packages.includes(crate))),
  );
}

/**
 * Keeps the checks run by the `--only` tools. An unknown tool, or a selection that leaves nothing to
 * run in this scope, is an error so a typo cannot turn the gate green.
 */
export function selectChecks(checks, only, knownTools) {
  if (only === undefined) return checks;
  const unknown = only.filter((tool) => !knownTools.includes(tool));
  if (unknown.length > 0) {
    throw new Error(
      `--only: unknown check tool ${unknown.join(", ")} (known: ${knownTools.join(", ")}).`,
    );
  }
  const selected = checks.filter(({ tool }) => only.includes(tool));
  if (selected.length === 0) {
    throw new Error(`--only ${only.join(",")} selects no check for this crate scope.`);
  }
  return selected;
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
      "Usage: pnpm rust:check [--strict] [-p <crate>... | --macos] [--only <tool>,...] [--affected-base <ref>] [--plan-only] [--github-output]",
    );
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }

  let packages = options.packages;
  const strict = ci || options.strict;

  if (options.affectedBase || options.planOnly || options.macos) {
    if (options.affectedBase && !probe("cargo", ["--version"])) {
      if (ci) throw new Error("CI requires cargo to run Rust quality gates.");
      console.error(
        "cargo not found: skipping Rust workspace checks (fmt / clippy / test / deny).",
      );
      process.exit(0);
    }
    let plan = options.affectedBase
      ? resolveRustCheckPlan({ workspaceRoot, affectedBase: options.affectedBase, ci })
      : fullWorkspacePlan();
    if (options.macos) plan = resolveMacosPlan(plan, { workspaceRoot });
    if (options.githubOutput) {
      appendFileSync(options.githubOutput, `${formatGithubOutputs(plan)}\n`);
    }
    if (options.planOnly) {
      process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
      return;
    }
    const since = options.affectedBase ? ` since ${options.affectedBase}` : "";
    if (options.macos) {
      if (!plan.macos) {
        console.error(`No affected macOS-specific Rust crates${since}; skipping the macOS checks.`);
        return;
      }
      console.error(`macOS Rust check: crates=[${plan.macosCrates.join(", ")}]`);
      packages = plan.macosCrates;
    } else if (plan.scope === "none") {
      console.error(`No affected Rust crates${since}; skipping Rust workspace checks.`);
      return;
    } else if (plan.scope === "partial") {
      console.error(
        `Scoped Rust check (${options.affectedBase}): crates=[${plan.crates.join(", ")}]`,
      );
      if (packages.length === 0) packages = plan.crates;
    }
  }

  const scoped = packages.length > 0;
  /** Crate selection for this run. Every crate-level check, including a script guard, spreads it into its args. */
  const scope = scoped ? packages.flatMap((name) => ["-p", name]) : ["--workspace"];
  let CHECKS;
  try {
    const knownTools = [
      ...new Set(buildChecks({ scoped: false, scope, packages, ci }).map(({ tool }) => tool)),
    ];
    CHECKS = selectChecks(buildChecks({ scoped, scope, packages, ci }), options.only, knownTools);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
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
  for (const { tool, command = "cargo", args, fallback, env } of CHECKS) {
    const commandArgs = missingNames.has(tool) ? fallback : args;
    if (!commandArgs) continue;
    const envPrefix = Object.entries(env ?? {}).map(([name, value]) => `${name}="${value}" `);
    console.error(`$ ${envPrefix.join("")}${command} ${commandArgs.join(" ")}`);
    const { status, error } = spawnSync(command, commandArgs, {
      cwd: workspaceRoot,
      env: { ...process.env, ...env },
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
