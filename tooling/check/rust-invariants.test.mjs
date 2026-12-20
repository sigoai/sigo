import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, test, vi } from "vitest";

// Every case spawns Node (and `cargo metadata` for the repository test), which can take >5s under CI load.
vi.setConfig({ testTimeout: 60_000 });

const GUARD = fileURLToPath(new URL("rust-invariants.mjs", import.meta.url));
const FORBID = "#![forbid(unsafe_code)]\n";
const PLATFORM_DENIES =
  "#![deny(clippy::undocumented_unsafe_blocks)]\n#![deny(unsafe_op_in_unsafe_fn)]\n";
const WORKSPACE_MANIFEST = `[workspace]
resolver = "3"
members = ["crates/*"]

[workspace.lints.clippy]
unwrap_used = "deny"

[workspace.dependencies]
libc = "0.2"
serde = "1"
`;
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A crate manifest with workspace lints; `extra` adds tables before `[lints]`. */
function crateManifest(name = "sigo-store", extra = "") {
  return `[package]
name = "${name}"
version = "0.1.0"
edition = "2024"
${extra}
[lints]
workspace = true
`;
}

/** A workspace that satisfies every rule; `files` adds or replaces sources. */
function check(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "sigo-rust-invariants-"));
  roots.push(root);
  const sources = {
    "Cargo.toml": WORKSPACE_MANIFEST,
    "crates/sigo-platform/Cargo.toml": crateManifest("sigo-platform"),
    "crates/sigo-platform/src/lib.rs": `//! Quarantine.\n\n${PLATFORM_DENIES}\npub mod fd;\n`,
    "crates/sigo-platform/tests/fd.rs": "fn raw() { unsafe { close(3) } }\n",
    "crates/sigo/Cargo.toml": crateManifest("sigo"),
    "crates/sigo/src/lib.rs": FORBID,
    "crates/sigo/src/main.rs": `#![cfg_attr(
    not(all(target_os = "linux", target_env = "musl")),
    forbid(unsafe_code)
)]
fn main() { unsafe { configure() } }
`,
    "crates/sigo-store/Cargo.toml": crateManifest("sigo-store"),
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

test.each([
  ["missing", '[package]\nname = "sigo-store"\nversion = "0.1.0"\nedition = "2024"\n'],
  [
    "disabled",
    '[package]\nname = "sigo-store"\nversion = "0.1.0"\nedition = "2024"\n\n[lints]\nworkspace = false\n',
  ],
  [
    "an interim lint table",
    '[package]\nname = "sigo-store"\nversion = "0.1.0"\nedition = "2024"\n\n[lints.clippy]\nunwrap_used = "deny"\n',
  ],
])("a crate manifest with %s workspace lints fails", (_name, manifest) => {
  const { status, stderr } = check({ "crates/sigo-store/Cargo.toml": manifest });
  assert.equal(status, 1);
  assert.ok(
    stderr.includes(
      "crates/sigo-store/Cargo.toml:1: Cargo.toml must declare [lints] workspace = true",
    ),
    stderr,
  );
});

test("a crate manifest inheriting workspace dependencies passes", () => {
  const manifest = crateManifest(
    "sigo-store",
    `[dependencies]
serde = { workspace = true, features = [
  "derive",
] }

[dev-dependencies]
libc.workspace = true
`,
  );
  const { status, stderr } = check({ "crates/sigo-store/Cargo.toml": manifest });
  assert.equal(status, 0, stderr);
});

test.each([
  [
    "a direct version",
    '[dependencies]\nserde = "1"\n',
    "dependency 'serde' must inherit from [workspace.dependencies]",
  ],
  [
    "a direct version in a table",
    '[dependencies]\nserde = { version = "1" }\n',
    "dependency 'serde' must inherit from [workspace.dependencies]",
  ],
  [
    "a path dependency",
    '[dependencies]\nserde = { path = "../serde" }\n',
    "dependency 'serde' must inherit from [workspace.dependencies]",
  ],
  [
    "a dev dependency",
    '[dev-dependencies]\nserde = "1"\n',
    "dependency 'serde' must inherit from [workspace.dependencies]",
  ],
  [
    "a target dependency",
    "[target.'cfg(unix)'.dependencies]\nlibc = \"0.2\"\n",
    "dependency 'libc' must inherit from [workspace.dependencies]",
  ],
  [
    "an unlisted workspace dependency",
    "[dependencies]\nunknown.workspace = true\n",
    "dependency 'unknown' is not listed in [workspace.dependencies]",
  ],
])("a crate manifest declaring %s fails", (_name, extra, message) => {
  const { status, stderr } = check({
    "crates/sigo-store/Cargo.toml": crateManifest("sigo-store", extra),
  });
  assert.equal(status, 1);
  assert.ok(stderr.includes(message), stderr);
  assert.match(stderr, /crates\/sigo-store\/Cargo\.toml:\d+: /);
});

test("a dependency subtable inherits workspace versions", () => {
  const manifest = crateManifest(
    "sigo-store",
    '[dependencies.serde]\nworkspace = true\nfeatures = ["derive"]\n',
  );
  const { status, stderr } = check({ "crates/sigo-store/Cargo.toml": manifest });
  assert.equal(status, 0, stderr);
});

test("a dependency subtable with a direct version fails", () => {
  const manifest = crateManifest("sigo-store", '[dependencies.serde]\nversion = "1"\n');
  const { status, stderr } = check({ "crates/sigo-store/Cargo.toml": manifest });
  assert.equal(status, 1);
  assert.ok(
    stderr.includes("dependency 'serde' must inherit from [workspace.dependencies]"),
    stderr,
  );
});

test("array tables after dependencies and quoted or subtable workspace dependencies pass", () => {
  const workspace = `${WORKSPACE_MANIFEST}
[workspace.dependencies.thiserror]
version = "2"
`;
  const manifest = crateManifest(
    "sigo-store",
    `[dependencies]
"serde".workspace = true
thiserror.workspace = true

[[bin]]
name = "store-tool"
path = "src/bin/store_tool.rs"
`,
  );
  const { status, stderr } = check({
    "Cargo.toml": workspace,
    "crates/sigo-store/Cargo.toml": manifest,
    "crates/sigo-store/src/bin/store_tool.rs": `${FORBID}fn main() {}\n`,
  });
  assert.equal(status, 0, stderr);
});

test("every native crate manifest is checked", () => {
  const { status, stderr } = check({
    "crates/sigo/Cargo.toml": '[package]\nname = "sigo"\nversion = "0.1.0"\nedition = "2024"\n',
  });
  assert.equal(status, 1);
  assert.ok(
    stderr.includes("crates/sigo/Cargo.toml:1: Cargo.toml must declare [lints] workspace = true"),
    stderr,
  );
});

test("Result<..., String> in production code fails", () => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}pub fn load() -> Result<(), String> { Ok(()) }\n`,
  });
  assert.equal(status, 1);
  assert.ok(
    stderr.includes(
      "crates/sigo-store/src/lib.rs:2: production code must not return Result<..., String>",
    ),
    stderr,
  );
});

test("qualified and multiline Result<..., String> signatures in modules fail", () => {
  const lib = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}pub fn load() -> std::result::Result<(), String> { Ok(()) }\n`,
  });
  assert.equal(lib.status, 1);
  assert.ok(lib.stderr.includes("crates/sigo-store/src/lib.rs:2:"), lib.stderr);

  const module = check({
    "crates/sigo-store/src/db.rs": `pub fn load() -> Result<
    Option<String>,
    String,
> {
    Ok(None)
}
`,
  });
  assert.equal(module.status, 1);
  assert.ok(module.stderr.includes("crates/sigo-store/src/db.rs:1:"), module.stderr);

  const commented = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}pub fn load() -> Result<(), /* failure */ String> { Ok(()) }\n`,
  });
  assert.equal(commented.status, 1);
  assert.ok(commented.stderr.includes("crates/sigo-store/src/lib.rs:2:"), commented.stderr);

  const turbofish = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}pub fn load() { let _ = Result::<(), std::string::\nString>::Ok(()); }\n`,
  });
  assert.equal(turbofish.status, 1);
  assert.ok(turbofish.stderr.includes("crates/sigo-store/src/lib.rs:2:"), turbofish.stderr);
});

