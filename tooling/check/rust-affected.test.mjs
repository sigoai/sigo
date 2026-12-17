// Unit tests for Rust affected-crate analysis (ADR-0080).
import { fileURLToPath } from "node:url";

import { expect, test } from "vitest";

import {
  computeAffectedRustCrates,
  isRustCliBinaryInput,
  isRustGlobalInput,
  isRustInput,
  loadRustWorkspaceMetadata,
  WASM_RENDERER_CRATE,
} from "./rust-affected.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

function syntheticMetadata() {
  const root = "/workspace";
  const pkg = (name, relDir, dependencies = []) => ({
    id: `path+file://${root}/${relDir}#${name}@0.1.0`,
    name,
    manifest_path: `${root}/${relDir}/Cargo.toml`,
    dependencies,
  });
  const packages = [
    pkg("sigo-channel", "crates/sigo-channel"),
    pkg("sigo-protocol", "crates/sigo-protocol", [
      { name: "sigo-channel", kind: null, path: `${root}/crates/sigo-channel` },
    ]),
    pkg("herdr-client", "crates/herdr-client"),
    pkg("sigo-records", "crates/sigo-records"),
    pkg("sigo-build-helper", "crates/sigo-build-helper"),
    pkg("sigo-test-helper", "crates/sigo-test-helper"),
    pkg("sigo-daemon", "crates/sigo-daemon", [
      { name: "herdr-client", kind: null, path: `${root}/crates/herdr-client` },
      { name: "sigo-protocol", kind: null, path: `${root}/crates/sigo-protocol` },
      { name: "sigo-records", kind: null, path: `${root}/crates/sigo-records` },
      { name: "sigo-build-helper", kind: "build", path: `${root}/crates/sigo-build-helper` },
      { name: "sigo-test-helper", kind: "dev", path: `${root}/crates/sigo-test-helper` },
    ]),
    pkg("sigo", "crates/sigo", [
      { name: "sigo-daemon", kind: null, path: `${root}/crates/sigo-daemon` },
      {
        name: "serde",
        kind: null,
        source: "registry+https://github.com/rust-lang/crates.io-index",
      },
    ]),
    pkg(WASM_RENDERER_CRATE, "packages/terminal-renderer/crates/renderer"),
  ];
  return {
    workspace_root: root,
    workspace_members: packages.map((entry) => entry.id),
    packages,
  };
}

test("returns scope none when no Rust or Rust-external files changed", () => {
  const result = computeAffectedRustCrates({
    changedFiles: ["README.md", "apps/web/src/App.tsx", "packages/golden-vectors/io.ts"],
    metadata: syntheticMetadata(),
  });
  expect(result).toEqual({
    scope: "none",
    crates: [],
    includesWasmRenderer: false,
    reasons: [],
  });
});

test("selects only the leaf crate when a leaf crate changes", () => {
  const result = computeAffectedRustCrates({
    changedFiles: ["crates/sigo/src/main.rs"],
    metadata: syntheticMetadata(),
  });
  expect(result).toEqual({
    scope: "partial",
    crates: ["sigo"],
    includesWasmRenderer: false,
    reasons: ["sigo: crates/sigo/src/main.rs"],
  });
});

test("propagates transitively along normal, build, and dev reverse dependencies", () => {
  const normalPropagation = computeAffectedRustCrates({
    changedFiles: ["crates/sigo-channel/src/lib.rs"],
    metadata: syntheticMetadata(),
  });
  expect(normalPropagation.scope).toBe("partial");
  expect(normalPropagation.crates).toEqual([
    "sigo",
    "sigo-channel",
    "sigo-daemon",
    "sigo-protocol",
  ]);
  expect(normalPropagation.includesWasmRenderer).toBe(false);

  const buildPropagation = computeAffectedRustCrates({
    changedFiles: ["crates/sigo-build-helper/src/lib.rs"],
    metadata: syntheticMetadata(),
  });
  expect(buildPropagation.scope).toBe("partial");
  expect(buildPropagation.crates).toEqual(["sigo", "sigo-build-helper", "sigo-daemon"]);

  const devPropagation = computeAffectedRustCrates({
    changedFiles: ["crates/sigo-test-helper/src/lib.rs"],
    metadata: syntheticMetadata(),
  });
  expect(devPropagation.scope).toBe("partial");
  expect(devPropagation.crates).toEqual(["sigo", "sigo-daemon", "sigo-test-helper"]);
});

