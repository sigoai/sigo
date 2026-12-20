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

/** Diagnostic steps for `pnpm lint`; `pnpm check` runs the same steps inside its own runner. */
export function lintSteps(cwd, args = []) {
  return [
    {
      name: "lint",
      command: resolveToolBin(cwd, "oxlint"),
      args: ["--format", "unix", ...args],
    },
  ];
}

function runLint(cwd, rawArgs) {
  const args = stripLeadingSeparator(rawArgs);
  if (hasOxlintPassthrough(args)) {
    return runRaw(resolveToolBin(cwd, "oxlint"), args, cwd);
  }
  const result = executeDiagnosticSteps({ name: "lint", cwd, steps: lintSteps(cwd, args) });
  return emitDiagnosticResult(result, { name: "lint" });
}

/** Diagnostic steps for `pnpm types:check`; `pnpm check` runs the same steps inside its own runner. */
export function typesCheckSteps(cwd, args = []) {
  const tscBin = resolveToolBin(cwd, "tsc");
  const hasRootTsconfig = existsSync(path.join(cwd, "tsconfig.json"));
  const hasTurbo =
    existsSync(path.join(cwd, "turbo.json")) && existsSync(path.join(cwd, "pnpm-lock.yaml"));

  const steps = [];
  if (hasRootTsconfig) {
    steps.push({ name: "tsc", command: tscBin, args: ["--noEmit"] });
  }
  if (hasTurbo) {
    steps.push({
      name: "types:check",
      command: resolveToolBin(cwd, "turbo"),
      args: ["run", "types:check", ...args],
    });
  } else if (!hasRootTsconfig) {
    steps.push({ name: "tsc", command: tscBin, args: ["--noEmit", ...args] });
  }
  return steps;
}

function runTypesCheck(cwd, rawArgs) {
  const result = executeDiagnosticSteps({
    name: "types:check",
    cwd,
    steps: typesCheckSteps(cwd, stripLeadingSeparator(rawArgs)),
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
