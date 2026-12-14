// Enforce the ADR-0072 stripped executable size budget (<= 15 MiB) and run cargo-bloat breakdown.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));
const MIB = 1024 * 1024;
const DEFAULT_BUDGET_BYTES = 15 * MIB;

let target;
let binaryPath;
let budgetBytes = DEFAULT_BUDGET_BYTES;
let requireBloat = process.env.CI !== undefined;

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--target") {
    target = args[++i];
  } else if (arg === "--binary") {
    binaryPath = resolve(args[++i]);
  } else if (arg === "--budget-mib") {
    budgetBytes = Math.round(Number(args[++i]) * MIB);
  } else if (arg === "--require-bloat") {
    requireBloat = true;
  } else if (!arg.startsWith("-")) {
    binaryPath = resolve(arg);
  } else {
    throw new Error(`Unknown option: ${arg}`);
  }
}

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
  `Sigo Rust release binary size: ${sizeMib.toFixed(2)} MiB (${sizeBytes} bytes) vs ${budgetMib.toFixed(2)} MiB budget — ${withinBudget ? "PASS" : "FAIL"}.`,
  `Binary: ${resolvedBinary}`,
];

const bloatProbe = spawnSync("cargo", ["bloat", "--version"], {
  cwd: workspaceRoot,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
});
if (bloatProbe.status === 0) {
  const bloatArgs = ["bloat", "--release", "--locked", "-p", "sigo", "--crates", "-n", "20"];
  if (target) bloatArgs.push("--target", target);
  const bloatOutput = execFileSync("cargo", bloatArgs, {
    cwd: workspaceRoot,
    encoding: "utf8",
  });
  lines.push("", "cargo bloat (--crates, top 20):", bloatOutput.trimEnd());
} else if (requireBloat) {
  throw new Error(
    "cargo-bloat is required in CI to enforce and report Rust binary size breakdown.",
  );
} else {
  lines.push(
    "cargo-bloat not installed locally (install with `cargo install cargo-bloat --locked`): skipped crate breakdown; size gate enforced directly.",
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
