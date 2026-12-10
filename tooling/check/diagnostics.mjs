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

function createOxfmtParser(cwd) {
  let active = false;
  return {
    feed(trimmed, packageDir, push) {
      if (trimmed === "Checking formatting...") {
        active = true;
        return true;
      }
      if (
        /^Format issues found in above \d+ files/.test(trimmed) ||
        trimmed.startsWith("All matched files use")
      ) {
        active = false;
        return true;
      }
      if (!active) return false;
      const match = /^(\S.+?)\s+\(\d+(?:\.\d+)?m?s\)$/.exec(trimmed);
      if (!match) return false;
      push(`${normalizeFilePath(match[1], cwd, packageDir)}:1 oxfmt File is not formatted`);
      return true;
    },
  };
}

function createDesignCheckParser(cwd) {
  let inErrors = false;
  return {
    feed(trimmed, _packageDir, push) {
      if (/^design:check found \d+ problem/.test(trimmed)) {
        inErrors = true;
        return true;
      }
      if (/^design:check has \d+ notice/.test(trimmed)) {
        inErrors = false;
        return true;
      }
      if (!inErrors) return false;
      const match = /^\[([a-z0-9-]+)\]\s+(.+)$/.exec(trimmed);
      if (!match) return false;
      push(parseDesignDiagnostic(match[1], match[2], cwd));
      return true;
    },
  };
}

function parseOxlintUnix(trimmed, packageDir, cwd, push) {
  const match = /^(.+?):(\d+):(\d+):\s+(.+?)\s+\[(?:Error|Warning)\/([^\]]+)\]$/.exec(trimmed);
  if (!match) return false;
  const file = normalizeFilePath(match[1], cwd, packageDir);
  push(`${file}:${match[2]} ${match[5]} ${match[4]}`);
  return true;
}

function createOxlintDefaultParser(cwd) {
  let pending = null;
  return {
    feed(trimmed, packageDir, push) {
      const header = /^[x×!]\s+([^:\s]+):\s+(.+)$/.exec(trimmed);
      if (header) {
        pending = { rule: header[1], message: header[2], packageDir };
        return true;
      }
      if (!pending) return false;
      const loc = /(?:,-|╭─)\[(.+?):(\d+):(\d+)\]/.exec(trimmed);
      if (!loc) return false;
      const file = normalizeFilePath(loc[1], cwd, pending.packageDir);
      push(`${file}:${loc[2]} ${pending.rule} ${pending.message}`);
      pending = null;
      return true;
    },
  };
}

function parseTypeScriptDiagnostic(trimmed, packageDir, cwd, push) {
  const paren = /^(.+?)\((\d+),(\d+)\):\s+(?:error|warning)\s+(TS\d+):\s+(.+)$/.exec(trimmed);
  if (paren) {
    push(`${normalizeFilePath(paren[1], cwd, packageDir)}:${paren[2]} ${paren[4]} ${paren[5]}`);
    return true;
  }
  const colon = /^(.+?):(\d+):(\d+)\s+-\s+(?:error|warning)\s+(TS\d+):\s+(.+)$/.exec(trimmed);
  if (colon) {
    push(`${normalizeFilePath(colon[1], cwd, packageDir)}:${colon[2]} ${colon[4]} ${colon[5]}`);
    return true;
  }
  return false;
}

function createRustDiagnosticParser(cwd) {
  let pending = null;
  return {
    feed(trimmed, packageDir, push) {
      const header = /^(?:error|warning)(?:\[([^\]]+)\])?:\s+(.+)$/.exec(trimmed);
      if (header) {
        pending = { rule: header[1] || "clippy", message: header[2], packageDir };
        return true;
      }
      if (!pending) return false;
      const loc = /^-->\s+(.+?):(\d+):(\d+)$/.exec(trimmed);
      if (!loc) return false;
      const file = normalizeFilePath(loc[1], cwd, pending.packageDir);
      push(`${file}:${loc[2]} ${pending.rule} ${pending.message}`);
      pending = null;
      return true;
    },
  };
}

function parseRustfmtDiff(trimmed, packageDir, cwd, push) {
  const match = /^Diff in (.+?):(\d+):$/.exec(trimmed);
  if (!match) return false;
  push(`${normalizeFilePath(match[1], cwd, packageDir)}:${match[2]} rustfmt File is not formatted`);
  return true;
}

