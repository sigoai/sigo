import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, test, vi } from "vitest";

// Every case spawns Node, which can take >5s under CI load.
vi.setConfig({ testTimeout: 60_000 });

const GUARD = fileURLToPath(new URL("rust-invariants.mjs", import.meta.url));
/** A one-line crate doc header; fixtures keep it so asserted line numbers start at 2. */
const CRATE_DOC = "//! Fixture crate.\n";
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
    "crates/sigo-platform/src/lib.rs": "//! Quarantine.\n\npub mod fd;\n",
    "crates/sigo/Cargo.toml": crateManifest("sigo"),
    "crates/sigo/src/lib.rs": CRATE_DOC,
    "crates/sigo/src/main.rs": "fn main() {}\n",
    "crates/sigo-store/Cargo.toml": crateManifest("sigo-store"),
    "crates/sigo-store/src/lib.rs": "//! Storage.\n\npub mod db;\n",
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

test("Result<..., String> in production code fails", () => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${CRATE_DOC}pub fn load() -> Result<(), String> { Ok(()) }\n`,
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
    "crates/sigo-store/src/lib.rs": `${CRATE_DOC}pub fn load() -> std::result::Result<(), String> { Ok(()) }\n`,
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
    "crates/sigo-store/src/lib.rs": `${CRATE_DOC}pub fn load() -> Result<(), /* failure */ String> { Ok(()) }\n`,
  });
  assert.equal(commented.status, 1);
  assert.ok(commented.stderr.includes("crates/sigo-store/src/lib.rs:2:"), commented.stderr);

  const turbofish = check({
    "crates/sigo-store/src/lib.rs": `${CRATE_DOC}pub fn load() { let _ = Result::<(), std::string::\nString>::Ok(()); }\n`,
  });
  assert.equal(turbofish.status, 1);
  assert.ok(turbofish.stderr.includes("crates/sigo-store/src/lib.rs:2:"), turbofish.stderr);
});

test("Result<..., String> inside cfg(test) items passes", () => {
  const source = `${CRATE_DOC}#[cfg(test)]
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
    "crates/sigo-store/src/lib.rs": `${CRATE_DOC}${snippet}`,
  });
  assert.equal(status, 1);
  assert.ok(stderr.includes("crates/sigo-store/src/lib.rs:3:"), stderr);
});

test("external cfg(test) module files are treated as test code", () => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${CRATE_DOC}pub mod db;\n#[cfg(test)]\nmod lib_tests;\n`,
    "crates/sigo-store/src/db.rs": "pub fn open() {}\n#[cfg(test)]\nmod prop_tests;\n",
    "crates/sigo-store/src/lib_tests.rs":
      "#![allow(clippy::unwrap_used)]\nfn helper() -> Result<(), String> { Ok(()) }\n",
    "crates/sigo-store/src/db/prop_tests.rs":
      "#![allow(clippy::expect_used)]\nfn helper() -> Result<(), String> { Ok(()) }\n",
  });
  assert.equal(status, 0, stderr);
});

test("a String in the Ok type and non-String errors pass", () => {
  const source = `${CRATE_DOC}pub fn load() -> Result<Option<String>, &'static str> { Ok(None) }
pub fn other() -> Option<Result<String, ()>> { Some(Ok(String::new())) }
`;
  const { status, stderr } = check({ "crates/sigo-store/src/lib.rs": source });
  assert.equal(status, 0, stderr);
});

