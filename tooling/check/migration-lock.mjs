// `pnpm check:migration-lock`: published SQLite migrations never change (ADR-0090).
//
// `crates/sigo-store/migrations.lock` has one `<namespace> <version> <name> <sha256>` line per
// migration. The Rust test `migration_lock` keeps it equal to the code. This check compares it with
// the branch point with main and the last Desktop release: a line that they have may already be in
// the ledger of an installed computer, so it must stay, and new migrations of a namespace come after
// its published ones.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const LOCK_FILE = "crates/sigo-store/migrations.lock";
const LINE = /^(\S+) ([1-9]\d*) (\S+) ([0-9a-f]{64})$/;
/** A plan in production code: `SchemaPlan { namespace: "x", migrations: ... }`. */
const PLAN = /\bSchemaPlan \{\s*namespace: "([^"]+)",\s*migrations: (&\[\])?/g;

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

function tryGit(cwd, ...args) {
  try {
    return git(cwd, ...args).trim();
  } catch {
    // The ref does not exist here; the caller decides whether it needs it.
    return null;
  }
}

/**
 * Every lock line that main or a release already has; "" while none has the file.
 * Fails without a merge base: the check must not pass because it had nothing to compare.
 */
export function readPublishedLock(cwd) {
  const base =
    tryGit(cwd, "merge-base", "origin/main", "HEAD") ?? tryGit(cwd, "merge-base", "main", "HEAD");
  if (!base) throw new Error("No merge base with main. Fetch it with `git fetch origin main`.");
  const commits = [
    base,
    // On main itself the branch point is HEAD, so compare with the commit before it.
    base === tryGit(cwd, "rev-parse", "HEAD")
      ? tryGit(cwd, "rev-parse", "--verify", "HEAD^")
      : null,
    tryGit(cwd, "describe", "--tags", "--abbrev=0", "--match", "desktop-v*", "HEAD"),
  ];
  const lines = new Set();
  for (const commit of commits) {
    if (!commit || git(cwd, "ls-tree", "--name-only", commit, LOCK_FILE).trim() === "") continue;
    for (const { line } of parse(git(cwd, "show", `${commit}:${LOCK_FILE}`))) lines.add(line);
  }
  return [...lines].map((line) => `${line}\n`).join("");
}

function parse(text) {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const match = LINE.exec(line);
      if (!match) throw new Error(`${LOCK_FILE} has an invalid line: ${line}`);
      return { line, namespace: match[1], version: Number(match[2]) };
    });
}

/** Namespaces of production plans with migrations under `crates/`. Tests declare their own plans. */
export function plannedNamespaces(root) {
  /** @type {Map<string, string>} */
  const namespaces = new Map();
  const crates = path.join(root, "crates");
  for (const crate of readdirSync(crates)) {
    const source = path.join(crates, crate, "src");
    if (!existsSync(source)) continue;
    for (const entry of readdirSync(source, { recursive: true, encoding: "utf8" })) {
      if (!entry.endsWith(".rs")) continue;
      const text = readFileSync(path.join(source, entry), "utf8").split("#[cfg(test)]")[0];
      for (const [, namespace, empty] of text.matchAll(PLAN))
        if (!empty) namespaces.set(namespace, `crates/${crate}/src/${entry}`);
    }
  }
  return namespaces;
}

/** Returns what is wrong with `current`, compared with the `published` lock. */
export function checkMigrationLock({ published, current, namespaces = new Map() }) {
  const rows = parse(current);
  const lines = new Set(rows.map((row) => row.line));
  const problems = [];
  const newest = new Map();
  const publishedRows = parse(published);
  for (const { line, namespace, version } of publishedRows) {
    newest.set(namespace, Math.max(version, newest.get(namespace) ?? 0));
    if (!lines.has(line)) problems.push(`Published migration changed or removed: ${line}`);
  }
  const known = new Set(publishedRows.map((row) => row.line));
  for (const { line, namespace, version } of rows)
    if (!known.has(line) && version <= (newest.get(namespace) ?? 0))
      problems.push(`New migration is not after the published ones: ${line}`);
  const locked = new Set(rows.map((row) => row.namespace));
  for (const [namespace, file] of namespaces)
    if (!locked.has(namespace)) problems.push(`Namespace "${namespace}" of ${file} is not locked.`);
  return problems;
}

function main() {
  const file = path.join(REPO_ROOT, LOCK_FILE);
  const problems = checkMigrationLock({
    published: readPublishedLock(REPO_ROOT),
    current: existsSync(file) ? readFileSync(file, "utf8") : "",
    namespaces: plannedNamespaces(REPO_ROOT),
  });
  if (problems.length === 0) return;
  process.stderr.write(
    `${problems.join("\n")}\n` +
      "Installed computers may already have applied these migrations (ADR-0090). Restore the\n" +
      "published SQL, add a new migration after the last one, and run `pnpm migrations:lock`.\n",
  );
  process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