function createVitestParser(cwd) {
  let pending = null;
  const flush = (push) => {
    if (!pending) return;
    const file = normalizeFilePath(pending.file, cwd, pending.packageDir);
    const detail = pending.error ? `${pending.testName}: ${pending.error}` : pending.testName;
    push(`${file}:${pending.line} vitest ${detail}`);
    pending = null;
  };
  return {
    feed(trimmed, packageDir, push) {
      const fail = /^FAIL\s+(?:\|[^|]+\|\s+)?([^\s>]+)\s*>\s*(.+)$/.exec(trimmed);
      if (fail) {
        flush(push);
        pending = { file: fail[1], line: "1", testName: fail[2].trim(), error: "", packageDir };
        return true;
      }
      if (!pending) return false;
      if (
        !pending.error &&
        /^(?:AssertionError|Error|TypeError|RangeError|ReferenceError):/.test(trimmed)
      ) {
        pending.error = trimmed;
        return true;
      }
      const loc = /^❯\s+(.+?):(\d+):(\d+)$/.exec(trimmed);
      if (loc) {
        pending.file = loc[1];
        pending.line = loc[2];
        flush(push);
        return true;
      }
      if (/^⎯+/.test(trimmed)) {
        flush(push);
      }
      return false;
    },
    flush,
  };
}

const BOILERPLATE_PATTERNS = [
  /^>\s/,
  /^•\s/,
  /^(?:Tasks|Cached|Time|Summary|Failed):/,
  /^ERROR\s+run failed/,
  /^ELIFECYCLE\b/,
  /^Command failed with exit code\b/,
  /^Found \d+ warnings? and \d+ errors?/,
  /^Finished\s+/,
  /^\d+ problems?$/,
  /^All matched files use\b/,
  /^Format issues found in above \d+ files/,
  /^cache (?:hit|miss),/,
  /^design:check (?:found \d+ problem|has \d+ notice|passed\b)/,
  /^Turbo test coverage:/,
  /^test result:\s*ok\./,
  /^running \d+ tests?$/,
  /^test\s+\S+\s+\.\.\.\s+ok$/,
  /^Test Files\s+\d+\s+passed\b/,
  /^Tests\s+\d+\s+passed\b/,
  /^[✓✔]\s/,
  /^…\s+\d+\s+more,\s+add --verbose/,
  /^Scope:\s+\d+\s+of\s+\d+\s+workspace projects/,
  /^Packages in scope:/,
];

function isBoilerplateLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed === "Checking formatting..." || trimmed.startsWith("...Finishing writing to cache")) {
    return true;
  }
  return BOILERPLATE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function extractFallbackDiagnostics(unwrapped, { cwd, step }) {
  // Scan from the tail so late-step unstructured failures surface instead of earlier passing output.
  const tail = [];
  const seen = new Set();
  for (let i = unwrapped.length - 1; i >= 0 && tail.length < MAX_FALLBACK_LINES; i -= 1) {
    const { trimmed, packageDir } = unwrapped[i];
    if (isBoilerplateLine(trimmed)) continue;
    const genericLoc = /^([^\s:()]+):(\d+)(?::\d+)?(?::|\s+-)\s+(.+)$/.exec(trimmed);
    const entry = genericLoc
      ? `${normalizeFilePath(genericLoc[1], cwd, packageDir)}:${genericLoc[2]} ${step} ${genericLoc[3]}`
      : `${step}:1 ${step} ${trimmed}`;
    if (seen.has(entry)) continue;
    seen.add(entry);
    tail.push(entry);
  }
  return tail.toReversed();
}

export function extractDiagnostics(
  rawOutput,
  { cwd = process.cwd(), step = "check", packageDirs } = {},
) {
  const unwrapped = normalizeTextLines(rawOutput).map((rawLine) => {
    const { line, packageDir } = unwrapTurboPrefix(rawLine, packageDirs);
    return { trimmed: line.trim(), packageDir };
  });

  const diagnostics = [];
  const seen = new Set();
  const push = (entry) => {
    if (!seen.has(entry)) {
      seen.add(entry);
      diagnostics.push(entry);
    }
  };

  const parsers = [
    createOxfmtParser(cwd),
    createDesignCheckParser(cwd),
    { feed: (trimmed, pkgDir, add) => parseOxlintUnix(trimmed, pkgDir, cwd, add) },
    createOxlintDefaultParser(cwd),
    { feed: (trimmed, pkgDir, add) => parseTypeScriptDiagnostic(trimmed, pkgDir, cwd, add) },
    createRustDiagnosticParser(cwd),
    { feed: (trimmed, pkgDir, add) => parseRustfmtDiff(trimmed, pkgDir, cwd, add) },
    createVitestParser(cwd),
  ];

  for (const { trimmed, packageDir } of unwrapped) {
    for (const parser of parsers) {
      if (parser.feed(trimmed, packageDir, push)) break;
    }
  }
  for (const parser of parsers) {
    parser.flush?.(push);
  }

  if (diagnostics.length > 0) return diagnostics;
  return extractFallbackDiagnostics(unwrapped, { cwd, step });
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
