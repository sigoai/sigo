// Pure diagnostic extraction and report formatting for Sigo check scripts (SIGO-562).
import { existsSync } from "node:fs";
import path, { join, relative, resolve } from "node:path";
import process from "node:process";

const ANSI_CSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const ANSI_OSC = new RegExp(`${String.fromCharCode(27)}\\][^\\x07]*(?:\\x07|\\x1b\\\\)`, "g");
const MAX_DIAGNOSTICS = 50;
const MAX_FALLBACK_LINES = 10;

export function stripAnsi(text) {
  return text.replace(ANSI_OSC, "").replace(ANSI_CSI, "");
}

export function formatDuration(ms) {
  const seconds = Math.max(0, ms) / 1000;
  return seconds < 10 ? `${seconds.toFixed(1)}s` : `${Math.round(seconds)}s`;
}

function normalizeFilePath(filePath, cwd, packageDir) {
  const trimmed = filePath.trim();
  if (!trimmed) return trimmed;
  let candidate = trimmed;
  if (packageDir && !path.isAbsolute(trimmed) && !trimmed.startsWith(`${packageDir}/`)) {
    const joined = join(cwd, packageDir, trimmed);
    if (existsSync(joined)) {
      candidate = joined;
    } else {
      return `${packageDir}/${trimmed}`.replaceAll("\\", "/");
    }
  }
  const abs = path.isAbsolute(candidate) ? candidate : resolve(cwd, candidate);
  const rel = relative(cwd, abs).replaceAll("\\", "/");
  return rel.startsWith("..") ? trimmed.replaceAll("\\", "/") : rel;
}

function unwrapTurboPrefix(line, packageDirs) {
  const match = /^([@a-zA-Z0-9._/-]+):([a-zA-Z0-9:_-]+):\s?(.*)$/.exec(line);
  if (!match) return { line, packageDir: null };
  const [, pkg, , rest] = match;
  if (packageDirs?.has(pkg)) {
    return { line: rest, packageDir: packageDirs.get(pkg) ?? null };
  }
  if (pkg.startsWith("@sigo/") || pkg === "//") {
    return { line: rest, packageDir: null };
  }
  return { line, packageDir: null };
}

function normalizeTextLines(rawOutput) {
  return stripAnsi(rawOutput)
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => {
      const lastCr = line.lastIndexOf("\r");
      return lastCr === -1 ? line : line.slice(lastCr + 1);
    });
}

function parseDesignDiagnostic(checkName, message, cwd) {
  const lineMatch = /\bline\s+(\d+)\b/i.exec(message);
  const lineNum = lineMatch ? lineMatch[1] : "1";
  const pathMatch = /(?:^|\s)((?:docs|apps|packages|contexts|tooling)\/[^\s:,()]+)/.exec(message);
  const file = pathMatch ? normalizeFilePath(pathMatch[1], cwd, null) : "docs/design/manifest.json";
  return `${file}:${lineNum} design:${checkName} ${message}`;
}

function isBoilerplateLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^>\s/.test(trimmed)) return true;
  if (/^•\s/.test(trimmed)) return true;
  if (/^(?:Tasks|Cached|Time|Summary|Failed):/.test(trimmed)) return true;
  if (/^ERROR\s+run failed/.test(trimmed)) return true;
  if (trimmed.startsWith("...Finishing writing to cache")) return true;
  if (/^ELIFECYCLE\b/.test(trimmed)) return true;
  if (/^Command failed with exit code\b/.test(trimmed)) return true;
  if (/^Found \d+ warnings? and \d+ errors?/.test(trimmed)) return true;
  if (trimmed.startsWith("Finished in ")) return true;
  if (/^\d+ problems?$/.test(trimmed)) return true;
  if (trimmed === "Checking formatting...") return true;
  if (/^Format issues found in above \d+ files/.test(trimmed)) return true;
  if (/^cache (?:hit|miss),/.test(trimmed)) return true;
  if (/^design:check found \d+ problem/.test(trimmed)) return true;
  if (/^design:check has \d+ notice/.test(trimmed)) return true;
  return false;
}

