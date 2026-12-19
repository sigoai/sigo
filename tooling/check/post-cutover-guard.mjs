// ADR-0087 section 10 post-cutover guard (SIGO-1064).
// Enforces zero references to Electron, desktopWorkbench, packages/terminal-view,
// packages/terminal-renderer, and the daemon loopback workbench across tracked repo files.
// Wired into `pnpm check` (`package.json` -> `check:run`).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

export const FORBIDDEN_PATHS = [
  "apps/desktop-electron",
  "packages/terminal-view",
  "packages/terminal-renderer",
  "crates/sigo-daemon/src/loopback.rs",
  "crates/sigo-host-core/src/local_owner.rs",
  "crates/sigo-terminal-renderer/src/web.rs",
  "crates/sigo-terminal-renderer/src/web_chrome.rs",
  "tooling/tests/desktop-fixture.ts",
  "tooling/tests/desktop-updates-fixture.ts",
  "tooling/tests/desktop-tray-probe.cjs",
  ".github/workflows/desktop-package.yml",
  ".github/workflows/desktop-intel-nightly.yml",
  ".github/workflows/terminal-vt-wasm.yml",
];

// Historical documentation, lockfiles, and this guard's own files are exempt from token scans.
const SCAN_EXEMPT_PATH_PATTERNS = [
  /^docs\/adr\//,
  /^docs\/research\//,
  /^docs\/desktop-nsh-parity\.md$/,
  /^docs\/rust-rewrite-parity\.md$/,
  /^tooling\/bench\/desktop-nsh\/BASELINE-.*\.md$/,
  /^pnpm-lock\.yaml$/,
  /^Cargo\.lock$/,
  /^tooling\/check\/post-cutover-guard(?:\.test)?\.mjs$/,
  /^\.scratch\//,
];

// ADR-0087 section 8 explicitly retains `sigo-local://workbench` for the Host daemon peer pool
// and Desktop Rust client Relay handshake (and its Relay Worker test).
const RELAY_PEER_ORIGIN_ALLOWLIST = [
  /^apps\/relay\/src\/relay\.ts$/,
  /^apps\/server\/test\/mobile-sign-in\.test\.ts$/,
  /^contexts\/accounts\/src\/contract\/desktop-sign-in\.ts$/,
  /^crates\/sigo-relay-initiator\//,
  /^crates\/sigo-peer-environment\//,
  /^crates\/sigo-environment-client\/src\/transport\/relay\.rs$/,
];

// ADR-0087: NSH Desktop and `sigo` CLI continue exchanging PKCE OAuth tokens via Better Auth's
// `/api/auth/electron/token` endpoint (`@better-auth/electron`) until the Service route is renamed.
export const AUTH_ENDPOINT_ALLOWLIST = [
  /^contexts\/accounts\//,
  /^apps\/server\//,
  /^crates\/sigo-service-client\//,
];

// Pre-cutover boundary/guardrail tests may synthesize legacy strings purely as negative fixtures
// inside `tooling/tests/*-boundary.test.mjs` (never real paths or runtime dependencies).
const NEGATIVE_FIXTURE_ALLOWLIST = [
  /^tooling\/web-workbench-boundary-rule\.mjs$/,
  /^tooling\/tests\/web-workbench-boundary\.test\.mjs$/,
  /^tooling\/tests\/desktop-nsh-release\.test\.mjs$/,
];

export const FORBIDDEN_RULES = [
  {
    id: "no-desktop-electron",
    pattern: /(?:apps\/desktop-electron|@sigo\/desktop-electron)/,
    message: "References deleted Electron app (`apps/desktop-electron`).",
  },
  {
    id: "no-electron-packaging",
    pattern: /\b(?:electron-updater|electron-builder)\b/,
    message: "References deleted Electron packaging/updater dependency.",
  },
  {
    id: "no-desktop-workbench-bridge",
    pattern: /\bdesktopWorkbench\b/,
    message: "References deleted Electron preload bridge (`desktopWorkbench`).",
    allowlist: NEGATIVE_FIXTURE_ALLOWLIST,
  },
  {
    id: "no-terminal-view",
    pattern: /(?:packages\/terminal-view|@sigo\/terminal-view)/,
    message: "References deleted browser terminal view package (`packages/terminal-view`).",
  },
  {
    id: "no-terminal-renderer-pkg",
    pattern: /(?:packages\/terminal-renderer|@sigo\/terminal-renderer)/,
    message: "References deleted wasm terminal renderer package (`packages/terminal-renderer`).",
  },
  {
    id: "no-loopback-cookie-files",
    pattern: /\b(?:local-credential\.json|local-owner\.key)\b/,
    message: "References deleted daemon loopback Local owner credential file.",
  },
  {
    id: "no-loopback-cookie-origin",
    pattern: /\bLoopbackCookie\b/,
    message: "References deleted `LoopbackCookie` peer origin.",
  },
  {
    id: "no-non-relay-local-workbench-origin",
    pattern: /sigo-local:\/\/workbench/,
    message:
      "References `sigo-local://workbench` outside the ADR-0087 section 8 Relay peer pool allowlist.",
    allowlist: RELAY_PEER_ORIGIN_ALLOWLIST,
  },
];

