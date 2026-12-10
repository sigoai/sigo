// Unified diagnostic CLI wrapper for `pnpm lint` and `pnpm types:check` (SIGO-562).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  emitDiagnosticResult,
  executeDiagnosticSteps,
  resolveToolBin,
} from "./diagnostic-runner.mjs";
import { loadWorkspaceGraph } from "./workspace-graph.mjs";

const OXLINT_PASSTHROUGH_FLAGS = new Set([
  "-f",
  "--format",
  "--help",
  "-h",
  "-V",
  "--version",
  "--rules",
  "--print-config",
  "--debug",
]);

function stripLeadingSeparator(args) {
  return args[0] === "--" ? args.slice(1) : args;
}

function hasOxlintPassthrough(args) {
  return args.some((arg) => {
    if (OXLINT_PASSTHROUGH_FLAGS.has(arg)) return true;
    return arg.startsWith("--format=") || arg.startsWith("--debug=");
  });
}

function runRaw(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: process.env });
  return result.status ?? 1;
}

function runLint(cwd, rawArgs) {
  const args = stripLeadingSeparator(rawArgs);
  const oxlintBin = resolveToolBin(cwd, "oxlint");

  if (hasOxlintPassthrough(args)) {
    return runRaw(oxlintBin, args, cwd);
  }

  const lintArgs = ["--format", "unix", ...args];
  if (process.env.SIGO_CHECK_RAW === "1") {
    return runRaw(oxlintBin, lintArgs, cwd);
  }

  const result = executeDiagnosticSteps({
    name: "lint",
    cwd,
    steps: [{ name: "lint", command: oxlintBin, args: lintArgs }],
  });
  return emitDiagnosticResult(result, { name: "lint" });
}

function runTypesCheck(cwd, rawArgs) {
  const args = stripLeadingSeparator(rawArgs);
  const tscBin = resolveToolBin(cwd, "tsc");
  const turboBin = resolveToolBin(cwd, "turbo");
  const hasRootTsconfig = existsSync(path.join(cwd, "tsconfig.json"));
  const hasTurbo =
    existsSync(path.join(cwd, "turbo.json")) && existsSync(path.join(cwd, "pnpm-lock.yaml"));

  const steps = [];
  if (hasRootTsconfig) {
    steps.push({ name: "tsc", command: tscBin, args: ["--noEmit"] });
  }
  if (hasTurbo) {
    steps.push({ name: "types:check", command: turboBin, args: ["run", "types:check", ...args] });
  } else if (!hasRootTsconfig) {
    steps.push({ name: "tsc", command: tscBin, args: ["--noEmit", ...args] });
  }

  if (process.env.SIGO_CHECK_RAW === "1") {
    for (const step of steps) {
      const status = runRaw(step.command, step.args, cwd);
      if (status !== 0) return status;
    }
    return 0;
  }

  const result = executeDiagnosticSteps({
    name: "types:check",
    cwd,
    steps,
    packageDirs: loadWorkspaceGraph(cwd).dirByName,
  });
  return emitDiagnosticResult(result, { name: "types:check" });
}

export function runCheckCommand(argv, { cwd = process.cwd() } = {}) {
  const [command, ...rest] = argv;
  if (command === "lint") return runLint(cwd, rest);
  if (command === "types:check") return runTypesCheck(cwd, rest);
  process.stderr.write("Usage: node tooling/check/run-check.mjs <lint|types:check> [args...]\n");
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = runCheckCommand(process.argv.slice(2));
}