test("Result<..., String> inside cfg(test) items passes", () => {
  const source = `${FORBID}#[cfg(test)]
mod tests {
    fn helper() -> Result<(), String> {
        Ok(())
    }
}

#[cfg(all(test, unix))]
mod unix_tests {
    fn helper() -> Result<Option<String>, String> {
        Ok(None)
    }
}

#[cfg(all(test, not(windows)))]
mod non_windows_tests {
    fn helper() -> Result<(), String> {
        Ok(())
    }
}
`;
  const { status, stderr } = check({ "crates/sigo-store/src/lib.rs": source });
  assert.equal(status, 0, stderr);
});

test.each([
  ["not(test)", "#[cfg(not(test))]\npub fn load() -> Result<(), String> { Ok(()) }\n"],
  [
    "all(unix, not(test))",
    "#[cfg(all(unix, not(test)))]\npub fn load() -> Result<(), String> { Ok(()) }\n",
  ],
  ["any(test, unix)", "#[cfg(any(test, unix))]\npub fn load() -> Result<(), String> { Ok(()) }\n"],
])("Result<..., String> under production cfg %s fails", (_name, snippet) => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}${snippet}`,
  });
  assert.equal(status, 1);
  assert.ok(stderr.includes("crates/sigo-store/src/lib.rs:3:"), stderr);
});

test("external cfg(test) module files are treated as test code", () => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}pub mod db;\n#[cfg(test)]\nmod lib_tests;\n`,
    "crates/sigo-store/src/db.rs": "pub fn open() {}\n#[cfg(test)]\nmod prop_tests;\n",
    "crates/sigo-store/src/lib_tests.rs":
      "#![allow(clippy::unwrap_used)]\nfn helper() -> Result<(), String> { Ok(()) }\n",
    "crates/sigo-store/src/db/prop_tests.rs":
      "#![allow(clippy::expect_used)]\nfn helper() -> Result<(), String> { Ok(()) }\n",
  });
  assert.equal(status, 0, stderr);
});

test("a String in the Ok type and non-String errors pass", () => {
  const source = `${FORBID}pub fn load() -> Result<Option<String>, &'static str> { Ok(None) }
pub fn other() -> Option<Result<String, ()>> { Some(Ok(String::new())) }
`;
  const { status, stderr } = check({ "crates/sigo-store/src/lib.rs": source });
  assert.equal(status, 0, stderr);
});

test("Result<..., String> in comments and literals does not count", () => {
  const source = `${FORBID}// pub fn old() -> Result<(), String> { Ok(()) }
/* pub fn old() -> Result<(), String> { Ok(()) } */
const TEXT: &str = "Result<(), String>";
const RAW: &str = r#"Result<Option<String>, String>"#;
`;
  const { status, stderr } = check({ "crates/sigo-store/src/lib.rs": source });
  assert.equal(status, 0, stderr);
});

