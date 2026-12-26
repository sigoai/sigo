import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cwd } from "node:process";

import { test, vi } from "vitest";

import { VENDORED_DOC_DIRS, checkDocsReferences } from "../check/docs-references.mjs";

// Reads much of the repository, which takes longer than the default 5 s on a busy computer.
vi.setConfig({ testTimeout: 60_000 });

const root = cwd();

// Only inspect tracked files still present in the working tree. Unstaged deletions remain in the
// index, so exclude them via `git diff --diff-filter=D` while letting genuinely unreadable files fail.
const trackedFiles = execFileSync("git", ["ls-files", "-z"], {
  cwd: root,
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);
const deletedFiles = new Set(
  execFileSync("git", ["diff", "--name-only", "--diff-filter=D", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean),
);
const activeTrackedFiles = trackedFiles.filter((file) => !deletedFiles.has(file));
const markdownFiles = activeTrackedFiles.filter(
  (file) => file.endsWith(".md") && !VENDORED_DOC_DIRS.some((dir) => file.startsWith(dir)),
);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".icns",
  ".pdf",
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
  ".wasm",
  ".zip",
  ".gz",
  ".dmg",
]);

function isTextFile(file) {
  const dot = file.lastIndexOf(".");
  if (dot < 0) return true;
  return !BINARY_EXTENSIONS.has(file.slice(dot).toLowerCase());
}

// Construct forbidden tokens indirectly so this test file never triggers its own scan.
const FORBIDDEN_CONTENT_RULES = [
  { label: "personal path", pattern: new RegExp(["/Users/", "(?:ziyi|leen)"].join("")) },
  { label: "migration env var", pattern: new RegExp(["BERTH", "_SOURCE"].join("")) },
  {
    label: "internal private package",
    pattern: new RegExp(["@", "(?:sigla|berth)/"].join(""), "i"),
  },
  { label: "private canvas URL", pattern: new RegExp(["claude", "\\.ai/artifact/"].join(""), "i") },
  {
    label: "dangerous sandbox override",
    pattern: new RegExp(["danger-", "full-access"].join("")),
    // Chat names Codex's profile as a choice the user can pick (decision 0114); nothing runs with it by default.
    allow: [/^contexts\/conversations\/src\/server\/agents\/codex\/codex-settings\.ts$/],
  },
];

const PRIVATE_TRACKER_HOST = new RegExp(["multica\\.", "sigla\\.pro"].join(""), "i");
const MAINTAINER_TRACKER_ALLOWLIST = [
  /^AGENTS\.md$/,
  /^docs\/agents\/multica\.md$/,
  /^tooling\/ticket\//,
  /^\.agents\/skills\//,
];

