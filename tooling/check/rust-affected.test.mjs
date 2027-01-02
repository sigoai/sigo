import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, onTestFinished, test } from "vitest";

import {
  computeAffectedRustCrates,
  isRustCliBinaryInput,
  isRustGlobalInput,
  isRustInput,
  loadRustWorkspaceMetadata,
  rustAffected,
} from "./rust-affected.mjs";

const RENDERER_CRATE = "sigo-terminal-renderer";
const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const repoMetadata = loadRustWorkspaceMetadata(REPO_ROOT);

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
  "tooling/xtask/src/rules/layers.rs",
])("the global input %s affects every crate", (file) => {
  const { cwd } = workspace();
  expect(rustAffected({ cwd, files: [file] })).toMatchObject({ all: true, crates: ALL });
});

// Runs against this repository, so renaming or splitting a mapped crate fails here.
test.each([
  ["proto/sigo/rpc/v1/rpc.proto", ["sigo-protocol", "sigo-rpc", "sigo-types", "herdr-client"], []],
  ["herdr.lock.toml", ["herdr-client"], ["sigo-channel", "sigo-types"]],
  ["packages/golden-vectors/vectors/layout/intents.json", ["herdr-client"], ["sigo-types"]],
  [
    "contexts/conversations/test/fixtures/fake-acp-agent.mjs",
    ["sigo-chat-client", "sigo-conversations", "sigo-daemon"],
    ["sigo-channel", "herdr-client"],
  ],
  ["tooling/tests/cli-attach-pty.py", ["sigo"], ["sigo-daemon", "sigo-runtime"]],
])("the external input %s affects the crates that read it", (file, readers, unrelated) => {
  const { all, crates } = rustAffected({ cwd: REPO_ROOT, files: [file] });
  expect(all).toBe(false);
  expect(crates).toEqual(expect.arrayContaining([...readers, "sigo"]));
  for (const name of [...unrelated, "sigo-terminal-renderer"]) expect(crates).not.toContain(name);
});

test.each([
  ["contexts/model-access/src/listed-models.json", ["sigo-model-access"]],
  ["contexts/tasks/fixtures/resolve-task-statuses.json", ["sigo-cli", "sigo-workspace-replica"]],
  ["packages/commands/fixtures/match-titles.json", ["sigo-shell-client"]],
  ["contexts/tasks/fixtures/match-tasks.json", ["sigo-shell-client", "sigo-workspace-replica"]],
  ["contexts/tasks/fixtures/similar-task-label-names.json", ["sigo-workspace-replica"]],
  ["contexts/chat-apps/src/lark-console.ts", ["sigo-chat-apps"]],
  ["apps/web/src/features/settings/computer-service.ts", ["sigo"]],
  ["apps/desktop/src/computer/ComputerServiceCard.tsx", ["sigo"]],
  ["packages/golden-vectors/vectors/connectors/schema-prose.json", ["sigo-connectors"]],
  ["packages/golden-vectors/vectors/environment/link-origin.json", ["sigo-service-client"]],
  ["packages/golden-vectors/vectors/desktop-bridge/envelopes.json", ["sigo-protocol"]],
  ["packages/golden-vectors/vectors/text/hidden-characters.json", ["sigo-types"]],
  ["packages/golden-vectors/vectors/pages/addresses.json", ["sigo-types"]],
])("local and CI checks include the readers of %s", (file, readers) => {
  const local = rustAffected({ cwd: REPO_ROOT, files: [file] });
  const ci = computeAffectedRustCrates({
    metadata: repoMetadata,
    changedFiles: [file],
  });
  expect(local.all).toBe(false);
  expect(local.crates).toEqual(expect.arrayContaining(readers));
  expect(ci.scope).toBe("partial");
  expect(ci.crates).toEqual(local.crates);
});

test.each(["apps/desktop/Cargo.lock", "apps/desktop/nsh.json"])(
  "the Desktop input %s affects sigo-native, whose run starts with cargo xtask invariants",
  (file) => {
    expect(rustAffected({ cwd: REPO_ROOT, files: [file] })).toMatchObject({
      all: false,
      crates: ["sigo-native"],
    });
  },
);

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

// ---------------------------------------------------------------------------
// CI pruning helpers.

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
    pkg("sigo-types", "crates/sigo-types"),
    pkg("sigo-rpc", "crates/sigo-rpc"),
    pkg("sigo-chat-client", "crates/sigo-chat-client"),
    pkg("sigo-conversations", "crates/sigo-conversations"),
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
    pkg(RENDERER_CRATE, "crates/sigo-terminal-renderer"),
    pkg("sigo-native", "apps/desktop/ext/sigo-native"),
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
  expect(protoResult.crates).toEqual([
    "sigo",
    "sigo-daemon",
    "sigo-protocol",
    "sigo-rpc",
    "sigo-types",
  ]);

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
  expect(fixtureResult.crates).toEqual([
    "sigo",
    "sigo-chat-client",
    "sigo-conversations",
    "sigo-daemon",
  ]);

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
  "tooling/xtask/Cargo.toml",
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

test("detects renderer leaf changes without pulling in unrelated crates", () => {
  const result = computeAffectedRustCrates({
    changedFiles: ["crates/sigo-terminal-renderer/src/lib.rs"],
    metadata: syntheticMetadata(),
  });
  expect(result).toEqual({
    scope: "partial",
    crates: [RENDERER_CRATE],
    reasons: [`${RENDERER_CRATE}: crates/sigo-terminal-renderer/src/lib.rs`],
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
  expect(isRustCliBinaryInput("contexts/model-access/src/listed-models.json")).toBe(true);
  expect(isRustCliBinaryInput("contexts/tasks/fixtures/resolve-task-statuses.json")).toBe(false);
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
  expect(isRustCliBinaryInput("crates/sigo-terminal-renderer/src/lib.rs")).toBe(false);
  expect(isRustCliBinaryInput("crates/sigo-vt/src/lib.rs")).toBe(false);
  expect(isRustCliBinaryInput("crates/sigo-vt-sys/src/lib.rs")).toBe(false);
});

test("loads real repository Cargo metadata offline and resolves real workspace crates", () => {
  const metadata = repoMetadata;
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

  const rendererAffected = computeAffectedRustCrates({
    changedFiles: ["crates/sigo-terminal-renderer/src/gpu.rs"],
    metadata,
    workspaceRoot: REPO_ROOT,
  });
  expect(rendererAffected).toEqual({
    scope: "partial",
    crates: ["sigo-native", RENDERER_CRATE, "sigo-web-bindings"],
    reasons: [`${RENDERER_CRATE}: crates/sigo-terminal-renderer/src/gpu.rs`],
  });
});
