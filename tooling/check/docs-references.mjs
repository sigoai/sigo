// Docs reference guard (P5, ADR-0091): every repository path and `pnpm <script>` cited in code
// spans or fenced code of agent-facing docs must exist, so docs cannot silently drift from the tree.
// Markdown link targets are already checked for every Markdown file by tooling/tests/docs.test.mjs.
// The repository-wide assertion lives in tooling/tests/docs.test.mjs, which CI also runs for
// documentation-only changes; unit tests live in docs-references.test.mjs.
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/**
 * Third-party docs vendored byte-for-byte from upstream. They cite paths in their own repository,
 * so first-party reference and link checks skip them; their integrity is pinned by a manifest test
 * instead (`.agents/skills/nsh`: tooling/tests/nsh-skill.test.mjs).
 */
export const VENDORED_DOC_DIRS = [".agents/skills/nsh/"];

/** Agent-facing docs whose references must resolve. */
export const DOC_PATHSPECS = [
  "AGENTS.md",
  "CONTRIBUTING.md",
  "README.md",
  "docs/agents/*.md",
  ".agents/skills/**/*.md",
  ...VENDORED_DOC_DIRS.map((dir) => `:(exclude)${dir}**`),
];

/** Top-level directories whose cited paths are checked. Other tokens are not repository paths. */
const PATH_ROOTS = [
  "apps/",
  "packages/",
  "contexts/",
  "tooling/",
  "crates/",
  "docs/",
  "proto/",
  ".github/",
  ".agents/",
];

/**
 * Intentional references that cannot resolve. Keep it small and give each entry a reason; an entry
 * that no longer matches any reference fails the check.
 * @type {readonly { file: string; ref: string; reason: string }[]}
 */
export const ALLOWLIST = [];

// pnpm commands that are not package scripts. `pnpm <bin>` falls back to a workspace binary and is
// checked separately.
const PNPM_BUILTINS = new Set([
  "add",
  "approve-builds",
  "audit",
  "bin",
  "config",
  "create",
  "dedupe",
  "deploy",
  "dlx",
  "env",
  "exec",
  "fetch",
  "i",
  "import",
  "init",
  "install",
  "licenses",
  "link",
  "list",
  "ls",
  "outdated",
  "pack",
  "patch",
  "patch-commit",
  "prune",
  "publish",
  "rebuild",
  "remove",
  "root",
  "setup",
  "store",
  "unlink",
  "up",
  "update",
  "why",
  "x",
]);