test.each([
  ["clippy::unwrap_used", "#![allow(clippy::unwrap_used)]\n"],
  ["clippy::expect_used", "#![allow(clippy::expect_used)]\n"],
  ["clippy::panic", "#![allow(clippy::panic)]\n"],
  ["multiple panic lints", "#![allow(clippy::expect_used, clippy::panic)]\n"],
  ["a cfg_attr allow", "#![cfg_attr(not(test), allow(clippy::unwrap_used))]\n"],
])("a crate-level allow for %s fails", (_name, attribute) => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}${attribute}pub mod db;\n`,
  });
  assert.equal(status, 1);
  assert.ok(
    stderr.includes(
      "crates/sigo-store/src/lib.rs:2: production code must not declare #![allow(...)]",
    ),
    stderr,
  );
});

test("a module-level inner allow or expect fails", () => {
  const allow = check({
    "crates/sigo-store/src/db.rs": "#![allow(clippy::panic)]\npub fn load() {}\n",
  });
  assert.equal(allow.status, 1);
  assert.ok(
    allow.stderr.includes(
      "crates/sigo-store/src/db.rs:1: production code must not declare #![allow(...)]",
    ),
    allow.stderr,
  );

  const expect = check({
    "crates/sigo-store/src/db.rs":
      '#! [expect(clippy::expect_used, reason = "crate wide")]\npub fn load() {}\n',
  });
  assert.equal(expect.status, 1);
  assert.ok(
    expect.stderr.includes(
      "crates/sigo-store/src/db.rs:1: production code must not declare #![expect(...)]",
    ),
    expect.stderr,
  );
});

test("local expect reasons and test-only allows pass", () => {
  const source = `${FORBID}#[expect(clippy::expect_used, reason = "static invariant")]
pub fn load() -> &'static str { "ok" }

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
}

const TEXT: &str = "#![allow(clippy::unwrap_used)]";
// #![allow(clippy::panic)]
`;
  const { status, stderr } = check({ "crates/sigo-store/src/lib.rs": source });
  assert.equal(status, 0, stderr);
});

test("allowing or denying other lints passes", () => {
  const source = `${FORBID}#![allow(dead_code)]
#![deny(clippy::unwrap_used)]
pub mod db;
`;
  const { status, stderr } = check({ "crates/sigo-store/src/lib.rs": source });
  assert.equal(status, 0, stderr);
});

test("domain_codes.json and generated sigo-types codes.rs must stay in sync", () => {
  const validJson = `${JSON.stringify({ codes: ["alpha_error", "beta_error"] }, null, 2)}\n`;
  const missingRust = check({
    "proto/sigo/rpc/v1/domain_codes.json": validJson,
  });
  assert.equal(missingRust.status, 1);
  assert.ok(
    missingRust.stderr.includes("crates/sigo-types/src/error/codes.rs:1: missing"),
    missingRust.stderr,
  );

  const driftedRust = check({
    "proto/sigo/rpc/v1/domain_codes.json": validJson,
    "crates/sigo-types/src/error/codes.rs": 'pub const ALPHA_ERROR: &str = "alpha_error";\n',
  });
  assert.equal(driftedRust.status, 1);
  assert.ok(driftedRust.stderr.includes("out of sync"), driftedRust.stderr);

  const unsortedJson = check({
    "proto/sigo/rpc/v1/domain_codes.json": JSON.stringify({ codes: ["beta_error", "alpha_error"] }),
  });
  assert.equal(unsortedJson.status, 1);
  assert.ok(unsortedJson.stderr.includes("sorted alphabetically"), unsortedJson.stderr);

  const duplicateJson = check({
    "proto/sigo/rpc/v1/domain_codes.json": JSON.stringify({
      codes: ["alpha_error", "alpha_error"],
    }),
  });
  assert.equal(duplicateJson.status, 1);
  assert.ok(duplicateJson.stderr.includes("duplicate domain code"), duplicateJson.stderr);

  const driftedTs = check({
    "proto/sigo/rpc/v1/domain_codes.json": validJson,
    "crates/sigo-types/src/error/codes.rs": [
      "// @generated from proto/sigo/rpc/v1/domain_codes.json by tooling/check/domain-codes.mjs.",
      "// Do not edit by hand; run `node tooling/check/domain-codes.mjs --write`.",
      "",
      "//! Canonical Sigo domain error codes (ADR-0081 section 5).",
      "",
      'pub const ALPHA_ERROR: &str = "alpha_error";',
      'pub const BETA_ERROR: &str = "beta_error";',
      "",
      "/// Every canonical domain error code in sorted order.",
      "pub const ALL: &[&str] = &[",
      "    ALPHA_ERROR,",
      "    BETA_ERROR,",
      "];",
      "",
    ].join("\n"),
    "packages/daemon-protocol/src/gen/domain-codes.ts":
      "export const DOMAIN_CODES = {} as const;\n",
  });
  assert.equal(driftedTs.status, 1);
  assert.ok(
    driftedTs.stderr.includes("packages/daemon-protocol/src/gen/domain-codes.ts:1: out of sync"),
    driftedTs.stderr,
  );
});

test.each([
  ["tokio::spawn(", "pub fn run() { tokio::spawn(async {}); }\n"],
  ["tokio::task::spawn(", "pub fn run() { tokio::task::spawn(async {}); }\n"],
  ["::tokio::spawn(", "pub fn run() { ::tokio::spawn(async {}); }\n"],
  ["turbofish tokio::spawn::<()>(", "pub fn run() { tokio::spawn::<()>(async {}); }\n"],
  ["spaced tokio :: task :: spawn (", "pub fn run() { tokio :: task :: spawn (async {}); }\n"],
])("bare %s in production code fails", (_name, snippet) => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}${snippet}`,
  });
  assert.equal(status, 1);
  assert.ok(
    stderr.includes(
      "crates/sigo-store/src/lib.rs:2: production code must not call bare tokio::spawn",
    ),
    stderr,
  );
});

