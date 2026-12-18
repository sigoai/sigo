// Enforce the ADR-0072 stripped executable size budget (<= 16 MiB) and run isolated
// `[profile.bloat]` cargo-bloat diagnostics on demand or on budget breach (ADR-0080).
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));
const MIB = 1024 * 1024;
const DEFAULT_BUDGET_BYTES = 16 * MIB;
const DEFAULT_BLOAT_PROFILE = "bloat";

export function parseRustSizeBudgetArgs(args) {
  let target;
  let binaryPath;
  let budgetBytes = DEFAULT_BUDGET_BYTES;
  let runBloat = false;
  let requireBloat = false;
  let profile = DEFAULT_BLOAT_PROFILE;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--target") {
      target = args[++i];
    } else if (arg === "--binary") {
      binaryPath = resolve(args[++i]);
    } else if (arg === "--budget-mib") {
      budgetBytes = Math.round(Number(args[++i]) * MIB);
    } else if (arg === "--bloat") {
      runBloat = true;
    } else if (arg === "--require-bloat") {
      requireBloat = true;
    } else if (arg === "--profile") {
      profile = args[++i];
    } else if (!arg.startsWith("-")) {
      binaryPath = resolve(arg);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { target, binaryPath, budgetBytes, runBloat, requireBloat, profile };
}

export function shouldRunCargoBloat({ withinBudget, runBloat, requireBloat }) {
  return !withinBudget || runBloat || requireBloat;
}

export function buildCargoBloatArgs({ target, profile = DEFAULT_BLOAT_PROFILE }) {
  const args = ["bloat", "--profile", profile, "--locked", "-p", "sigo", "--crates", "-n", "20"];
  if (target) args.push("--target", target);
  return args;
}

function readNativeSectionSummary(binaryPath) {
  if (process.platform === "linux") {
    const result = spawnSync("readelf", ["-SW", binaryPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.status === 0 && result.stdout.trim()) {
      return { heading: "readelf -SW:", output: result.stdout.trimEnd() };
    }
  } else if (process.platform === "darwin") {
    const result = spawnSync("size", ["-m", binaryPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.status === 0 && result.stdout.trim()) {
      return { heading: "size -m:", output: result.stdout.trimEnd() };
    }
  }
  return undefined;
}

function main() {
  const { target, binaryPath, budgetBytes, runBloat, requireBloat, profile } =
    parseRustSizeBudgetArgs(process.argv.slice(2));

  const resolvedBinary =
    binaryPath ??
    (target
      ? join(workspaceRoot, "target", target, "release", "sigo")
      : join(workspaceRoot, "target", "release", "sigo"));

  const sizeBytes = statSync(resolvedBinary).size;
  const sizeMib = sizeBytes / MIB;
  const budgetMib = budgetBytes / MIB;
  const withinBudget = sizeBytes <= budgetBytes;

  const lines = [
    `Sigo Rust release binary size: ${sizeMib.toFixed(2)} MiB (${sizeBytes} bytes) vs ${budgetMib.toFixed(2)} MiB budget - ${withinBudget ? "PASS" : "FAIL"}.`,
    `Binary: ${resolvedBinary}`,
  ];

  const sectionSummary = readNativeSectionSummary(resolvedBinary);
  if (sectionSummary) {
    lines.push("", sectionSummary.heading, sectionSummary.output);
  }

  if (shouldRunCargoBloat({ withinBudget, runBloat, requireBloat })) {
    const bloatProbe = spawnSync("cargo", ["bloat", "--version"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (bloatProbe.status === 0) {
      const bloatArgs = buildCargoBloatArgs({ target, profile });
      const bloatOutput = execFileSync("cargo", bloatArgs, {
        cwd: workspaceRoot,
        encoding: "utf8",
      });
      lines.push("", `cargo bloat (--profile ${profile} --crates, top 20):`, bloatOutput.trimEnd());
    } else if (requireBloat) {
      throw new Error(
        "cargo-bloat is required in CI to enforce and report Rust binary size breakdown.",
      );
    } else {
      lines.push(
        "cargo-bloat not installed locally (install with `cargo install cargo-bloat --locked`): skipped crate breakdown; size gate enforced directly.",
      );
    }
  } else {
    lines.push(
      "cargo-bloat skipped (within budget; pass --bloat to run the isolated [profile.bloat] crate breakdown).",
    );
  }

  const summary = `${lines.join("\n")}\n`;
  process.stdout.write(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`text\n${summary}\`\`\`\n`);
  }
  if (!withinBudget) {
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