const FENCE = /^\s*(```|~~~)/;
const CODE_SPAN = /`([^`\n]+)`/g;
const PNPM_COMMAND =
  /(?:^|[\s;&|(=])pnpm((?:\s+(?:--filter|-F|-C|--dir)(?:=|\s+)\S+|\s+-{1,2}[a-z][\w-]*)*)\s+(?:run\s+)?([A-Za-z][\w:.-]*)/g;
const PNPM_SELECTOR = /(--filter|-F|-C|--dir)(?:=|\s+)(\S+)/;

/** Expands `{a,b}` groups into every combination. */
export function expandBraces(text) {
  const match = /\{([^{}]*,[^{}]*)\}/.exec(text);
  if (!match) return [text];
  const before = text.slice(0, match.index);
  const after = text.slice(match.index + match[0].length);
  return match[1].split(",").flatMap((option) => expandBraces(`${before}${option}${after}`));
}

/** Normalizes a cited path token to a repository-relative path or glob, or null when not a path. */
export function normalizePathToken(token) {
  let path = token
    .replace(/^["'(]+/, "")
    .replace(/["'),.;:]+$/, "")
    .replace(/^\.\//, "")
    .replace(/#.*$/, "")
    .replace(/:\d+(?:[-:]\d+)?$/, "");
  if (!PATH_ROOTS.some((prefix) => path.startsWith(prefix))) return null;
  if (path.includes("$") || path.includes("...")) return null;
  // Placeholders (`<Board>`, `NNNN`, `XXXXXX`) match any segment text.
  path = path.replace(/<[^>]*>/g, "*").replace(/\b(?:N{2,}|X{2,})\b/g, "*");
  return path;
}

/** Repository paths cited in a code span or fenced code line. */
export function pathReferences(code) {
  const refs = [];
  // Placeholders may contain spaces (`<test target>`); collapse them before splitting tokens.
  for (const token of code.replace(/<[^<>]*>/g, "<x>").split(/[\s=]+/)) {
    const path = normalizePathToken(token);
    if (path) refs.push(path);
  }
  return refs;
}

/** `pnpm` script references in a code span or fenced code line: `{ selector, script }`. */
export function pnpmReferences(code) {
  const refs = [];
  for (const match of code.matchAll(PNPM_COMMAND)) {
    const script = match[2];
    if (PNPM_BUILTINS.has(script)) continue;
    const selector = PNPM_SELECTOR.exec(match[1] ?? "");
    refs.push({ selector: selector ? selector[2] : null, script });
  }
  return refs;
}

/** Every checked reference in a Markdown document, with its 1-based line number. */
export function documentReferences(text) {
  const refs = [];
  let fenced = false;
  for (const [index, line] of text.split("\n").entries()) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    const chunks = fenced ? [line] : [...line.matchAll(CODE_SPAN)].map((match) => match[1]);
    for (const code of chunks) {
      for (const path of pathReferences(code)) refs.push({ line: index + 1, kind: "path", path });
      for (const pnpm of pnpmReferences(code))
        refs.push({ line: index + 1, kind: "pnpm", ...pnpm });
    }
  }
  return refs;
}

function git(args, input) {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", input });
}

function trackedFiles(pathspecs) {
  return git(["ls-files", "-z", "--", ...pathspecs])
    .split("\0")
    .filter((file) => file && existsSync(join(REPO_ROOT, file)));
}

/** Package scripts and binaries per workspace package, keyed by name and directory. */
function loadPackages() {
  const byKey = new Map();
  for (const manifest of trackedFiles(["package.json", "**/package.json"])) {
    const dir = dirname(manifest);
    const json = JSON.parse(readFileSync(join(REPO_ROOT, manifest), "utf8"));
    const entry = { dir, scripts: new Set(Object.keys(json.scripts ?? {})) };
    if (json.name) byKey.set(json.name, entry);
    byKey.set(dir, entry);
    byKey.set(`./${dir}`, entry);
  }
  return byKey;
}

function binaryExists(dir, name) {
  return existsSync(join(REPO_ROOT, dir, "node_modules", ".bin", name));
}

function pathExists(path) {
  return expandBraces(path).every((candidate) => {
    // `dir/**` also matches `dir` itself, so check only `dir`: expanding the glob would walk
    // node_modules and build output, which is slow enough to time out on a busy machine.
    const target = candidate.replace(/(?:\/\*\*)+\/?$/, "");
    return /[*?]/.test(target)
      ? globSync(target, { cwd: REPO_ROOT }).length > 0
      : existsSync(join(REPO_ROOT, target));
  });
}

/** Paths matched by .gitignore are build output or local state; docs may cite them. */
function ignoredPaths(paths) {
  if (paths.length === 0) return new Set();
  // A missing path has no type, so also ask as a directory to match `dist/`-style patterns.
  const queries = paths.flatMap((path) => [path, `${path}/`]);
  try {
    return new Set(
      git(["check-ignore", "--no-index", "--stdin"], `${queries.join("\n")}\n`)
        .split("\n")
        .filter(Boolean)
        .map((path) => path.replace(/\/$/, "")),
    );
  } catch (error) {
    // `git check-ignore` exits 1 when no path is ignored.
    if (error && typeof error === "object" && "status" in error && error.status === 1) {
      return new Set();
    }
    throw error;
  }
}

/** Returns `file:line: message` violations for the given docs (default: all agent-facing docs). */
export function checkDocsReferences({
  files = trackedFiles(DOC_PATHSPECS),
  allowlist = ALLOWLIST,
  readText = (file) => readFileSync(join(REPO_ROOT, file), "utf8"),
} = {}) {
  const packages = loadPackages();
  const root = packages.get(".") ?? { dir: ".", scripts: new Set() };
  const anyScript = new Set();
  for (const entry of packages.values()) for (const script of entry.scripts) anyScript.add(script);
  const missingPaths = [];
  const violations = [];
  const used = new Set();

  const allowed = (file, ref) => {
    const index = allowlist.findIndex((entry) => entry.file === file && entry.ref === ref);
    if (index !== -1) used.add(index);
    return index !== -1;
  };

  for (const file of files) {
    for (const ref of documentReferences(readText(file))) {
      if (ref.kind === "path") {
        if (allowed(file, ref.path)) continue;
        // A path relative to a skill's own directory (for example `references/x.md`) is not a
        // repository path, but `scripts/` under the doc's directory can be.
        const local = posix.join(dirname(file), ref.path);
        if (!pathExists(ref.path) && !pathExists(local)) missingPaths.push({ file, ...ref });
        continue;
      }
      const label = ref.selector ? `pnpm ${ref.selector} ${ref.script}` : `pnpm ${ref.script}`;
      if (allowed(file, label)) continue;
      if (ref.selector) {
        const target = packages.get(ref.selector);
        if (!target) {
          violations.push(`${file}:${ref.line}: unknown pnpm package selector in \`${label}\``);
        } else if (!target.scripts.has(ref.script) && !binaryExists(target.dir, ref.script)) {
          violations.push(
            `${file}:${ref.line}: \`${label}\` names no script in ${target.dir}/package.json`,
          );
        }
      } else if (!anyScript.has(ref.script) && !binaryExists(root.dir, ref.script)) {
        violations.push(
          `${file}:${ref.line}: \`${label}\` names no script in any workspace package.json`,
        );
      }
    }
  }

  const ignored = ignoredPaths(missingPaths.map((ref) => ref.path));
  for (const ref of missingPaths) {
    if (ignored.has(ref.path)) continue;
    violations.push(`${ref.file}:${ref.line}: \`${ref.path}\` does not exist`);
  }
  for (const [index, entry] of allowlist.entries()) {
    if (!used.has(index) && files.includes(entry.file)) {
      violations.push(`${entry.file}: stale docs-references allowlist entry \`${entry.ref}\``);
    }
  }
  return violations;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const violations = checkDocsReferences();
  for (const violation of violations) console.error(violation);
  if (violations.length > 0) {
    console.error(`docs-references: ${violations.length} unresolved reference(s)`);
    process.exitCode = 1;
  } else {
    console.log("docs-references: all cited paths and pnpm scripts resolve");
  }
}