test("TaskTracker, JoinSet, spawn_blocking, comments, literals, and cfg(test) spawns pass", () => {
  const source = `${FORBID}// tokio::spawn(async {});
/* tokio::task::spawn(async {}); */
const TEXT: &str = "tokio::spawn(async {})";
const RAW: &str = r#"tokio::task::spawn(async {})"#;

pub fn tracked(tracker: &TaskTracker, set: &mut JoinSet<()>) {
    tracker.spawn(async {});
    TaskTracker::spawn(tracker, async {});
    set.spawn(async {});
    JoinSet::spawn(set, async {});
    let _ = tokio::task::spawn_blocking(|| {});
    let _ = tokio::spawn_blocking(|| {});
}

#[cfg(test)]
mod tests {
    fn helper() {
        let _ = tokio::spawn(async {});
        let _ = tokio::task::spawn(async {});
    }
}

#[cfg(all(test, unix))]
mod unix_tests {
    fn helper() {
        let _ = tokio::spawn(async {});
    }
}
`;
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${source}\n#[cfg(test)]\nmod external_tests;\n`,
    "crates/sigo-store/src/external_tests.rs": "fn helper() { let _ = tokio::spawn(async {}); }\n",
  });
  assert.equal(status, 0, stderr);
});

test.each([
  ["not(test)", "#[cfg(not(test))]\npub fn run() { tokio::spawn(async {}); }\n"],
  ["any(test, unix)", "#[cfg(any(test, unix))]\npub fn run() { tokio::task::spawn(async {}); }\n"],
])("bare tokio::spawn under production cfg %s fails", (_name, snippet) => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}${snippet}`,
  });
  assert.equal(status, 1);
  assert.ok(stderr.includes("crates/sigo-store/src/lib.rs:3:"), stderr);
});

test("localized sigo-allow-raw-spawn requires a non-empty reason", () => {
  const above = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}pub fn run() {\n    // sigo-allow-raw-spawn: top-level OS signal adapter\n    tokio::spawn(async {});\n}\n`,
  });
  assert.equal(above.status, 0, above.stderr);

  const inline = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}pub fn run() {\n    tokio::spawn(async {}); // sigo-allow-raw-spawn: top-level signal adapter\n}\n`,
  });
  assert.equal(inline.status, 0, inline.stderr);

  const emptyReason = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}pub fn run() {\n    // sigo-allow-raw-spawn:\n    tokio::spawn(async {});\n}\n`,
  });
  assert.equal(emptyReason.status, 1);
  assert.ok(emptyReason.stderr.includes("crates/sigo-store/src/lib.rs:4:"), emptyReason.stderr);
});

test("raw spawn is rejected strictly once the ratchet is removed", () => {
  const twoSpawns = `${FORBID}pub fn run() {\n    tokio::spawn(async {});\n    tokio::task::spawn(async {});\n}\n`;
  const rejected = check({ "crates/sigo-store/src/lib.rs": twoSpawns });
  assert.equal(rejected.status, 1);
  assert.ok(
    rejected.stderr.includes(
      "crates/sigo-store/src/lib.rs:3: production code must not call bare tokio::spawn",
    ),
    rejected.stderr,
  );
  assert.ok(
    rejected.stderr.includes(
      "crates/sigo-store/src/lib.rs:4: production code must not call bare tokio::spawn",
    ),
    rejected.stderr,
  );
});

/** Builds a synthetic multi-crate workspace with workspace path dependencies for Cargo DAG tests. */
function checkDag(crateDefs) {
  const workspaceDeps = Object.keys(crateDefs)
    .map((name) => `${name} = { version = "0.1.0", path = "crates/${name}" }`)
    .join("\n");
  const files = {
    "Cargo.toml": `${WORKSPACE_MANIFEST}${workspaceDeps}\n`,
  };
  if ("sigo-types" in crateDefs) {
    files["proto/sigo/rpc/v1/domain_codes.json"] =
      `${JSON.stringify({ codes: ["alpha_error"] }, null, 2)}\n`;
    files["crates/sigo-types/src/error/codes.rs"] = [
      "// @generated from proto/sigo/rpc/v1/domain_codes.json by tooling/check/domain-codes.mjs.",
      "// Do not edit by hand; run `node tooling/check/domain-codes.mjs --write`.",
      "",
      "//! Canonical Sigo domain error codes (ADR-0081 section 5).",
      "",
      'pub const ALPHA_ERROR: &str = "alpha_error";',
      "",
      "/// Every canonical domain error code in sorted order.",
      "pub const ALL: &[&str] = &[",
      "    ALPHA_ERROR,",
      "];",
      "",
    ].join("\n");
  }
  for (const [name, deps] of Object.entries(crateDefs)) {
    const depLines =
      deps.length > 0
        ? `[dependencies]\n${deps.map((d) => `${d}.workspace = true`).join("\n")}\n`
        : "";
    files[`crates/${name}/Cargo.toml`] = crateManifest(name, depLines);
    if (name === "sigo-platform") {
      files[`crates/${name}/src/lib.rs`] = `${PLATFORM_DENIES}\n`;
    } else if (name !== "sigo") {
      files[`crates/${name}/src/lib.rs`] = FORBID;
    }
  }
  return check(files);
}

test("Cargo DAG allows downward edges and ADR-0082 allowlisted intra-layer edges", () => {
  const result = checkDag({
    "sigo-types": [],
    "sigo-platform": ["sigo-types"],
    "sigo-channel": ["sigo-types"],
    "sigo-rpc": ["sigo-channel", "sigo-types"],
    "sigo-store": ["sigo-types", "sigo-platform"],
    "sigo-protocol": ["sigo-rpc", "sigo-types"],
    "sigo-host-core": ["sigo-protocol", "sigo-store", "sigo-platform", "sigo-types"],
    "sigo-terminal-streams": ["sigo-host-core"],
    "sigo-workbench": ["sigo-terminal-streams", "sigo-host-core"],
    "sigo-inbox": ["sigo-host-core"],
    "sigo-notifications": ["sigo-inbox", "sigo-host-core"],
    "sigo-model-access": ["sigo-host-core"],
    "sigo-connectors": ["sigo-host-core"],
    "sigo-routines": ["sigo-host-core"],
    "sigo-skills": ["sigo-host-core"],
    "sigo-bots": [
      "sigo-model-access",
      "sigo-connectors",
      "sigo-routines",
      "sigo-skills",
      "sigo-host-core",
    ],
    "sigo-daemon": ["sigo-workbench", "sigo-notifications", "sigo-host-core"],
    "sigo-runtime": ["sigo-bots", "sigo-host-core"],
    "sigo-cli": ["sigo-host-core", "sigo-inbox"],
    sigo: ["sigo-cli", "sigo-daemon", "sigo-runtime", "sigo-host-core"],
  });
  assert.equal(result.status, 0, result.stderr);
});