const FORBIDDEN_TRACKED_PATH_RULES = [
  { label: "dangerous local codex config", pattern: /^\.codex\/config\.toml$/ },
  { label: "internal migration audit script", pattern: /^tooling\/design-system\/audit\.mjs$/ },
  { label: "internal migration inventory", pattern: /^docs\/design-system\/inventory\.md$/ },
  { label: "obsolete historical specs slice", pattern: /^docs\/specs\// },
];

export function findForbiddenTrackedPaths(files) {
  const hits = [];
  for (const file of files) {
    for (const rule of FORBIDDEN_TRACKED_PATH_RULES) {
      if (rule.pattern.test(file)) hits.push(`${file} (${rule.label})`);
    }
  }
  return hits;
}

export function findHygieneViolations(file, text) {
  const hits = [];
  for (const rule of FORBIDDEN_CONTENT_RULES) {
    if (rule.pattern.test(text) && !rule.allow?.some((allowed) => allowed.test(file)))
      hits.push(`${file} (${rule.label})`);
  }
  if (
    PRIVATE_TRACKER_HOST.test(text) &&
    !MAINTAINER_TRACKER_ALLOWLIST.some((allowed) => allowed.test(file))
  ) {
    hits.push(`${file} (private tracker link outside maintainer docs)`);
  }
  return hits;
}

const external = /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i;

// Strip fenced code blocks and inline code; brackets inside code are not links.
function proseOf(text) {
  return text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "").replace(/`[^`\n]*`/g, "");
}

export function brokenLinks(file, text) {
  const broken = [];
  for (const match of proseOf(text).matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
    const target = match[1];
    if (external.test(target)) continue;
    // Strip anchors, query strings, and editor line suffixes (`file.ts:42`).
    const path = decodeURIComponent(target.replace(/[#?].*$/, "").replace(/:\d+(?:-\d+)?$/, ""));
    if (!path) continue;
    const absolute = path.startsWith("/") ? join(root, path) : resolve(root, dirname(file), path);
    if (!existsSync(absolute)) broken.push(`${file} → ${target}`);
  }
  return broken;
}

test("Markdown 里的相对链接都指向存在的文件", () => {
  const broken = markdownFiles.flatMap((file) =>
    brokenLinks(file, readFileSync(join(root, file), "utf8")),
  );
  assert.deepEqual(broken, []);
});

test("链接检查跳过代码、外链和锚点，识别行号后缀", () => {
  const sample = [
    "[外链](https://example.com) [锚点](#x) [邮件](mailto:a@b.c)",
    "`[行内](missing-inline.md)`",
    "```md\n[围栏](missing-fence.md)\n```",
    "[行号](AGENTS.md:3) [坏](missing.md)",
  ].join("\n");
  assert.deepEqual(brokenLinks("README.md", sample), ["README.md → missing.md"]);
});

// Runs here so documentation-only CI (the `static` job) also enforces it.
test("paths and pnpm scripts cited in agent-facing docs resolve (tooling/check/docs-references.mjs)", () => {
  assert.deepEqual(checkDocsReferences(), []);
});

test("ADR 文件名为 NNNN-slug.md 且编号不重复", () => {
  const names = readdirSync(join(root, "docs/adr")).filter((name) => name.endsWith(".md"));
  const malformed = names.filter((name) => !/^\d{4}-[a-z0-9-]+\.md$/.test(name));
  assert.deepEqual(malformed, []);
  const seen = new Map();
  const duplicates = [];
  for (const name of names) {
    const number = name.slice(0, 4);
    if (seen.has(number)) duplicates.push(`${seen.get(number)} / ${name}`);
    seen.set(number, name);
  }
  assert.deepEqual(duplicates, []);
});

test("open-source hygiene helper flags forbidden paths and leak patterns", () => {
  assert.deepEqual(
    findForbiddenTrackedPaths([
      "README.md",
      ".codex/config.toml",
      "tooling/design-system/audit.mjs",
      "docs/design-system/inventory.md",
      "docs/specs/TICKETS.md",
    ]),
    [
      ".codex/config.toml (dangerous local codex config)",
      "tooling/design-system/audit.mjs (internal migration audit script)",
      "docs/design-system/inventory.md (internal migration inventory)",
      "docs/specs/TICKETS.md (obsolete historical specs slice)",
    ],
  );

  const sampleLeak = [
    ["/Users/", "ziyi/repos/sigo"].join(""),
    ["/Users/", "leen/repos"].join(""),
    ["BERTH", "_SOURCE=/tmp/x"].join(""),
    ["@", "sigla/trade-settings"].join(""),
    ["https://claude", ".ai/artifact/abc"].join(""),
    ['sandbox_mode = "danger-', 'full-access"'].join(""),
    ["https://multica.", "sigla.pro/sigo/issues/SIGO-1"].join(""),
  ].join("\n");

  assert.deepEqual(findHygieneViolations("docs/example.md", sampleLeak), [
    "docs/example.md (personal path)",
    "docs/example.md (migration env var)",
    "docs/example.md (internal private package)",
    "docs/example.md (private canvas URL)",
    "docs/example.md (dangerous sandbox override)",
    "docs/example.md (private tracker link outside maintainer docs)",
  ]);

  assert.deepEqual(
    findHygieneViolations(
      "docs/agents/multica.md",
      ["https://multica.", "sigla.pro/sigo/issues/SIGO-1"].join(""),
    ),
    [],
  );
  assert.deepEqual(
    findHygieneViolations("README.md", "Normal open-source docs with /Users/developer/sigo"),
    [],
  );
});

test("repository hygiene: no dangerous local configs, migration leftovers, or leaked personal/private references", () => {
  assert.deepEqual(findForbiddenTrackedPaths(activeTrackedFiles), []);

  for (const requiredDoc of ["CONTRIBUTING.md", "SECURITY.md"]) {
    assert.equal(
      existsSync(join(root, requiredDoc)),
      true,
      `missing root document: ${requiredDoc}`,
    );
  }

  const violations = activeTrackedFiles
    .filter((file) => isTextFile(file) && lstatSync(join(root, file)).isFile())
    .flatMap((file) => findHygieneViolations(file, readFileSync(join(root, file), "utf8")));
  assert.deepEqual(violations, []);
});
