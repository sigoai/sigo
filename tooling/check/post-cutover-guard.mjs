// ADR-0087 section 10 post-cutover guard (SIGO-1064).
// Enforces that retired paths (Electron Desktop and its Web feature directories, packages/terminal-view, packages/terminal-renderer, the daemon loopback workbench) stay deleted,
// and that tracked files carry zero references to them. Every allowlist entry must still cover a
// real reference, so a stale exemption fails the guard.
// Runs inside `pnpm check` through `post-cutover-guard.test.mjs` in the tooling Vitest project.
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
  "crates/sigo-environment-store/src/local_owner.rs",
  "crates/sigo-terminal-renderer/src/web.rs",
  "crates/sigo-terminal-renderer/src/web_chrome.rs",
  "tooling/tests/desktop-fixture.ts",
  "tooling/tests/desktop-updates-fixture.ts",
  "tooling/tests/desktop-tray-probe.cjs",
  ".github/workflows/desktop-package.yml",
  ".github/workflows/desktop-intel-nightly.yml",
  ".github/workflows/terminal-vt-wasm.yml",
  // Electron and loopback halves of the old Web workbench (SIGO-1063). The workbench itself is back:
  // it reaches a computer only through the Relay (ADR-0098).
  "apps/web/src/features/desktop",
  "apps/web/src/features/host",
  // TypeScript Host daemon and Runtime code replaced by the Rust crates (ADR-0072).
  ...["bots", "routines", "model-access", "connectors", "skills"].flatMap((context) => [
    `contexts/${context}/src/application`,
    `contexts/${context}/src/domain`,
    `contexts/${context}/src/infrastructure`,
    `contexts/${context}/src/server.ts`,
  ]),
  "contexts/files/src/server",
  "contexts/files/src/server.ts",
  "packages/bot-tooling",
  "packages/decision-protocol",
  "packages/pi-brain-adapter",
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

// ADR-0087 section 8 explicitly retains `sigo-local://workbench` as the Desktop Relay handshake
// origin (Rust initiator), its Desktop sign-in contract, and the server test that pins it.
const RELAY_PEER_ORIGIN_ALLOWLIST = [
  /^apps\/server\/test\/mobile-sign-in\.test\.ts$/,
  /^contexts\/accounts\/src\/contract\/desktop-sign-in\.ts$/,
  /^crates\/sigo-relay-initiator\//,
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
    id: "no-electron-account-exchange",
    pattern: /(?:@better-auth\/electron|electron\/token|desktop\/authorize|exchange_browser_code)/,
    message: "References the retired Desktop or CLI Account exchange.",
    allowlist: [/^apps\/server\/test\/account-login-cutover\.test\.ts$/],
  },
  {
    id: "no-desktop-workbench-bridge",
    pattern: /\bdesktopWorkbench\b/,
    message: "References deleted Electron preload bridge (`desktopWorkbench`).",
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
    id: "no-typescript-daemon-server",
    pattern:
      /@sigo\/(?:(?:bots|routines|model-access|connectors|skills|files)\/server|bot-tooling|decision-protocol|pi-brain-adapter)\b/,
    message:
      "References deleted TypeScript Host daemon code; the Rust crates own this behavior (ADR-0072).",
  },
  {
    id: "no-second-bots-sqlite-owner",
    pattern:
      /\bnamespace:\s*["'](?:bots|connectors|routines|model-access|skills)["']|\b(?:BOTS|CONNECTORS|ROUTINES|MODEL_ACCESS|SKILLS)_(?:NAMESPACE|TABLE_PREFIX)\b/,
    message:
      "Defines a migration namespace of `bots.sqlite` outside the Rust crate that owns it (ADR-0072).",
    allowlist: [/^crates\/sigo-(?:bots|connectors|routines|model-access|skills)\//],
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

/**
 * Return the rule violations in one file. When `usedAllowlist` is given, every allowlist pattern
 * that exempted a real match in this file is added to it.
 */
export function scanFileContent(repoPath, content, usedAllowlist) {
  if (isScanExempt(repoPath)) return [];
  const violations = [];
  let lines;
  for (const rule of FORBIDDEN_RULES) {
    // Almost no file matches, so test the whole file before looking for the lines.
    if (!rule.pattern.test(content)) continue;
    const exemption = rule.allowlist?.find((pattern) => pattern.test(repoPath));
    if (exemption) {
      usedAllowlist?.add(exemption);
      continue;
    }
    lines ??= content.split("\n");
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

/** Return a violation for every allowlist pattern that exempted no real match in the scan. */
export function staleAllowlistViolations(usedAllowlist, rules = FORBIDDEN_RULES) {
  return rules.flatMap((rule) =>
    (rule.allowlist ?? [])
      .filter((pattern) => !usedAllowlist.has(pattern))
      .map((pattern) => ({
        ruleId: "stale-allowlist-entry",
        path: "tooling/check/post-cutover-guard.mjs",
        line: 1,
        message: `Allowlist entry ${pattern} of rule \`${rule.id}\` matches no reference; remove it.`,
        excerpt: "",
      })),
  );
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

  const usedAllowlist = new Set();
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
    violations.push(...scanFileContent(repoPath, content, usedAllowlist));
  }
  violations.push(...staleAllowlistViolations(usedAllowlist));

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