test.each([
  [
    "upward Layer 0 -> Layer 1",
    { "sigo-types": ["sigo-store"], "sigo-store": [] },
    "sigo-types -> sigo-store",
  ],
  [
    "upward Layer 1 -> Layer 2",
    { "sigo-store": ["sigo-host-core"], "sigo-host-core": [] },
    "sigo-store -> sigo-host-core",
  ],
  [
    "upward Layer 2 -> Layer 3",
    { "sigo-host-core": ["sigo-access"], "sigo-access": [] },
    "sigo-host-core -> sigo-access",
  ],
  [
    "upward Layer 3 -> Layer 4",
    { "sigo-access": ["sigo-daemon"], "sigo-daemon": [] },
    "sigo-access -> sigo-daemon",
  ],
  [
    "disallowed Layer 1 sibling",
    { "sigo-store": ["sigo-channel"], "sigo-channel": [] },
    "sigo-store -> sigo-channel",
  ],
  [
    "reversed Layer 2 sibling",
    { "sigo-protocol": ["sigo-host-core"], "sigo-host-core": [] },
    "sigo-protocol -> sigo-host-core",
  ],
  [
    "disallowed Layer 3 sibling",
    { "sigo-access": ["sigo-notifications"], "sigo-notifications": [] },
    "sigo-access -> sigo-notifications",
  ],
  [
    "reversed Layer 3 allowlisted edge",
    { "sigo-inbox": ["sigo-notifications"], "sigo-notifications": [] },
    "sigo-inbox -> sigo-notifications",
  ],
  [
    "forbidden sigo-daemon -> sigo-runtime",
    { "sigo-daemon": ["sigo-runtime"], "sigo-runtime": [] },
    "sigo-daemon -> sigo-runtime",
  ],
  [
    "forbidden sigo-daemon -> sigo-bots",
    { "sigo-daemon": ["sigo-bots"], "sigo-bots": [] },
    "sigo-daemon -> sigo-bots",
  ],
  [
    "forbidden sigo-daemon -> runtime domain",
    { "sigo-daemon": ["sigo-model-access"], "sigo-model-access": [] },
    "sigo-daemon -> sigo-model-access",
  ],
  [
    "forbidden sigo-daemon -> sigo-cli",
    { "sigo-daemon": ["sigo-cli"], "sigo-cli": [] },
    "sigo-daemon -> sigo-cli",
  ],
  [
    "forbidden sigo-cli -> sigo-daemon",
    { "sigo-cli": ["sigo-daemon"], "sigo-daemon": [] },
    "sigo-cli -> sigo-daemon",
  ],
  [
    "forbidden sigo-cli -> sigo-runtime",
    { "sigo-cli": ["sigo-runtime"], "sigo-runtime": [] },
    "sigo-cli -> sigo-runtime",
  ],
  [
    "forbidden sigo-runtime -> sigo-daemon",
    { "sigo-runtime": ["sigo-daemon"], "sigo-daemon": [] },
    "sigo-runtime -> sigo-daemon",
  ],
  [
    "forbidden sigo-runtime -> sigo-cli",
    { "sigo-runtime": ["sigo-cli"], "sigo-cli": [] },
    "sigo-runtime -> sigo-cli",
  ],
])("Cargo DAG rejects %s", (_name, crateDefs, expectedEdge) => {
  const { status, stderr } = checkDag(crateDefs);
  assert.equal(status, 1);
  assert.ok(stderr.includes(expectedEdge), stderr);
});

test("Cargo DAG rejects unclassified native crates", () => {
  const { status, stderr } = checkDag({ "sigo-mystery": [] });
  assert.equal(status, 1);
  assert.ok(stderr.includes("sigo-mystery"), stderr);
});

test("Cargo DAG rejects forbidden edges without any ratchet escape", async () => {
  const { validateCargoDagGraph } = await import("./rust-invariants.mjs");
  const graph = {
    crates: [
      { name: "sigo-store", manifest: "crates/sigo-store/Cargo.toml", deps: ["sigo-channel"] },
      { name: "sigo-channel", manifest: "crates/sigo-channel/Cargo.toml", deps: [] },
    ],
  };
  const violations = validateCargoDagGraph(graph);
  assert.equal(violations.length, 1);
  assert.ok(
    violations[0].includes("Cargo DAG violation 'sigo-store -> sigo-channel'"),
    violations[0],
  );
});

test.each([
  ["pub mod store", "pub mod store;\n", "pub mod store"],
  ["pub mod rpc", "pub mod rpc;\n", "pub mod rpc"],
  ["pub mod store block", "pub mod store { pub fn open() {} }\n", "pub mod store"],
])("Layer 3 crate lib.rs exporting %s fails the facade guard", (_name, snippet, expected) => {
  const { status, stderr } = check({
    "crates/sigo-inbox/Cargo.toml": crateManifest("sigo-inbox"),
    "crates/sigo-inbox/src/lib.rs": `${FORBID}${snippet}`,
  });
  assert.equal(status, 1);
  assert.ok(stderr.includes(`Layer 3 crate lib.rs must not export '${expected}'`), stderr);
});