export function extractDiagnostics(
  rawOutput,
  { cwd = process.cwd(), step = "check", packageDirs } = {},
) {
  const lines = normalizeTextLines(rawOutput);
  const diagnostics = [];
  const seen = new Set();
  const push = (entry) => {
    if (!seen.has(entry)) {
      seen.add(entry);
      diagnostics.push(entry);
    }
  };

  let inOxfmt = false;
  let inDesignErrors = false;
  let pendingOxlint = null;
  let pendingRust = null;
  let pendingVitest = null;

  const flushVitest = () => {
    if (!pendingVitest) return;
    const file = normalizeFilePath(pendingVitest.file, cwd, pendingVitest.packageDir);
    const detail = pendingVitest.error
      ? `${pendingVitest.testName}: ${pendingVitest.error}`
      : pendingVitest.testName;
    push(`${file}:${pendingVitest.line} vitest ${detail}`);
    pendingVitest = null;
  };

  for (const rawLine of lines) {
    const { line, packageDir } = unwrapTurboPrefix(rawLine, packageDirs);
    const trimmed = line.trim();

    if (trimmed === "Checking formatting...") {
      inOxfmt = true;
      continue;
    }
    if (
      /^Format issues found in above \d+ files/.test(trimmed) ||
      trimmed.startsWith("All matched files use")
    ) {
      inOxfmt = false;
      continue;
    }
    if (inOxfmt) {
      const fmtMatch = /^(\S.+?)\s+\(\d+(?:\.\d+)?m?s\)$/.exec(trimmed);
      if (fmtMatch) {
        const file = normalizeFilePath(fmtMatch[1], cwd, packageDir);
        push(`${file}:1 oxfmt File is not formatted`);
        continue;
      }
    }

    if (/^design:check found \d+ problem/.test(trimmed)) {
      inDesignErrors = true;
      continue;
    }
    if (/^design:check has \d+ notice/.test(trimmed)) {
      inDesignErrors = false;
      continue;
    }
    if (inDesignErrors) {
      const designMatch = /^\[([a-z0-9-]+)\]\s+(.+)$/.exec(trimmed);
      if (designMatch) {
        push(parseDesignDiagnostic(designMatch[1], designMatch[2], cwd));
        continue;
      }
    }

    // Oxlint --format unix: file:line:col: message [Error/rule]
    const oxlintUnix = /^(.+?):(\d+):(\d+):\s+(.+?)\s+\[(?:Error|Warning)\/([^\]]+)\]$/.exec(
      trimmed,
    );
    if (oxlintUnix) {
      const file = normalizeFilePath(oxlintUnix[1], cwd, packageDir);
      push(`${file}:${oxlintUnix[2]} ${oxlintUnix[5]} ${oxlintUnix[4]}`);
      continue;
    }

    // Oxlint default format: header line followed by ,-[file:line:col]
    const oxlintDefault = /^[x×!]\s+([^:\s]+):\s+(.+)$/.exec(trimmed);
    if (oxlintDefault) {
      pendingOxlint = { rule: oxlintDefault[1], message: oxlintDefault[2], packageDir };
      continue;
    }
    if (pendingOxlint) {
      const locMatch = /,-\[(.+?):(\d+):(\d+)\]/.exec(trimmed);
      if (locMatch) {
        const file = normalizeFilePath(locMatch[1], cwd, pendingOxlint.packageDir);
        push(`${file}:${locMatch[2]} ${pendingOxlint.rule} ${pendingOxlint.message}`);
        pendingOxlint = null;
        continue;
      }
    }

    // TypeScript tsc / tsgo: file(line,col): error TSxxxx: message
    const tscParen = /^(.+?)\((\d+),(\d+)\):\s+(?:error|warning)\s+(TS\d+):\s+(.+)$/.exec(trimmed);
    if (tscParen) {
      const file = normalizeFilePath(tscParen[1], cwd, packageDir);
      push(`${file}:${tscParen[2]} ${tscParen[4]} ${tscParen[5]}`);
      continue;
    }

    // TypeScript pretty format: file:line:col - error TSxxxx: message
    const tscColon = /^(.+?):(\d+):(\d+)\s+-\s+(?:error|warning)\s+(TS\d+):\s+(.+)$/.exec(trimmed);
    if (tscColon) {
      const file = normalizeFilePath(tscColon[1], cwd, packageDir);
      push(`${file}:${tscColon[2]} ${tscColon[4]} ${tscColon[5]}`);
      continue;
    }

    // Rust clippy / rustc: error[E...]: message + --> file:line:col
    const rustHeader = /^(?:error|warning)(?:\[([^\]]+)\])?:\s+(.+)$/.exec(trimmed);
    if (rustHeader) {
      pendingRust = { rule: rustHeader[1] || "clippy", message: rustHeader[2], packageDir };
      continue;
    }
    if (pendingRust) {
      const rustLoc = /^-->\s+(.+?):(\d+):(\d+)$/.exec(trimmed);
      if (rustLoc) {
        const file = normalizeFilePath(rustLoc[1], cwd, pendingRust.packageDir);
        push(`${file}:${rustLoc[2]} ${pendingRust.rule} ${pendingRust.message}`);
        pendingRust = null;
        continue;
      }
    }

    const rustfmtDiff = /^Diff in (.+?):(\d+):$/.exec(trimmed);
    if (rustfmtDiff) {
      const file = normalizeFilePath(rustfmtDiff[1], cwd, packageDir);
      push(`${file}:${rustfmtDiff[2]} rustfmt File is not formatted`);
      continue;
    }

    // Vitest failure blocks
    const vitestFail = /^FAIL\s+(?:\|[^|]+\|\s+)?([^\s>]+)\s*>\s*(.+)$/.exec(trimmed);
    if (vitestFail) {
      flushVitest();
      pendingVitest = {
        file: vitestFail[1],
        line: "1",
        testName: vitestFail[2].trim(),
        error: "",
        packageDir,
      };
      continue;
    }
    if (pendingVitest) {
      if (
        !pendingVitest.error &&
        /^(?:AssertionError|Error|TypeError|RangeError|ReferenceError):/.test(trimmed)
      ) {
        pendingVitest.error = trimmed;
        continue;
      }
      const vitestLoc = /^❯\s+(.+?):(\d+):(\d+)$/.exec(trimmed);
      if (vitestLoc) {
        pendingVitest.file = vitestLoc[1];
        pendingVitest.line = vitestLoc[2];
        flushVitest();
        continue;
      }
      if (/^⎯+/.test(trimmed)) {
        flushVitest();
      }
    }
  }

  flushVitest();

  if (diagnostics.length > 0) return diagnostics;

  // Fallback: extract up to MAX_FALLBACK_LINES meaningful lines when no structured parser matched.
  const fallback = [];
  for (const rawLine of lines) {
    const { line, packageDir } = unwrapTurboPrefix(rawLine, packageDirs);
    const trimmed = line.trim();
    if (isBoilerplateLine(trimmed)) continue;
    const genericLoc = /^([^\s:()]+):(\d+)(?::\d+)?(?::|\s+-)\s+(.+)$/.exec(trimmed);
    if (genericLoc) {
      const file = normalizeFilePath(genericLoc[1], cwd, packageDir);
      fallback.push(`${file}:${genericLoc[2]} ${step} ${genericLoc[3]}`);
    } else {
      fallback.push(`${step}:1 ${step} ${trimmed}`);
    }
    if (fallback.length >= MAX_FALLBACK_LINES) break;
  }
  return fallback;
}

export function formatSuccessSummary(name, durationMs, detail) {
  const meta = [formatDuration(durationMs), detail].filter(Boolean).join(", ");
  return `${name}: ok (${meta})\n`;
}

export function formatFailureReport({
  name,
  failedStep,
  diagnostics,
  durationMs,
  logPath,
  detail,
}) {
  const lines = [];
  const shown = diagnostics.slice(0, MAX_DIAGNOSTICS);
  for (const item of shown) lines.push(item);
  if (diagnostics.length > MAX_DIAGNOSTICS) {
    lines.push(`... ${diagnostics.length - MAX_DIAGNOSTICS} more diagnostic(s); see full log`);
  }
  const countLabel = `${diagnostics.length} diagnostic${diagnostics.length === 1 ? "" : "s"}`;
  const parts = [
    failedStep && failedStep !== name ? failedStep : null,
    countLabel,
    formatDuration(durationMs),
    detail,
  ].filter(Boolean);
  lines.push(`${name}: failed (${parts.join(", ")})`);
  lines.push(`Log: ${logPath}`);
  return `${lines.join("\n")}\n`;
}