test("maps external inputs and propagates to reverse dependents", () => {
  const protoResult = computeAffectedRustCrates({
    changedFiles: ["proto/sigo/v1/daemon.proto"],
    metadata: syntheticMetadata(),
  });
  expect(protoResult.scope).toBe("partial");
  expect(protoResult.crates).toEqual(["sigo", "sigo-daemon", "sigo-protocol"]);
  expect(protoResult.includesWasmRenderer).toBe(false);

  const herdrLockResult = computeAffectedRustCrates({
    changedFiles: ["herdr.lock.toml"],
    metadata: syntheticMetadata(),
  });
  expect(herdrLockResult.scope).toBe("partial");
  expect(herdrLockResult.crates).toEqual(["herdr-client", "sigo", "sigo-daemon"]);

  const goldenVectorResult = computeAffectedRustCrates({
    changedFiles: ["packages/golden-vectors/vectors/terminal-records/records.json"],
    metadata: syntheticMetadata(),
  });
  expect(goldenVectorResult.scope).toBe("partial");
  expect(goldenVectorResult.crates).toEqual(["sigo", "sigo-daemon", "sigo-records"]);

  const fixtureResult = computeAffectedRustCrates({
    changedFiles: ["contexts/conversations/test/fixtures/claude-real-shape.jsonl"],
    metadata: syntheticMetadata(),
  });
  expect(fixtureResult.scope).toBe("partial");
  expect(fixtureResult.crates).toEqual(["sigo", "sigo-daemon"]);

  const ptyHelperResult = computeAffectedRustCrates({
    changedFiles: ["tooling/tests/cli-attach-pty.py"],
    metadata: syntheticMetadata(),
  });
  expect(ptyHelperResult.scope).toBe("partial");
  expect(ptyHelperResult.crates).toEqual(["sigo"]);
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
  "tooling/check/rust-affected.mjs",
])("returns scope all for global invalidation input %s", (file) => {
  const metadata = syntheticMetadata();
  const result = computeAffectedRustCrates({
    changedFiles: [file],
    metadata,
  });
  expect(result.scope).toBe("all");
  expect(result.crates).toEqual(
    metadata.packages.map((pkg) => pkg.name).sort((a, b) => a.localeCompare(b)),
  );
  expect(result.includesWasmRenderer).toBe(true);
  expect(result.reasons).toEqual([`Global Rust input: ${file}`]);
  expect(isRustGlobalInput(file)).toBe(true);
  expect(isRustInput(file)).toBe(true);
});

test("does not treat rust-*.test.mjs unit tests as global Rust invalidation inputs", () => {
  const result = computeAffectedRustCrates({
    changedFiles: ["tooling/check/rust-affected.test.mjs"],
    metadata: syntheticMetadata(),
  });
  expect(result.scope).toBe("none");
  expect(isRustGlobalInput("tooling/check/rust-affected.test.mjs")).toBe(false);
});

test("detects WASM renderer changes accurately without pulling in native crates", () => {
  const result = computeAffectedRustCrates({
    changedFiles: ["packages/terminal-renderer/crates/renderer/src/lib.rs"],
    metadata: syntheticMetadata(),
  });
  expect(result).toEqual({
    scope: "partial",
    crates: [WASM_RENDERER_CRATE],
    includesWasmRenderer: true,
    reasons: [`${WASM_RENDERER_CRATE}: packages/terminal-renderer/crates/renderer/src/lib.rs`],
  });
});

test("fails safe to scope all for unowned crate paths", () => {
  const result = computeAffectedRustCrates({
    changedFiles: ["crates/brand-new-crate/src/lib.rs"],
    metadata: syntheticMetadata(),
  });
  expect(result.scope).toBe("all");
  expect(result.reasons).toEqual(["Unowned Rust crate path: crates/brand-new-crate/src/lib.rs"]);
});

test("classifies CLI binary inputs accurately for verification planning", () => {
  expect(isRustCliBinaryInput("Cargo.toml")).toBe(true);
  expect(isRustCliBinaryInput("Cargo.lock")).toBe(true);
  expect(isRustCliBinaryInput("rust-toolchain.toml")).toBe(true);
  expect(isRustCliBinaryInput(".cargo/config.toml")).toBe(true);
  expect(isRustCliBinaryInput("proto/sigo/v1/daemon.proto")).toBe(true);
  expect(isRustCliBinaryInput("herdr.lock.toml")).toBe(true);
  expect(isRustCliBinaryInput("contexts/conversations/test/fixtures/claude-real-shape.jsonl")).toBe(
    true,
  );
  expect(isRustCliBinaryInput("tooling/tests/cli-attach-pty.py")).toBe(true);
  expect(isRustCliBinaryInput("crates/sigo/src/main.rs")).toBe(true);

  expect(isRustCliBinaryInput("deny.toml")).toBe(false);
  expect(isRustCliBinaryInput("clippy.toml")).toBe(false);
  expect(isRustCliBinaryInput("rustfmt.toml")).toBe(false);
  expect(isRustCliBinaryInput(".config/nextest.toml")).toBe(false);
  expect(isRustCliBinaryInput("packages/terminal-renderer/crates/renderer/src/lib.rs")).toBe(false);
});

test("loads real repository Cargo metadata offline and resolves real workspace crates", () => {
  const metadata = loadRustWorkspaceMetadata(REPO_ROOT);
  const protoAffected = computeAffectedRustCrates({
    changedFiles: ["proto/sigo/rpc/v1/rpc.proto"],
    metadata,
    workspaceRoot: REPO_ROOT,
  });
  expect(protoAffected.scope).toBe("partial");
  expect(protoAffected.crates).toContain("sigo-protocol");
  expect(protoAffected.crates).toContain("sigo-daemon");
  expect(protoAffected.crates).toContain("sigo-runtime");
  expect(protoAffected.crates).toContain("sigo");
  expect(protoAffected.includesWasmRenderer).toBe(false);

  const rendererAffected = computeAffectedRustCrates({
    changedFiles: ["packages/terminal-renderer/crates/renderer/src/gpu.rs"],
    metadata,
    workspaceRoot: REPO_ROOT,
  });
  expect(rendererAffected).toEqual({
    scope: "partial",
    crates: [WASM_RENDERER_CRATE],
    includesWasmRenderer: true,
    reasons: [`${WASM_RENDERER_CRATE}: packages/terminal-renderer/crates/renderer/src/gpu.rs`],
  });
});