test("Layer 3 facade guard allows private modules and public domain facades", () => {
  const { status, stderr } = check({
    "crates/sigo-inbox/Cargo.toml": crateManifest("sigo-inbox"),
    "crates/sigo-inbox/src/lib.rs": `${FORBID}mod store;\npub mod settings;\npub fn schema_plan() {}\n`,
  });
  assert.equal(status, 0, stderr);
});

test("facade guard does not restrict Layer 1 or Layer 4 crate roots", () => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${FORBID}pub mod store;\n`,
    "crates/sigo-daemon/Cargo.toml": crateManifest("sigo-daemon"),
    "crates/sigo-daemon/src/lib.rs": `${FORBID}pub mod rpc;\n`,
  });
  assert.equal(status, 0, stderr);
});

// ---------------------------------------------------------------------------
// ADR-0087 section 10 guardrails (Desktop NSH skeleton, client & machine crates)

/** Workspace with registry dependencies but no `apps/desktop/ext` member, so `cargo metadata` succeeds. */
const WORKSPACE_WITH_REGISTRY_DEPS = `${WORKSPACE_MANIFEST}nsh-core = "0.10.1"\ntokio = "1"\nreqwest = "0.12"\n`;
const WORKSPACE_WITH_NATIVE = WORKSPACE_WITH_REGISTRY_DEPS.replace(
  'members = ["crates/*"]',
  'members = ["crates/*", "apps/desktop/ext/*"]',
);

test("sigo-native in apps/desktop/ext is scanned for root denies, unsafe quarantine, and manifest governance", () => {
  // Missing unsafe hygiene denies on sigo-native root fails.
  const missingDenies = check({
    "Cargo.toml": WORKSPACE_WITH_NATIVE,
    "apps/desktop/ext/sigo-native/Cargo.toml": crateManifest(
      "sigo-native",
      "[dependencies]\nnsh-core = { workspace = true }\n",
    ),
    "apps/desktop/ext/sigo-native/src/lib.rs": "pub fn init() {}\n",
  });
  assert.equal(missingDenies.status, 1);
  assert.ok(
    missingDenies.stderr.includes(
      "apps/desktop/ext/sigo-native/src/lib.rs:1: crate root must declare",
    ),
    missingDenies.stderr,
  );

  // `unsafe` inside non-AppKit sigo-native module fails.
  const leakedUnsafe = check({
    "Cargo.toml": WORKSPACE_WITH_NATIVE,
    "apps/desktop/ext/sigo-native/Cargo.toml": crateManifest(
      "sigo-native",
      "[dependencies]\nnsh-core = { workspace = true }\n",
    ),
    "apps/desktop/ext/sigo-native/src/lib.rs": `${PLATFORM_DENIES}mod state;\n`,
    "apps/desktop/ext/sigo-native/src/state.rs": "pub fn bad() { unsafe {} }\n",
  });
  assert.equal(leakedUnsafe.status, 1);
  assert.ok(
    leakedUnsafe.stderr.includes(
      "apps/desktop/ext/sigo-native/src/state.rs:1: unsafe in sigo-native is quarantined",
    ),
    leakedUnsafe.stderr,
  );

  // `unsafe` inside designated AppKit module passes.
  const quarantinedUnsafe = check({
    "Cargo.toml": WORKSPACE_WITH_NATIVE,
    "apps/desktop/ext/sigo-native/Cargo.toml": crateManifest(
      "sigo-native",
      "[dependencies]\nnsh-core = { workspace = true }\n",
    ),
    "apps/desktop/ext/sigo-native/src/lib.rs": `${PLATFORM_DENIES}mod appkit;\n`,
    "apps/desktop/ext/sigo-native/src/appkit/pane_surface.rs":
      "// SAFETY: AppKit view pointer.\npub fn mount() { unsafe {} }\n",
  });
  assert.equal(quarantinedUnsafe.status, 0, quarantinedUnsafe.stderr);
});

test("sigo-vt-sys requires unsafe hygiene denies while sigo-terminal-client forbids unsafe", () => {
  const missingVtDenies = check({
    "crates/sigo-vt-sys/Cargo.toml": crateManifest("sigo-vt-sys"),
    "crates/sigo-vt-sys/src/lib.rs": "pub fn ffi() {}\n",
  });
  assert.equal(missingVtDenies.status, 1);
  assert.ok(
    missingVtDenies.stderr.includes("crates/sigo-vt-sys/src/lib.rs:1: crate root must declare"),
    missingVtDenies.stderr,
  );

  const clientUnsafe = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": "pub fn open() {}\n",
  });
  assert.equal(clientUnsafe.status, 1);
  assert.ok(
    clientUnsafe.stderr.includes(
      "crates/sigo-terminal-client/src/lib.rs:1: crate root must declare #![forbid(unsafe_code)]",
    ),
    clientUnsafe.stderr,
  );
});

test("nsh* crates are rejected outside apps/desktop/ext/sigo-native (direct and transitive)", async () => {
  const direct = check({
    "Cargo.toml": WORKSPACE_WITH_REGISTRY_DEPS,
    "crates/sigo-terminal-client/Cargo.toml": crateManifest(
      "sigo-terminal-client",
      "[dependencies]\nnsh-core = { workspace = true }\n",
    ),
    "crates/sigo-terminal-client/src/lib.rs": FORBID,
  });
  assert.equal(direct.status, 1);
  assert.ok(
    direct.stderr.includes(
      "crates/sigo-terminal-client/Cargo.toml:6: nsh crate 'nsh-core' may only appear in apps/desktop/ext/sigo-native",
    ),
    direct.stderr,
  );
  assert.doesNotMatch(direct.stderr, /cargo metadata/);

  // A renamed dev-dependency still resolves to the nsh package through cargo metadata
  // (Cargo rejects `package` with `workspace = true`, so this one also fails manifest governance).
  const renamedDev = check({
    "Cargo.toml": WORKSPACE_WITH_REGISTRY_DEPS,
    "crates/sigo-terminal-client/Cargo.toml": crateManifest(
      "sigo-terminal-client",
      '[dev-dependencies]\nshell = { package = "nsh-core", version = "0.10.1" }\n',
    ),
    "crates/sigo-terminal-client/src/lib.rs": FORBID,
  });
  assert.ok(
    renamedDev.stderr.includes(
      "crates/sigo-terminal-client/Cargo.toml:6: nsh crate 'nsh-core' may only appear",
    ),
    renamedDev.stderr,
  );

  const { validateResolvedDependencyInvariants } = await import("./rust-invariants.mjs");
  const transitiveViolations = validateResolvedDependencyInvariants({
    root: "/repo",
    metadata: {
      workspace_root: "/repo",
      workspace_members: ["id-client", "id-native"],
      packages: [
        {
          id: "id-client",
          name: "sigo-terminal-client",
          manifest_path: "/repo/crates/sigo-terminal-client/Cargo.toml",
        },
        {
          id: "id-native",
          name: "sigo-native",
          manifest_path: "/repo/apps/desktop/ext/sigo-native/Cargo.toml",
        },
        {
          id: "id-helper",
          name: "third-party-helper",
          manifest_path: "/registry/helper/Cargo.toml",
        },
        { id: "id-nsh", name: "nsh-core", manifest_path: "/registry/nsh-core/Cargo.toml" },
      ],
      resolve: {
        nodes: [
          {
            id: "id-client",
            deps: [{ pkg: "id-helper", dep_kinds: [{ kind: null }] }],
          },
          {
            id: "id-helper",
            deps: [{ pkg: "id-nsh", dep_kinds: [{ kind: null }] }],
          },
          {
            id: "id-native",
            deps: [{ pkg: "id-nsh", dep_kinds: [{ kind: null }] }],
          },
          { id: "id-nsh", deps: [] },
        ],
      },
    },
  });
  assert.equal(transitiveViolations.length, 1);
  assert.ok(
    transitiveViolations[0].includes(
      "transitive nsh crate 'nsh-core' is forbidden outside apps/desktop/ext/sigo-native",
    ),
    transitiveViolations[0],
  );
});

test("ADR-0087 client and machine crates respect layer allowlists and daemon isolation", async () => {
  const { validateCargoDagGraph } = await import("./rust-invariants.mjs");

  const valid = validateCargoDagGraph({
    crates: [
      { name: "sigo-vt-sys", manifest: "crates/sigo-vt-sys/Cargo.toml", deps: [] },
      { name: "sigo-vt", manifest: "crates/sigo-vt/Cargo.toml", deps: ["sigo-vt-sys"] },
      {
        name: "sigo-terminal-machine",
        manifest: "crates/sigo-terminal-machine/Cargo.toml",
        deps: ["sigo-types"],
      },
      {
        name: "sigo-environment-client",
        manifest: "crates/sigo-environment-client/Cargo.toml",
        deps: ["sigo-types", "sigo-protocol"],
      },
      {
        name: "sigo-terminal-client",
        manifest: "crates/sigo-terminal-client/Cargo.toml",
        deps: ["sigo-vt", "sigo-terminal-machine", "sigo-environment-client"],
      },
      {
        name: "sigo-layout-client",
        manifest: "crates/sigo-layout-client/Cargo.toml",
        deps: ["sigo-environment-client"],
      },
      {
        name: "sigo-conversation-client",
        manifest: "crates/sigo-conversation-client/Cargo.toml",
        deps: ["sigo-environment-client"],
      },
      {
        name: "sigo-native",
        manifest: "apps/desktop/ext/sigo-native/Cargo.toml",
        deps: ["sigo-terminal-client", "sigo-layout-client", "sigo-conversation-client"],
      },
    ],
  });
  assert.deepEqual(valid, []);

  for (const [from, to] of [
    ["sigo-daemon", "sigo-terminal-client"],
    ["sigo-daemon", "sigo-terminal-machine"],
    ["sigo-daemon", "sigo-native"],
    ["sigo-workbench", "sigo-layout-machine"],
    ["sigo-cli", "sigo-vt"],
    ["sigo-terminal-client", "sigo-layout-client"],
    ["sigo-account-client", "sigo-environment-client"],
    ["sigo-native", "sigo-daemon"],
    ["sigo-native", "sigo-protocol"],
  ]) {
    const violations = validateCargoDagGraph({
      crates: [
        { name: from, manifest: `crates/${from}/Cargo.toml`, deps: [to] },
        { name: to, manifest: `crates/${to}/Cargo.toml`, deps: [] },
      ],
    });
    assert.equal(violations.length, 1, `expected ${from} -> ${to} to fail`);
    assert.ok(violations[0].includes(`${from} -> ${to}`), violations[0]);
  }
});

test("machine crates reject async/IO dependencies and std I/O or wall-clock calls", async () => {
  const asyncDep = check({
    "Cargo.toml": WORKSPACE_WITH_REGISTRY_DEPS,
    "crates/sigo-terminal-machine/Cargo.toml": crateManifest(
      "sigo-terminal-machine",
      "[dependencies]\ntokio = { workspace = true }\n",
    ),
    "crates/sigo-terminal-machine/src/lib.rs": FORBID,
  });
  assert.equal(asyncDep.status, 1);
  assert.ok(
    asyncDep.stderr.includes(
      "crates/sigo-terminal-machine/Cargo.toml:6: machine crate 'sigo-terminal-machine' must stay sans-IO and cannot depend on 'tokio'",
    ),
    asyncDep.stderr,
  );
  assert.doesNotMatch(asyncDep.stderr, /cargo metadata/);

  for (const [label, snippet] of [
    ["std::fs", 'pub fn load() { let _ = std::fs::read("x"); }\n'],
    ["std::net", 'pub fn open() { let _ = std::net::TcpStream::connect("127.0.0.1:1"); }\n'],
    ["std::thread", "pub fn run() { let _ = std::thread::spawn(|| {}); }\n"],
    ["Instant::now", "use std::time::Instant;\npub fn tick() { let _ = Instant::now(); }\n"],
    ["SystemTime::now", "pub fn wall() { let _ = std::time::SystemTime::now(); }\n"],
  ]) {
    const res = check({
      "crates/sigo-layout-machine/Cargo.toml": crateManifest("sigo-layout-machine"),
      "crates/sigo-layout-machine/src/lib.rs": `${FORBID}${snippet}`,
    });
    assert.equal(res.status, 1, `expected ${label} to fail in machine crate`);
    assert.ok(
      res.stderr.includes("machine crate 'sigo-layout-machine' must stay sans-IO"),
      res.stderr,
    );
  }

  // Transitive async dependency in a machine crate is rejected via resolved metadata.
  const { validateResolvedDependencyInvariants } = await import("./rust-invariants.mjs");
  const transitive = validateResolvedDependencyInvariants({
    root: "/repo",
    metadata: {
      workspace_root: "/repo",
      workspace_members: ["id-machine"],
      packages: [
        {
          id: "id-machine",
          name: "sigo-environment-machine",
          manifest_path: "/repo/crates/sigo-environment-machine/Cargo.toml",
        },
        { id: "id-mid", name: "some-helper", manifest_path: "/registry/mid/Cargo.toml" },
        { id: "id-tokio", name: "tokio", manifest_path: "/registry/tokio/Cargo.toml" },
      ],
      resolve: {
        nodes: [
          { id: "id-machine", deps: [{ pkg: "id-mid", dep_kinds: [{ kind: null }] }] },
          { id: "id-mid", deps: [{ pkg: "id-tokio", dep_kinds: [{ kind: null }] }] },
          { id: "id-tokio", deps: [] },
        ],
      },
    },
  });
  assert.equal(transitive.length, 1);
  assert.ok(
    transitive[0].includes(
      "machine crate 'sigo-environment-machine' transitively depends on async/IO crate 'tokio'",
    ),
    transitive[0],
  );
});

test("generated sigo_protocol types cannot leak into client public APIs or sigo-native", () => {
  // Re-exporting sigo_protocol fails.
  const reexport = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": `${FORBID}pub use sigo_protocol::TerminalEvent;\n`,
  });
  assert.equal(reexport.status, 1);
  assert.ok(
    reexport.stderr.includes("must not re-export generated sigo_protocol types"),
    reexport.stderr,
  );

  // Public function taking sigo_protocol type fails.
  const pubFn = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": `${FORBID}pub fn handle(_ev: sigo_protocol::TerminalEvent) {}\n`,
  });
  assert.equal(pubFn.status, 1);
  assert.ok(
    pubFn.stderr.includes("public fn must not expose generated sigo_protocol types"),
    pubFn.stderr,
  );

  // Public struct wrapping imported sigo_protocol type fails.
  const pubStruct = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": `${FORBID}use sigo_protocol::TerminalEvent;\npub struct Wrapper(pub TerminalEvent);\n`,
  });
  assert.equal(pubStruct.status, 1);
  assert.ok(
    pubStruct.stderr.includes("public struct must not expose generated sigo_protocol types"),
    pubStruct.stderr,
  );

  // Private translation boundary inside a client crate is allowed.
  const privateBoundary = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": `${FORBID}use sigo_protocol::TerminalEvent;\npub struct DomainEvent;\npub(crate) fn translate(_raw: TerminalEvent) -> DomainEvent { DomainEvent }\npub fn handle() -> DomainEvent { let _ = sigo_protocol::VERSION; DomainEvent }\n`,
  });
  assert.equal(privateBoundary.status, 0, privateBoundary.stderr);

  // sigo-native referencing sigo_protocol fails.
  const nativeProto = check({
    "Cargo.toml": WORKSPACE_WITH_NATIVE,
    "apps/desktop/ext/sigo-native/Cargo.toml": crateManifest(
      "sigo-native",
      "[dependencies]\nnsh-core = { workspace = true }\n",
    ),
    "apps/desktop/ext/sigo-native/src/lib.rs": `${PLATFORM_DENIES}pub fn bad() { let _ = sigo_protocol::VERSION; }\n`,
  });
  assert.equal(nativeProto.status, 1);
  assert.ok(
    nativeProto.stderr.includes(
      "generated protocol types (sigo_protocol) must never appear in sigo-native",
    ),
    nativeProto.stderr,
  );
});

test("client and machine crates forbid detached tokio::spawn (even with exemption) and std::thread creation", () => {
  const clientRawSpawn = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": `${FORBID}pub fn start() {\n  // sigo-allow-raw-spawn: attempted bypass\n  tokio::spawn(async {});\n}\n`,
  });
  assert.equal(clientRawSpawn.status, 1);
  assert.ok(
    clientRawSpawn.stderr.includes("must not call bare tokio::spawn"),
    clientRawSpawn.stderr,
  );

  const clientThread = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": `${FORBID}use std::thread;\npub fn start() { let _ = thread::Builder::new().spawn(|| {}); }\n`,
  });
  assert.equal(clientThread.status, 1);
  assert.ok(
    clientThread.stderr.includes("client and machine crates must not create std::thread threads"),
    clientThread.stderr,
  );

  // sigo-native IS permitted to create owned render threads.
  const nativeThread = check({
    "Cargo.toml": WORKSPACE_WITH_NATIVE,
    "apps/desktop/ext/sigo-native/Cargo.toml": crateManifest(
      "sigo-native",
      "[dependencies]\nnsh-core = { workspace = true }\n",
    ),
    "apps/desktop/ext/sigo-native/src/lib.rs": `${PLATFORM_DENIES}pub fn start() { let _ = std::thread::Builder::new().spawn(|| {}); }\n`,
  });
  assert.equal(nativeThread.status, 0, nativeThread.stderr);
});
