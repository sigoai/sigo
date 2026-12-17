// Unit tests for Rust quality gate affected-crate pruning (tooling/check/rust-check.mjs).
import { describe, expect, test } from "vitest";

import { WASM_RENDERER_CRATE } from "./rust-affected.mjs";
import {
  buildRustCheckCommands,
  formatGithubOutputs,
  parseRustCheckArgs,
  resolveRustCheckPlan,
} from "./rust-check.mjs";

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
    pkg("sigo-service-client", "crates/sigo-service-client"),
    pkg("sigo-daemon", "crates/sigo-daemon", [
      { name: "sigo-channel", kind: null, path: `${root}/crates/sigo-channel` },
      { name: "sigo-service-client", kind: null, path: `${root}/crates/sigo-service-client` },
    ]),
    pkg("sigo", "crates/sigo", [
      { name: "sigo-daemon", kind: null, path: `${root}/crates/sigo-daemon` },
    ]),
    pkg(WASM_RENDERER_CRATE, "packages/terminal-renderer/crates/renderer"),
  ];
  return {
    workspace_root: root,
    workspace_members: packages.map((entry) => entry.id),
    packages,
  };
}

describe("parseRustCheckArgs", () => {
  test("reads SIGO_RUST_AFFECTED_BASE from env and lets CLI override", () => {
    expect(parseRustCheckArgs([], { SIGO_RUST_AFFECTED_BASE: "HEAD^1" })).toEqual({
      affectedBase: "HEAD^1",
      planOnly: false,
      githubOutput: undefined,
    });
    expect(
      parseRustCheckArgs(["--affected-base", "origin/main", "--plan-only", "--github-output"], {
        SIGO_RUST_AFFECTED_BASE: "HEAD^1",
        GITHUB_OUTPUT: "/tmp/gh-out",
      }),
    ).toEqual({
      affectedBase: "origin/main",
      planOnly: true,
      githubOutput: "/tmp/gh-out",
    });
    expect(
      parseRustCheckArgs(["--affected-base=HEAD~2", "--github-output=/tmp/custom-out"], {}),
    ).toEqual({
      affectedBase: "HEAD~2",
      planOnly: false,
      githubOutput: "/tmp/custom-out",
    });
  });

  test("rejects unknown arguments or empty base ref", () => {
    expect(() => parseRustCheckArgs(["--bogus"], {})).toThrow(/Unknown rust-check argument/);
    expect(() => parseRustCheckArgs(["--affected-base="], {})).toThrow(/requires a git ref/);
  });
});

