// Unified diagnostic output runner for check scripts (`check`, `lint`, `types:check`, `check:affected`).
// Captures child process output, writes full logs on failure, prints one summary line on success,
// and prints `file:line rule message` diagnostics + summary line + log path on failure.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  extractDiagnostics,
  formatFailureReport,
  formatSuccessSummary,
  stripAnsi,
} from "./diagnostics.mjs";
import { commonDir } from "./git.mjs";

export { extractDiagnostics, formatFailureReport, formatSuccessSummary, stripAnsi };

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MAX_BUFFER = 64 * 1024 * 1024;

export function resolveToolBin(cwd, name) {
  const bin = process.platform === "win32" && !name.endsWith(".cmd") ? `${name}.cmd` : name;
  const localBin = join(cwd, "node_modules", ".bin", bin);
  if (existsSync(localBin)) return localBin;
  const repoBin = join(REPO_ROOT, "node_modules", ".bin", bin);
  if (existsSync(repoBin)) return repoBin;
  return bin;
}

function logDirectory(cwd) {
  try {
    return join(commonDir(cwd), "sigo-check", "logs");
  } catch {
    // Non-git directory: store full logs in OS temp directory.
    return join(tmpdir(), "sigo-check-logs");
  }
}

export function writeCheckLog(cwd, name, content) {
  const dir = logDirectory(cwd);
  mkdirSync(dir, { recursive: true });
  const safeName = name.replaceAll(/[^a-zA-Z0-9_-]/g, "-");
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  const file = join(dir, `${safeName}-${stamp}-${process.pid}.log`);
  writeFileSync(file, content, "utf8");
  return file;
}

export function runCapturedCommand(command, args, { cwd, env } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: {
      ...process.env,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      ...env,
    },
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const errorText = result.error ? `${result.error.message}\n` : "";
  return {
    status: result.status ?? 1,
    stdout,
    stderr,
    combined: `${stdout}${stderr}${errorText}`,
  };
}

/**
 * Runs a sequence of check steps, capturing all output.
 * Stops at the first failing step and writes a full log file.
 * A step's `notices` pattern selects output lines to report even when the step passes.
 */
export function executeDiagnosticSteps({ name, cwd, steps, packageDirs, now = () => Date.now() }) {
  const startedAt = now();
  const sections = [];
  const notices = new Set();
  for (const step of steps) {
    const header = `=== ${step.name}: ${step.command} ${step.args.join(" ")} ===\n`;
    const result = runCapturedCommand(step.command, step.args, {
      cwd: step.cwd ?? cwd,
      env: step.env,
    });
    sections.push(`${header}${stripAnsi(result.combined)}\n`);
    if (step.notices) {
      for (const line of stripAnsi(result.combined).split("\n")) {
        if (step.notices.test(line)) notices.add(line);
      }
    }
    if (result.status !== 0) {
      const durationMs = now() - startedAt;
      const logPath = writeCheckLog(cwd, name, sections.join("\n"));
      const diagnostics = extractDiagnostics(result.combined, {
        cwd,
        step: step.name,
        packageDirs,
      });
      return {
        ok: false,
        status: result.status,
        failedStep: step.name,
        diagnostics,
        notices: [...notices],
        durationMs,
        logPath,
      };
    }
  }
  return {
    ok: true,
    status: 0,
    failedStep: null,
    diagnostics: [],
    notices: [...notices],
    durationMs: now() - startedAt,
    logPath: null,
  };
}

export function emitDiagnosticResult(result, { name, detail, out, err } = {}) {
  const writeOut = out ?? ((text) => process.stdout.write(text));
  const writeErr = err ?? ((text) => process.stderr.write(text));
  if (result.ok) {
    writeOut(formatSuccessSummary(name, result.durationMs, detail));
    return 0;
  }
  writeErr(
    formatFailureReport({
      name,
      failedStep: result.failedStep,
      diagnostics: result.diagnostics,
      durationMs: result.durationMs,
      logPath: result.logPath,
      detail,
    }),
  );
  return result.status || 1;
}
