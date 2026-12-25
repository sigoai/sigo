import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  checkMigrationLock,
  LOCK_FILE,
  plannedNamespaces,
  readPublishedLock,
} from "./migration-lock.mjs";

const row = (namespace, version, name, digit) =>
  `${namespace} ${version} ${name} ${digit.repeat(64)}\n`;
const access = row("access", 1, "create", "a");
const bots1 = row("bots", 1, "create", "b");
const bots2 = row("bots", 2, "extend", "c");
const published = access + bots1 + bots2;

const roots = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop(), { recursive: true, force: true });
});

function directory() {
  const root = mkdtempSync(path.join(tmpdir(), "sigo-migration-lock-"));
  roots.push(root);
  return root;
}

function write(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

describe("check:migration-lock", () => {
  test("passes when nothing changed and when a migration is appended", () => {
    expect(checkMigrationLock({ published, current: published })).toEqual([]);
    expect(
      checkMigrationLock({ published, current: published + row("bots", 3, "latch", "d") }),
    ).toEqual([]);
    expect(
      checkMigrationLock({ published, current: published + row("skills", 1, "create", "e") }),
    ).toEqual([]);
  });

  test("fails when the SQL or the name of a published migration changes", () => {
    for (const changed of [row("bots", 1, "create", "f"), row("bots", 1, "renamed", "b")]) {
      const problems = checkMigrationLock({ published, current: access + changed + bots2 });
      expect(problems[0]).toBe(`Published migration changed or removed: ${bots1.trim()}`);
    }
  });

  test("fails when a published migration is removed", () => {
    expect(checkMigrationLock({ published, current: access + bots1 })).toEqual([
      `Published migration changed or removed: ${bots2.trim()}`,
    ]);
  });

  test("fails when a new migration is inserted before a published one", () => {
    const sparse = access + row("bots", 8, "create", "b");
    const inserted = row("bots", 3, "earlier", "d");
    expect(checkMigrationLock({ published: sparse, current: sparse + inserted })).toEqual([
      `New migration is not after the published ones: ${inserted.trim()}`,
    ]);
  });

  test("fails on a line that it cannot read", () => {
    expect(() => checkMigrationLock({ published, current: "<<<<<<< HEAD\n" })).toThrow(
      /invalid line/,
    );
  });

  test("fails when a plan in the code has no lock lines", () => {
    const root = directory();
    write(
      root,
      "crates/demo/src/store.rs",
      `pub const PLAN: SchemaPlan = SchemaPlan {
    namespace: "demo",
    migrations: DEMO_MIGRATIONS,
};
pub const EMPTY: SchemaPlan = SchemaPlan {
    namespace: "empty",
    migrations: &[],
};
#[cfg(test)]
mod tests {
    const PLAN: SchemaPlan = SchemaPlan {
        namespace: "fixture",
        migrations: FIXTURE,
    };
}
`,
    );
    const namespaces = plannedNamespaces(root);
    expect([...namespaces.keys()]).toEqual(["demo"]);
    expect(checkMigrationLock({ published, current: published, namespaces })).toEqual([
      'Namespace "demo" of crates/demo/src/store.rs is not locked.',
    ]);
  });

  test("compares with the branch point, the commit before main and the last release", () => {
    const root = directory();
    const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    const commit = (message) => {
      git("add", "--", ".");
      git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", message);
    };
    git("init", "-b", "work");
    write(root, "README", "x");
    commit("base");
    expect(() => readPublishedLock(root)).toThrow(/merge base/);
    git("branch", "main");
    expect(readPublishedLock(root)).toBe("");

    write(root, LOCK_FILE, published);
    commit("lock");
    git("branch", "-f", "main");
    write(root, LOCK_FILE, access);
    commit("rewrite");
    expect(readPublishedLock(root)).toBe(published);

    // The same rewrite committed straight to main, and then hidden behind another commit.
    git("branch", "-f", "main");
    expect(readPublishedLock(root)).toBe(published);
    write(root, "README", "y");
    commit("later");
    git("branch", "-f", "main");
    expect(readPublishedLock(root)).toBe(access);
    git("tag", "desktop-v1.0.0", "HEAD~2");
    expect(readPublishedLock(root)).toBe(access + bots1 + bots2);
  });
});