test("Result<..., String> in comments and literals does not count", () => {
  const source = `${CRATE_DOC}// pub fn old() -> Result<(), String> { Ok(()) }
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
  ["clippy::indexing_slicing", "#![allow(clippy::indexing_slicing)]\n"],
])("a crate-level allow for %s fails", (_name, attribute) => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${CRATE_DOC}${attribute}pub mod db;\n`,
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

test("a module-level indexing_slicing expect fails", () => {
  const { status, stderr } = check({
    "crates/sigo-store/src/db.rs":
      '#![expect(clippy::indexing_slicing, reason = "hot path")]\npub fn load() {}\n',
  });
  assert.equal(status, 1);
  assert.ok(
    stderr.includes(
      "crates/sigo-store/src/db.rs:1: production code must not declare #![expect(...)] for clippy::indexing_slicing",
    ),
    stderr,
  );
});

test("local expect reasons and test-only allows pass", () => {
  const source = `${CRATE_DOC}#[expect(clippy::expect_used, reason = "static invariant")]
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
  const source = `${CRATE_DOC}#![allow(dead_code)]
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
  ["pub mod store", "pub mod store;\n", "pub mod store"],
  ["pub mod rpc", "pub mod rpc;\n", "pub mod rpc"],
  ["pub mod store block", "pub mod store { pub fn open() {} }\n", "pub mod store"],
])("Layer 3 crate lib.rs exporting %s fails the facade guard", (_name, snippet, expected) => {
  const { status, stderr } = check({
    "crates/sigo-inbox/Cargo.toml": crateManifest("sigo-inbox"),
    "crates/sigo-inbox/src/lib.rs": `${CRATE_DOC}${snippet}`,
  });
  assert.equal(status, 1);
  assert.ok(stderr.includes(`Layer 3 crate lib.rs must not export '${expected}'`), stderr);
});

test("Layer 3 facade guard allows private modules and public domain facades", () => {
  const { status, stderr } = check({
    "crates/sigo-inbox/Cargo.toml": crateManifest("sigo-inbox"),
    "crates/sigo-inbox/src/lib.rs": `${CRATE_DOC}mod store;\npub mod settings;\npub fn schema_plan() {}\n`,
  });
  assert.equal(status, 0, stderr);
});

test("facade guard does not restrict Layer 1 or Layer 4 crate roots", () => {
  const { status, stderr } = check({
    "crates/sigo-store/src/lib.rs": `${CRATE_DOC}pub mod store;\n`,
    "crates/sigo-daemon/Cargo.toml": crateManifest("sigo-daemon"),
    "crates/sigo-daemon/src/lib.rs": `${CRATE_DOC}pub mod rpc;\n`,
  });
  assert.equal(status, 0, stderr);
});

// ---------------------------------------------------------------------------
// ADR-0087 section 10 source guardrails (client and machine crates, sigo-native)

test("machine crates reject std I/O or wall-clock calls in production code", () => {
  for (const [label, snippet] of [
    ["std::fs", 'pub fn load() { let _ = std::fs::read("x"); }\n'],
    ["std::net", 'pub fn open() { let _ = std::net::TcpStream::connect("127.0.0.1:1"); }\n'],
    ["std::thread", "pub fn run() { let _ = std::thread::spawn(|| {}); }\n"],
    ["Instant::now", "use std::time::Instant;\npub fn tick() { let _ = Instant::now(); }\n"],
    ["SystemTime::now", "pub fn wall() { let _ = std::time::SystemTime::now(); }\n"],
  ]) {
    const res = check({
      "crates/sigo-layout-machine/Cargo.toml": crateManifest("sigo-layout-machine"),
      "crates/sigo-layout-machine/src/lib.rs": `${CRATE_DOC}${snippet}`,
    });
    assert.equal(res.status, 1, `expected ${label} to fail in machine crate`);
    assert.ok(
      res.stderr.includes("machine crate 'sigo-layout-machine' must stay sans-IO"),
      res.stderr,
    );
  }
});

test("generated sigo_protocol types cannot leak into client public APIs or sigo-native", () => {
  // Re-exporting sigo_protocol fails.
  const reexport = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": `${CRATE_DOC}pub use sigo_protocol::TerminalEvent;\n`,
  });
  assert.equal(reexport.status, 1);
  assert.ok(
    reexport.stderr.includes("must not re-export generated sigo_protocol types"),
    reexport.stderr,
  );

  // Public function taking sigo_protocol type fails.
  const pubFn = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": `${CRATE_DOC}pub fn handle(_ev: sigo_protocol::TerminalEvent) {}\n`,
  });
  assert.equal(pubFn.status, 1);
  assert.ok(
    pubFn.stderr.includes("public fn must not expose generated sigo_protocol types"),
    pubFn.stderr,
  );

  // Public struct wrapping imported sigo_protocol type fails.
  const pubStruct = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": `${CRATE_DOC}use sigo_protocol::TerminalEvent;\npub struct Wrapper(pub TerminalEvent);\n`,
  });
  assert.equal(pubStruct.status, 1);
  assert.ok(
    pubStruct.stderr.includes("public struct must not expose generated sigo_protocol types"),
    pubStruct.stderr,
  );

  // Private translation boundary inside a client crate is allowed.
  const privateBoundary = check({
    "crates/sigo-terminal-client/Cargo.toml": crateManifest("sigo-terminal-client"),
    "crates/sigo-terminal-client/src/lib.rs": `${CRATE_DOC}use sigo_protocol::TerminalEvent;\npub struct DomainEvent;\npub(crate) fn translate(_raw: TerminalEvent) -> DomainEvent { DomainEvent }\npub fn handle() -> DomainEvent { let _ = sigo_protocol::VERSION; DomainEvent }\n`,
  });
  assert.equal(privateBoundary.status, 0, privateBoundary.stderr);

  // sigo-native referencing sigo_protocol fails.
  const nativeProto = check({
    "apps/desktop/ext/sigo-native/Cargo.toml": crateManifest("sigo-native"),
    "apps/desktop/ext/sigo-native/src/lib.rs": `${CRATE_DOC}pub fn bad() { let _ = sigo_protocol::VERSION; }\n`,
  });
  assert.equal(nativeProto.status, 1);
  assert.ok(
    nativeProto.stderr.includes(
      "generated protocol types (sigo_protocol) must never appear in sigo-native",
    ),
    nativeProto.stderr,
  );
});