describe("resolveRustCheckPlan", () => {
  test("defaults to full workspace when no affected base is configured", () => {
    const plan = resolveRustCheckPlan({ metadata: syntheticMetadata() });
    expect(plan).toEqual({
      scope: "all",
      crates: [],
      includesWasmRenderer: true,
      reasons: [],
      cargoPackages: "workspace",
      runChannelInterop: true,
      runWorkerContract: true,
    });
  });

  test("returns scope none when only non-Rust files changed", () => {
    const plan = resolveRustCheckPlan({
      affectedBase: "HEAD^1",
      changedFiles: ["apps/web/src/App.tsx", "README.md"],
      metadata: syntheticMetadata(),
      workspaceRoot: "/workspace",
    });
    expect(plan.scope).toBe("none");
    expect(plan.crates).toEqual([]);
    expect(plan.cargoPackages).toBe("");
    expect(plan.runChannelInterop).toBe(false);
    expect(plan.runWorkerContract).toBe(false);
    expect(formatGithubOutputs(plan)).toBe(
      "scope=none\ncrates=\ncargo-packages=\nrun-channel-interop=false\nrun-worker-contract=false",
    );
  });

  test("prunes to affected crates and sets interop/worker_contract gates accurately", () => {
    const channelPlan = resolveRustCheckPlan({
      affectedBase: "HEAD^1",
      changedFiles: ["crates/sigo-channel/src/noise.rs"],
      metadata: syntheticMetadata(),
      workspaceRoot: "/workspace",
    });
    expect(channelPlan.scope).toBe("partial");
    expect(channelPlan.crates).toEqual(["sigo", "sigo-channel", "sigo-daemon"]);
    expect(channelPlan.includesWasmRenderer).toBe(false);
    expect(channelPlan.cargoPackages).toBe("sigo,sigo-channel,sigo-daemon");
    expect(channelPlan.runChannelInterop).toBe(true);
    expect(channelPlan.runWorkerContract).toBe(false);

    const serviceClientPlan = resolveRustCheckPlan({
      affectedBase: "HEAD^1",
      changedFiles: ["crates/sigo-service-client/src/lib.rs"],
      metadata: syntheticMetadata(),
      workspaceRoot: "/workspace",
    });
    expect(serviceClientPlan.scope).toBe("partial");
    expect(serviceClientPlan.crates).toEqual(["sigo", "sigo-daemon", "sigo-service-client"]);
    expect(serviceClientPlan.runChannelInterop).toBe(false);
    expect(serviceClientPlan.runWorkerContract).toBe(true);

    const rendererPlan = resolveRustCheckPlan({
      affectedBase: "HEAD^1",
      changedFiles: ["packages/terminal-renderer/crates/renderer/src/lib.rs"],
      metadata: syntheticMetadata(),
      workspaceRoot: "/workspace",
    });
    expect(rendererPlan.scope).toBe("partial");
    expect(rendererPlan.crates).toEqual([WASM_RENDERER_CRATE]);
    expect(rendererPlan.includesWasmRenderer).toBe(true);
    expect(rendererPlan.runChannelInterop).toBe(false);
    expect(rendererPlan.runWorkerContract).toBe(false);
  });

  test("runs channel-interop when tooling/check/channel-interop.mjs itself changes", () => {
    const plan = resolveRustCheckPlan({
      affectedBase: "HEAD^1",
      changedFiles: ["tooling/check/channel-interop.mjs"],
      metadata: syntheticMetadata(),
      workspaceRoot: "/workspace",
    });
    expect(plan.scope).toBe("none");
    expect(plan.runChannelInterop).toBe(true);
    expect(plan.runWorkerContract).toBe(false);
  });

  test("fails safe to full workspace when git diff or cargo metadata fails", () => {
    const warnings = [];
    const diffFailure = resolveRustCheckPlan({
      affectedBase: "HEAD^1",
      getChangedFiles: () => {
        throw new Error("ambiguous argument HEAD^1");
      },
      warn: (msg) => warnings.push(msg),
    });
    expect(diffFailure.scope).toBe("all");
    expect(diffFailure.cargoPackages).toBe("workspace");
    expect(diffFailure.runChannelInterop).toBe(true);
    expect(diffFailure.runWorkerContract).toBe(true);
    expect(warnings[0]).toContain("unable to diff against HEAD^1");

    const metadataFailure = resolveRustCheckPlan({
      affectedBase: "HEAD^1",
      changedFiles: ["crates/sigo/src/main.rs"],
      loadMetadata: () => {
        throw new Error("cargo metadata failed");
      },
      warn: (msg) => warnings.push(msg),
    });
    expect(metadataFailure.scope).toBe("all");
    expect(warnings[1]).toContain("unable to load Cargo metadata");
  });
});

