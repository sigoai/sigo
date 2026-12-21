// rust-toolchain.toml is the only source of the Rust toolchain version and components.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { test } from "vitest";

import { RUST_VERSION } from "./rust-toolchain.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Tracked files matching the given pathspecs, relative to the repository root. */
function trackedFiles(...pathspecs) {
  return execFileSync("git", ["ls-files", "-z", "--", ...pathspecs], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
}

/** Workflow and composite action sources under `.github`. */
function ciSources() {
  return trackedFiles(".github/**/*.yml", ".github/**/*.yaml").map((path) => ({
    path,
    source: readFileSync(new URL(path, `file://${REPO_ROOT}`), "utf8"),
  }));
}

test("CI installs Rust only through setup-rust, which reads rust-toolchain.toml", () => {
  const setupRust = readFileSync(
    new URL("../../.github/actions/setup-rust/action.yml", import.meta.url),
    "utf8",
  );
  assert.match(setupRust, /^\s*rustup toolchain install\s*$/m);

  for (const { path, source } of ciSources()) {
    assert.doesNotMatch(source, /dtolnay\/rust-toolchain|actions-rs\/toolchain/, path);
    assert.doesNotMatch(source, /rust-components|^\s*components:/m, path);
    for (const [line] of source.matchAll(
      /rustup (?:toolchain install|default|target add|component add).*/g,
    )) {
      if (line.startsWith("rustup default")) continue;
      assert.doesNotMatch(line, /--toolchain|toolchain install \S/, `${path}: ${line}`);
    }
  }
});

test("only rust-toolchain.toml names the pinned Rust version outside docs", () => {
  const holders = execFileSync(
    "git",
    ["grep", "-l", "-F", "-e", RUST_VERSION, "--", ".", ":!docs/**", ":!*.md"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);
  assert.deepEqual(holders, ["rust-toolchain.toml"]);
});
