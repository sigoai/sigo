// Root Rust quality gate (invoked by `pnpm rust:check`). Add a check by appending to CHECKS.
// `-p <crate>` limits the run to those crates; `pnpm check:affected` passes the affected ones.
// `--affected-base <ref>` prunes crates from git changes; `--plan-only --github-output` publishes the plan.
// `--macos` plans and runs the macOS job (ADR-0097 section 7); `--only <tool>,...` keeps the checks run by those tools.
// `--linux` lints the platform-specific crates for glibc Linux from another OS, as the CI `rust-lint` job sees them.
// Missing tools fail the gate under CI or --strict. Local runs degrade only where LOCAL_FALLBACKS allows it (ADR-0080).
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { delimiter, join } from "node:path";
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
  let linux = false;
  let only;
  let partition;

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
    } else if (arg === "--linux") {
      linux = true;
    } else if (arg === "--only" || arg.startsWith("--only=")) {
      const value = arg === "--only" ? argv[++i] : arg.slice("--only=".length);
      const tools = (value ?? "").split(",").map((tool) => tool.trim());
      if (tools.some((tool) => !tool || tool.startsWith("-"))) {
        throw new Error("--only requires a comma-separated list of check tools.");
      }
      only = [...(only ?? []), ...tools];
    } else if (arg === "--partition") {
      partition = argv[++i];
      if (!/^[1-9]\d*\/[1-9]\d*$/.test(partition ?? "")) {
        throw new Error("--partition requires <index>/<count>.");
      }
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

  if (linux && (macos || planOnly || only)) {
    throw new Error("--linux runs only the Linux clippy passes; combine it with -p or --strict.");
  }

  return {
    affectedBase,
    planOnly,
    githubOutput: writeGithubOutput ? githubOutput : undefined,
    packages,
    strict,
    macos,
    linux,
    only,
    partition,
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
 * Adds the macOS job decision (ADR-0097 section 7): the macOS-specific crates the plan touches.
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

/** Whether the plan needs the Rust toolchain at all: CI steps gate their setup on this one output. */
function hasRustWork(plan) {
  return plan.scope !== "none" || plan.runChannelInterop || plan.runWorkerContract;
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
    `work=${hasRustWork(plan)}`,
  ].join("\n");
}

/** Lints the test clippy pass allows; see the comment on that pass. */
const TEST_PASS_ALLOWS = [
  "too_many_lines",
  "unwrap_used",
  "expect_used",
  "panic",
  "unreachable",
  "indexing_slicing",
  "disallowed_methods",
  "print_stdout",
  "print_stderr",
  "exit",
].flatMap((lint) => ["-A", `clippy::${lint}`]);

/** Tag of checks run by this Node process: always available, so never probed through cargo. */
const NODE_TOOL = "node";

const WASM_TARGET = "wasm32-unknown-unknown";

const AUTOMATION_CLIPPY = ["clippy", "--locked", "-p", "sigo-native", "--features", "automation"];

function buildChecks({ scoped, scope, packages, ci, partition }) {
  return [
    // Dependency graph, manifest, lock and source rules in seconds, before the heavy checks
    // (ADR-0097 section 4). It always checks the whole workspace.
    { tool: "cargo", args: ["xtask", "invariants"] },
    // Rust and TypeScript domain codes match proto/sigo/rpc/v1/domain_codes.json; reads files only.
    {
      tool: NODE_TOOL,
      command: process.execPath,
      args: ["tooling/check/domain-codes.mjs", "--check"],
    },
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
        ...TEST_PASS_ALLOWS,
      ],
    },
    // sigo-native's test-only `automation` feature (ADR-0087 section 7) is off in the passes above;
    // lint it with both passes so the Desktop E2E build cannot rot (ADR-0097 section 5).
    {
      tool: "clippy",
      crate: "sigo-native",
      args: [...AUTOMATION_CLIPPY, "--lib", "--bins", "--", "-D", "warnings"],
    },
    {
      tool: "clippy",
      crate: "sigo-native",
      args: [
        ...AUTOMATION_CLIPPY,
        "--tests",
        "--examples",
        "--",
        "-D",
        "warnings",
        ...TEST_PASS_ALLOWS,
      ],
    },
    // The Web binding crate is empty on every other target (ADR-0098).
    {
      tool: "clippy",
      crate: "sigo-web-bindings",
      target: WASM_TARGET,
      args: [
        "clippy",
        "--locked",
        "--target",
        WASM_TARGET,
        "-p",
        "sigo-web-bindings",
        "--lib",
        "--",
        "-D",
        "warnings",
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
        // A slice deals the tests out in turn, so the slow ones of one crate spread over all runners.
        ...(partition ? ["--partition", `slice:${partition}`] : []),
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

const LINUX_TARGET = "x86_64-unknown-linux-gnu";
const LINUX_CROSS_DIR = fileURLToPath(new URL("linux-cross", import.meta.url));

/** The clippy passes of `buildChecks`, compiled for glibc Linux, the host of the CI `rust-lint` job. */
export function buildLinuxChecks(packages) {
  const scope = packages.flatMap((name) => ["-p", name]);
  return buildChecks({ scoped: true, scope, packages, ci: false })
    .filter(({ tool, target }) => tool === "clippy" && target === undefined)
    .map(({ args: [subcommand, ...rest] }) => ({
      args: [subcommand, "--target", LINUX_TARGET, ...rest],
    }));
}

function hasLinuxTarget() {
  const libdir = probe("rustc", ["--print", "target-libdir", "--target", LINUX_TARGET]);
  return libdir !== undefined && existsSync(libdir);
}

/** Cross-compiles the C dependencies with the Zig that already builds libghostty-vt. */
function linuxCrossEnv() {
  const zig = execFileSync(process.execPath, ["tooling/ghostty/ghostty.ts", "--prepare-zig"], {
    cwd: workspaceRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
  const suffix = LINUX_TARGET.replaceAll("-", "_");
  return {
    SIGO_ZIG: zig,
    [`CC_${suffix}`]: join(LINUX_CROSS_DIR, "cc"),
    [`CXX_${suffix}`]: join(LINUX_CROSS_DIR, "c++"),
    [`AR_${suffix}`]: join(LINUX_CROSS_DIR, "ar"),
  };
}

/**
 * Lints the platform-specific crates for Linux on another OS. Code behind `cfg(target_os = "macos")`
 * leaves items unused on Linux, and libc types differ, so the host passes cannot see those errors.
 */
function runLinuxChecks({ packages, strict }) {
  if (process.platform === "linux") {
    console.error("The host is Linux; the regular clippy passes already cover it.");
    return 0;
  }
  const platformCrates = defaultLoadMacosCrates(workspaceRoot);
  const crates =
    packages.length === 0
      ? platformCrates
      : platformCrates.filter((crate) => packages.includes(crate));
  if (crates.length === 0) {
    console.error("No platform-specific Rust crates in scope; skipping the Linux clippy passes.");
    return 0;
  }
  if (!hasLinuxTarget()) {
    console.error(
      `[SKIP] Rust target ${LINUX_TARGET} not found: Linux-only clippy errors are NOT checked.\n  Install: rustup target add ${LINUX_TARGET}`,
    );
    return strict ? 1 : 0;
  }
  return runChecks(buildLinuxChecks(crates), { baseEnv: linuxCrossEnv() });
}

/**
 * Runs each check in order and returns the first non-zero exit status, or 0. A check whose tool is
 * in `missing` runs its fallback, or nothing without one.
 */
function runChecks(checks, { missing = new Set(), baseEnv = {} } = {}) {
  for (const { tool, command = "cargo", args, fallback, env } of checks) {
    const commandArgs = missing.has(tool) ? fallback : args;
    if (!commandArgs) continue;
    const envPrefix = Object.entries(env ?? {}).map(([name, value]) => `${name}="${value}" `);
    console.error(`$ ${envPrefix.join("")}${command} ${commandArgs.join(" ")}`);
    const { status, error } = spawnSync(command, commandArgs, {
      cwd: workspaceRoot,
      env: { ...process.env, ...baseEnv, ...env },
      stdio: "inherit",
    });
    if (error) throw error;
    if (status !== 0) return status ?? 1;
  }
  return 0;
}

/** Tools a local run may lack; every other required tool is a hard error. */
const LOCAL_FALLBACKS = {
  "cargo-nextest":
    "[WARNING] cargo-nextest not found: falling back to cargo test --locked, without process isolation or test groups.",
  "cargo-deny": "[SKIP] cargo-deny not found: advisories, licenses, and sources are NOT checked.",
  "cargo-machete": "[SKIP] cargo-machete not found: unused dependencies are NOT checked.",
};

const NO_CORE =
  '[SKIP] hc not found: tests against a real herdr-core are NOT run.\n  Install: herdr-core (hc) on PATH, or export SIGO_TEST_HC="/path/to/hc"';

/** The tests look for `hc` in the same places, and fail by themselves where CI needs it. */
function findsCore(env) {
  if (env.SIGO_TEST_HC) return true;
  return (env.PATH ?? "").split(delimiter).some((folder) => existsSync(join(folder, "hc")));
}

async function main() {
  const ci = process.env.CI !== undefined;
  let options;
  try {
    options = parseAllArgs(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(
      "Usage: pnpm rust:check [--strict] [-p <crate>... | --macos] [--linux] [--only <tool>,...] [--partition <index>/<count>] [--affected-base <ref>] [--plan-only] [--github-output]",
    );
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }

  let packages = options.packages;
  const strict = ci || options.strict;

  if (options.linux) {
    process.exitCode = runLinuxChecks({ packages, strict });
    return;
  }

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
    CHECKS = selectChecks(
      buildChecks({ scoped, scope, packages, ci, partition: options.partition }),
      options.only,
      knownTools,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  const cargoTools = CHECKS.map(({ tool }) => tool).filter((tool) => tool !== NODE_TOOL);
  const REQUIRED_TOOLS = cargoTools.length > 0 ? [...new Set(["cargo", ...cargoTools])] : [];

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

  const lacksCore = !strict && cargoTools.includes("cargo-nextest") && !findsCore(process.env);
  const printDegraded = () => {
    if (lacksCore) console.error(`\n${NO_CORE}\n`);
    for (const { name, remedy } of missing) {
      console.error(`\n${LOCAL_FALLBACKS[name]}\n  Install: ${remedy}\n`);
    }
  };

  printDegraded();
  const status = runChecks(CHECKS, { missing: new Set(missing.map(({ name }) => name)) });
  if (status !== 0) process.exit(status);
  // Repeat after the check output so a degraded pass is not mistaken for a full one.
  printDegraded();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