const BINARY_EXTENSIONS =
  /\.(?:png|jpg|jpeg|gif|webp|ico|icns|pdf|woff2?|ttf|otf|wasm|zip|gz|tar|sqlite|db|pb)$/i;

export function isScanExempt(repoPath) {
  return SCAN_EXEMPT_PATH_PATTERNS.some((pattern) => pattern.test(repoPath));
}

export function scanFileContent(repoPath, content) {
  if (isScanExempt(repoPath)) return [];
  const violations = [];
  const lines = content.split("\n");
  for (const rule of FORBIDDEN_RULES) {
    if (rule.allowlist?.some((pattern) => pattern.test(repoPath))) continue;
    for (let index = 0; index < lines.length; index += 1) {
      if (rule.pattern.test(lines[index])) {
        violations.push({
          ruleId: rule.id,
          path: repoPath,
          line: index + 1,
          message: rule.message,
          excerpt: lines[index].trim().slice(0, 140),
        });
      }
    }
  }
  return violations;
}

export function checkTerminalVtExports(root = REPO_ROOT) {
  const pkgPath = join(root, "packages/terminal-vt/package.json");
  if (!existsSync(pkgPath)) {
    return [
      {
        ruleId: "terminal-vt-mobile-exports",
        path: "packages/terminal-vt/package.json",
        line: 1,
        message: "Missing packages/terminal-vt/package.json required by Mobile (./flow, ./layout).",
        excerpt: "",
      },
    ];
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const exportKeys = Object.keys(pkg.exports ?? {}).sort();
  if (JSON.stringify(exportKeys) !== JSON.stringify(["./flow", "./layout"])) {
    return [
      {
        ruleId: "terminal-vt-mobile-exports",
        path: "packages/terminal-vt/package.json",
        line: 1,
        message: `packages/terminal-vt must export ONLY ["./flow", "./layout"], found ${JSON.stringify(exportKeys)}.`,
        excerpt: "",
      },
    ];
  }
  return [];
}

function listTrackedFiles(root) {
  const raw = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return raw.split("\0").filter(Boolean);
}

export function runPostCutoverGuard(root = REPO_ROOT) {
  const violations = [];

  for (const forbidden of FORBIDDEN_PATHS) {
    if (existsSync(join(root, forbidden))) {
      violations.push({
        ruleId: "forbidden-path-exists",
        path: forbidden,
        line: 1,
        message: `Retired pre-cutover path still exists on disk: ${forbidden}`,
        excerpt: "",
      });
    }
  }

  violations.push(...checkTerminalVtExports(root));

  for (const repoPath of listTrackedFiles(root)) {
    if (isScanExempt(repoPath) || BINARY_EXTENSIONS.test(repoPath)) continue;
    const full = join(root, repoPath);
    if (!existsSync(full)) continue;
    let content;
    try {
      content = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    violations.push(...scanFileContent(repoPath, content));
  }

  return violations;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = runPostCutoverGuard(REPO_ROOT);
  if (violations.length > 0) {
    console.error(`ADR-0087 §10 post-cutover guard failed with ${violations.length} violation(s):`);
    for (const v of violations) {
      console.error(`  [${v.ruleId}] ${v.path}:${v.line} -- ${v.message}`);
      if (v.excerpt) console.error(`    > ${v.excerpt}`);
    }
    process.exitCode = 1;
  } else {
    console.log("ADR-0087 §10 post-cutover guard passed (0 violations).");
  }
}
