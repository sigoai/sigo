import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, test } from "vitest";

const GUARD = fileURLToPath(new URL("rust-invariants.mjs", import.meta.url));
const FORBID = "#![forbid(unsafe_code)]\n";
const PLATFORM_DENIES =
  "#![deny(clippy::undocumented_unsafe_blocks)]\n#![deny(unsafe_op_in_unsafe_fn)]\n";
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A workspace that satisfies every rule; `files` adds or replaces sources. */
function check(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "sigo-rust-invariants-"));
  roots.push(root);
  const sources = {
    "crates/sigo-platform/Cargo.toml": "",
    "crates/sigo-platform/src/lib.rs": `//! Quarantine.\n\n${PLATFORM_DENIES}\npub mod fd;\n`,
    "crates/sigo-platform/tests/fd.rs": "fn raw() { unsafe { close(3) } }\n",
    "crates/sigo/Cargo.toml": "",
    "crates/sigo/src/lib.rs": FORBID,
    "crates/sigo/src/main.rs": `#![cfg_attr(
    not(all(target_os = "linux", target_env = "musl")),
    forbid(unsafe_code)
)]
fn main() { unsafe { configure() } }
`,
    "crates/sigo-store/Cargo.toml": "",
    "crates/sigo-store/src/lib.rs": `//! Storage.\n\n${FORBID}\npub mod db;\n`,
    "crates/sigo-store/tests/db.rs": "#[test]\nfn opens() {}\n",
    ...files,
  };
  for (const [path, source] of Object.entries(sources)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  const { status, stderr } = spawnSync(process.execPath, [GUARD, root], { encoding: "utf8" });
  return { status, stderr };
}

test("a workspace that follows every rule passes silently", () => {
  assert.deepEqual(check(), { status: 0, stderr: "" });
});

test("the repository follows every rule", () => {
  const { status, stderr } = spawnSync(process.execPath, [GUARD], { encoding: "utf8" });
  assert.deepEqual({ status, stderr }, { status: 0, stderr: "" });
});

test.each([
  ["a library", "crates/sigo-store/src/lib.rs", "pub mod db;\n"],
  ["a binary", "crates/sigo-store/src/main.rs", "fn main() {}\n"],
  ["a secondary binary", "crates/sigo-store/src/bin/tool.rs", "fn main() {}\n"],
  ["a secondary binary directory", "crates/sigo-store/src/bin/tool/main.rs", "fn main() {}\n"],
  ["the sigo library", "crates/sigo/src/lib.rs", "pub fn run() {}\n"],
])("%s without forbid(unsafe_code) fails", (_name, path, source) => {
  const { status, stderr } = check({ [path]: source });
  assert.equal(status, 1);
  assert.ok(stderr.includes(`${path}:1: crate root must declare #![forbid(unsafe_code)]`), stderr);
});

test.each([
  ["a comment", "// #![forbid(unsafe_code)]\n"],
  ["a doc comment", "//! `#![forbid(unsafe_code)]`\n"],
  ["a block comment", "/*\n#![forbid(unsafe_code)]\n*/\n"],
  ["the weaker deny", "#![deny(unsafe_code)]\n"],
])("%s does not count as the attribute", (_name, source) => {
  const { status, stderr } = check({ "crates/sigo-store/src/lib.rs": source });
  assert.equal(status, 1);
  assert.match(stderr, /crates\/sigo-store\/src\/lib\.rs:1: /);
});

test("sigo-platform must carry both unsafe hygiene denies", () => {
  for (const attribute of PLATFORM_DENIES.trim().split("\n")) {
    const source = PLATFORM_DENIES.replace(`${attribute}\n`, "");
    const { status, stderr } = check({ "crates/sigo-platform/src/lib.rs": source });
    assert.equal(status, 1);
    assert.ok(stderr.includes(`must declare ${attribute}`), stderr);
  }
});

test("the sigo binary may use unsafe only on Linux musl", () => {
  const { status, stderr } = check({ "crates/sigo/src/main.rs": "fn main() {}\n" });
  assert.equal(status, 1);
  assert.match(stderr, /crates\/sigo\/src\/main\.rs:1: crate root must declare #!\[cfg_attr/);
});

test.each(["tests/db.rs", "tests/support/mod.rs", "examples/demo.rs", "benches/db.rs", "build.rs"])(
  "unsafe code in %s fails with its line",
  (target) => {
    const path = `crates/sigo-store/${target}`;
    const { status, stderr } = check({ [path]: "fn stop() {\n    unsafe { kill(1, 9) };\n}\n" });
    assert.equal(status, 1);
    assert.ok(stderr.includes(`${path}:2: use a safe sigo-platform function`), stderr);
  },
);

test("the word unsafe in comments and literals is not unsafe code", () => {
  const source = `// unsafe { }
/* unsafe { } */
const QUOTE: char = '"';
const TEXT: &str = "unsafe { \\" }";
const RAW: &str = r#"unsafe " { }"#;
`;
  assert.equal(check({ "crates/sigo-store/tests/db.rs": source }).status, 0);
});

test("a URL literal does not hide unsafe code after it", () => {
  const source = `const URL: &str = "https://sigo.test"; fn raw() { unsafe { f() } }\n`;
  assert.equal(check({ "crates/sigo-store/tests/db.rs": source }).status, 1);
});
