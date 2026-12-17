import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, onTestFinished, test } from "vitest";

import { rustAffected } from "./rust-affected.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Two dependency chains, one edge of each kind:
 * types <- store <- app (normal), codegen <- app (build), types <- testkit <- channel (normal, dev).
 */
const WORKSPACE = {
  "crates/types": "",
  "crates/store": '[dependencies]\ntypes = { path = "../types" }',
  "crates/codegen": "",
  "crates/testkit": '[dependencies]\ntypes = { path = "../types" }',
  "crates/channel": '[dev-dependencies]\nrenamed = { path = "../testkit", package = "testkit" }',
  "crates/app":
    '[dependencies]\nstore = { path = "../store" }\n[build-dependencies]\ncodegen = { path = "../codegen" }',
  "packages/renderer/crates/renderer": "",
};
const ALL = ["app", "channel", "codegen", "renderer", "store", "testkit", "types"];

function workspace(crates = WORKSPACE) {
  const cwd = mkdtempSync(join(tmpdir(), "sigo-rust-affected-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (path, content) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  };
  const members = Object.keys(crates).map((dir) => JSON.stringify(dir));
  write("Cargo.toml", `[workspace]\nresolver = "3"\nmembers = [${members.join(", ")}]\n`);
  for (const [dir, dependencies] of Object.entries(crates)) {
    const name = dir.split("/").at(-1);
    write(
      `${dir}/Cargo.toml`,
      `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n${dependencies}\n`,
    );
    write(`${dir}/src/lib.rs`, "");
  }
  execFileSync("git", ["init", "--quiet"], { cwd });
  return { cwd, write };
}

test.each([
  ["crates/app/src/lib.rs", ["app"]],
  ["crates/store/src/lib.rs", ["app", "store"]],
  ["crates/codegen/src/lib.rs", ["app", "codegen"]],
  ["crates/testkit/tests/data.json", ["channel", "testkit"]],
  ["crates/types/src/lib.rs", ["app", "channel", "store", "testkit", "types"]],
  ["packages/renderer/crates/renderer/src/shader.wgsl", ["renderer"]],
])("a change to %s affects the owning crate and its dependents", (file, crates) => {
  const { cwd } = workspace();
  expect(rustAffected({ cwd, files: [file] })).toMatchObject({ all: false, crates });
});

test.each([
  "Cargo.toml",
  "Cargo.lock",
  "rust-toolchain.toml",
  "rustfmt.toml",
  "clippy.toml",
  "deny.toml",
  ".config/nextest.toml",
  ".cargo/config.toml",
  "tooling/check/rust-check.mjs",
  "tooling/check/rust-binary-guard.mjs",
])("the global input %s affects every crate", (file) => {
  const { cwd } = workspace();
  expect(rustAffected({ cwd, files: [file] })).toMatchObject({ all: true, crates: ALL });
});

// Runs against this repository, so renaming or splitting a mapped crate fails here.
test.each([
  ["proto/sigo/rpc/v1/rpc.proto", ["sigo-protocol", "sigo-rpc", "sigo-types"], ["herdr-client"]],
  ["herdr.lock.toml", ["herdr-client"], ["sigo-channel", "sigo-types"]],
  [
    "packages/golden-vectors/vectors/layout/intents.json",
    ["herdr-client", "sigo-channel", "sigo-daemon", "sigo-records"],
    ["sigo-types"],
  ],
  [
    "contexts/conversations/test/fixtures/fake-acp-agent.mjs",
    ["sigo-conversations", "sigo-daemon"],
    ["sigo-channel", "herdr-client"],
  ],
  ["tooling/tests/cli-attach-pty.py", ["sigo"], ["sigo-daemon", "sigo-runtime"]],
])("the external input %s affects the crates that read it", (file, readers, unrelated) => {
  const { all, crates } = rustAffected({ cwd: REPO_ROOT, files: [file] });
  expect(all).toBe(false);
  expect(crates).toEqual(expect.arrayContaining([...readers, "sigo"]));
  for (const name of [...unrelated, "sigo-terminal-renderer"]) expect(crates).not.toContain(name);
});

test("an external input whose reader no longer exists affects every crate", () => {
  const { cwd } = workspace();
  expect(rustAffected({ cwd, files: ["herdr.lock.toml"] })).toMatchObject({
    all: true,
    crates: ALL,
  });
});

test("a deleted crate affects every remaining crate", () => {
  const { cwd } = workspace();
  const files = ["crates/removed/Cargo.toml", "crates/removed/src/lib.rs"];
  const { all, reasons } = rustAffected({ cwd, files });
  expect(all).toBe(true);
  expect(reasons.app).toEqual(files);
});

test("changes outside the Rust inputs affect no crate and do not need cargo", () => {
  const { cwd, write } = workspace();
  write("Cargo.toml", "not a manifest");
  const files = ["apps/web/src/main.ts", "packages/renderer/src/index.ts", "README.md"];
  expect(rustAffected({ cwd, files })).toEqual({ all: false, crates: [], reasons: {} });
});

test("reports which files affect each crate", () => {
  const { cwd } = workspace();
  const files = ["crates/store/src/lib.rs", "crates/app/src/lib.rs", "README.md"];
  expect(rustAffected({ cwd, files }).reasons).toEqual({
    app: ["crates/app/src/lib.rs", "crates/store/src/lib.rs"],
    store: ["crates/store/src/lib.rs"],
  });
});

test("an unreadable workspace fails instead of reporting an empty scope", () => {
  const { cwd, write } = workspace();
  write("crates/app/Cargo.toml", "not a manifest");
  expect(() => rustAffected({ cwd, files: ["crates/app/src/lib.rs"] })).toThrow(/cargo metadata/);
});