describe("buildRustCheckCommands", () => {
  test("returns no commands when scope is none", () => {
    const cmds = buildRustCheckCommands(
      { scope: "none", crates: [], includesWasmRenderer: false },
      { ci: true, hasNextest: true, hasWasmTarget: true, hasDeny: true },
    );
    expect(cmds).toEqual([]);
  });

  test("runs full workspace commands when scope is all", () => {
    const cmds = buildRustCheckCommands(
      { scope: "all", crates: [], includesWasmRenderer: true },
      { ci: true, hasNextest: true, hasWasmTarget: true, hasDeny: true },
    );
    expect(cmds.map((cmd) => cmd.args)).toEqual([
      ["fmt", "--all", "--check"],
      ["clippy", "--locked", "--workspace", "--all-targets", "--", "-D", "warnings"],
      ["nextest", "run", "--locked", "--workspace", "--profile", "ci"],
      ["test", "--doc", "--locked", "--workspace"],
      [
        "clippy",
        "--locked",
        "-p",
        WASM_RENDERER_CRATE,
        "--target",
        "wasm32-unknown-unknown",
        "--",
        "-D",
        "warnings",
      ],
      ["deny", "check"],
    ]);
  });

  test("prunes commands to -p crates and skips wasm32 clippy unless renderer is affected", () => {
    const nativeOnly = buildRustCheckCommands(
      { scope: "partial", crates: ["sigo", "sigo-daemon"], includesWasmRenderer: false },
      { ci: true, hasNextest: true, hasWasmTarget: true, hasDeny: true },
    );
    expect(nativeOnly.map((cmd) => cmd.args)).toEqual([
      ["fmt", "-p", "sigo", "-p", "sigo-daemon", "--check"],
      [
        "clippy",
        "--locked",
        "-p",
        "sigo",
        "-p",
        "sigo-daemon",
        "--all-targets",
        "--",
        "-D",
        "warnings",
      ],
      ["nextest", "run", "--locked", "-p", "sigo", "-p", "sigo-daemon", "--profile", "ci"],
      ["test", "--doc", "--locked", "-p", "sigo", "-p", "sigo-daemon"],
      ["deny", "check"],
    ]);

    const withWasm = buildRustCheckCommands(
      { scope: "partial", crates: [WASM_RENDERER_CRATE], includesWasmRenderer: true },
      { ci: false, hasNextest: false, hasWasmTarget: true, hasDeny: true },
    );
    expect(withWasm.map((cmd) => cmd.args)).toEqual([
      ["fmt", "-p", WASM_RENDERER_CRATE, "--check"],
      ["clippy", "--locked", "-p", WASM_RENDERER_CRATE, "--all-targets", "--", "-D", "warnings"],
      ["test", "--locked", "-p", WASM_RENDERER_CRATE],
      [
        "clippy",
        "--locked",
        "-p",
        WASM_RENDERER_CRATE,
        "--target",
        "wasm32-unknown-unknown",
        "--",
        "-D",
        "warnings",
      ],
      ["deny", "check"],
    ]);
  });

  test("enforces CI tool requirements and skips wasm target check when renderer is unaffected", () => {
    expect(() =>
      buildRustCheckCommands(
        { scope: "partial", crates: ["sigo"], includesWasmRenderer: false },
        { ci: true, hasNextest: false, hasWasmTarget: false, hasDeny: true },
      ),
    ).toThrow(/CI requires cargo-nextest/);

    // Missing wasm target should NOT fail CI when renderer is outside the partial crate set.
    const noWasmNeeded = buildRustCheckCommands(
      { scope: "partial", crates: ["sigo"], includesWasmRenderer: false },
      { ci: true, hasNextest: true, hasWasmTarget: false, hasDeny: true },
    );
    expect(noWasmNeeded.some((cmd) => cmd.name === "clippy-wasm")).toBe(false);

    expect(() =>
      buildRustCheckCommands(
        { scope: "partial", crates: [WASM_RENDERER_CRATE], includesWasmRenderer: true },
        { ci: true, hasNextest: true, hasWasmTarget: false, hasDeny: true },
      ),
    ).toThrow(/CI requires the wasm32-unknown-unknown target/);

    expect(() =>
      buildRustCheckCommands(
        { scope: "partial", crates: ["sigo"], includesWasmRenderer: false },
        { ci: true, hasNextest: true, hasWasmTarget: true, hasDeny: false },
      ),
    ).toThrow(/CI requires cargo-deny/);
  });
});
