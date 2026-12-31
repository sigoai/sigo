import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test, vi } from "vitest";

import { formatGithubOutputs, parseRustCheckArgs, resolveRustCheckPlan } from "./rust-check.mjs";
import { RUST_VERSION } from "./rust-toolchain.mjs";

const RENDERER_CRATE = "sigo-terminal-renderer";
const RUST_CHECK = fileURLToPath(new URL("rust-check.mjs", import.meta.url));
const roots = [];
// Each test spawns about ten short processes, which is slow on a loaded machine.
vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// `cargo <missing subcommand>` and `cargo <failing subcommand>` exit non-zero; every non-probe call is logged,
// prefixed with RUSTDOCFLAGS when the gate sets it.
const FAKE_CARGO = `#!/bin/sh
case " $FAKE_MISSING " in *" $1 "*) exit 101 ;; esac
[ "$1" = --version ] || [ "$2" = --version ] && exit 0
if [ "$1" = metadata ]; then printf '{"workspace_root":"%s","packages":[]}\\n' "$PWD"; exit 0; fi
echo "\${RUSTDOCFLAGS:+RUSTDOCFLAGS=$RUSTDOCFLAGS }cargo $*" >> "$FAKE_LOG"
case " $FAKE_FAILING " in *" $1 "*) exit 7 ;; esac
exit 0
`;

/** Runs the real gate with a toolchain that lacks the named tools, and records the cargo commands it ran. */
function rustCheck({ missing = [], failing = [], args = [], ci = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "sigo-rust-check-"));
  roots.push(root);
  const bin = join(root, "bin");
  const log = join(root, "log");
  mkdirSync(bin);
  writeFileSync(log, "");
  if (!missing.includes("cargo")) {
    writeFileSync(join(bin, "cargo"), FAKE_CARGO, { mode: 0o755 });
  }
  if (!missing.includes("hc")) writeFileSync(join(bin, "hc"), "");
  const result = spawnSync(process.execPath, [RUST_CHECK, ...args], {
    encoding: "utf8",
    env: {
      PATH: bin,
      FAKE_LOG: log,
      FAKE_MISSING: missing.join(" "),
      FAKE_FAILING: failing.join(" "),
      ...(ci ? { CI: "true" } : {}),
    },
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    commands: readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}

test("a complete toolchain runs nextest and then doctests", () => {
  const { status, output, commands } = rustCheck();
  assert.equal(status, 0, output);
  const nextest = commands.indexOf("cargo nextest run --locked --workspace");
  assert.notEqual(nextest, -1, commands.join("\n"));
  assert.equal(commands[nextest + 1], "cargo test --doc --locked --workspace");
  assert.equal(
    commands[nextest + 2],
    "RUSTDOCFLAGS=-D warnings cargo doc --no-deps --locked --workspace",
  );
  assert.ok(commands.includes("cargo fmt --all --check"));
  assert.ok(commands.includes("cargo deny check"));
  assert.ok(commands.includes("cargo machete --with-metadata"));
  assert.doesNotMatch(output, /SKIP|WARNING/);
});

test("a run without hc says before and after the checks that no real core was tested", () => {
  const notice = /\[SKIP\] hc not found: tests against a real herdr-core are NOT run/g;
  const { status, output } = rustCheck({ missing: ["hc"] });
  assert.equal(status, 0, output);
  assert.equal(output.match(notice)?.length, 2, output);
  // In CI the tests that need it fail.
  assert.doesNotMatch(rustCheck({ missing: ["hc"], ci: true }).output, notice);
  assert.doesNotMatch(rustCheck({ missing: ["hc"], args: ["--only", "fmt"] }).output, notice);
});

test("a full run executes the whole checklist in order", () => {
  const { status, output } = rustCheck();
  assert.equal(status, 0, output);
  // The gate echoes each check before running it, including the Node domain-code check.
  const executed = output
    .split("\n")
    .filter((line) => line.startsWith("$ "))
    .map((line) => line.slice(2).replace(process.execPath, "node"));
  assert.deepEqual(executed, [
    "cargo xtask invariants",
    "node tooling/check/domain-codes.mjs --check",
    "cargo fmt --all --check",
    "cargo clippy --locked --workspace --lib --bins -- -D warnings",
    "cargo clippy --locked --workspace --tests --examples -- -D warnings -A clippy::too_many_lines -A clippy::unwrap_used -A clippy::expect_used -A clippy::panic -A clippy::unreachable -A clippy::indexing_slicing -A clippy::disallowed_methods -A clippy::print_stdout -A clippy::print_stderr -A clippy::exit",
    "cargo clippy --locked -p sigo-native --features automation --lib --bins -- -D warnings",
    "cargo clippy --locked -p sigo-native --features automation --tests --examples -- -D warnings -A clippy::too_many_lines -A clippy::unwrap_used -A clippy::expect_used -A clippy::panic -A clippy::unreachable -A clippy::indexing_slicing -A clippy::disallowed_methods -A clippy::print_stdout -A clippy::print_stderr -A clippy::exit",
    "cargo clippy --locked --target wasm32-unknown-unknown -p sigo-web-bindings --lib -- -D warnings",
    "cargo nextest run --locked --workspace",
    "cargo test --doc --locked --workspace",
    'RUSTDOCFLAGS="-D warnings" cargo doc --no-deps --locked --workspace',
    "cargo deny check",
    "cargo machete --with-metadata",
  ]);
});

test("--only node runs just the Node domain-code check without probing cargo tools", () => {
  const { status, output, commands } = rustCheck({
    missing: ["fmt", "clippy", "nextest"],
    args: ["--strict", "--only", "node"],
  });
  assert.equal(status, 0, output);
  const executed = output
    .split("\n")
    .filter((line) => line.startsWith("$ "))
    .map((line) => line.slice(2).replace(process.execPath, "node"));
  assert.deepEqual(executed, ["node tooling/check/domain-codes.mjs --check"]);
  assert.deepEqual(commands, []);
});

test("--only cargo keeps the cargo checks and leaves out the Node domain-code check", () => {
  const { status, output } = rustCheck({ args: ["--only", "cargo"] });
  assert.equal(status, 0, output);
  assert.doesNotMatch(output, /domain-codes/);
  assert.match(output, /\$ cargo xtask invariants/);
});

test("CI runs nextest with the ci profile", () => {
  const { status, output, commands } = rustCheck({ ci: true });
  assert.equal(status, 0, output);
  assert.ok(commands.includes("cargo nextest run --locked --workspace --profile ci"));
  assert.ok(commands.includes("cargo test --doc --locked --workspace"));
});

const REMEDIES = {
  cargo: `rustup toolchain install ${RUST_VERSION}`,
  fmt: `rustup component add rustfmt --toolchain ${RUST_VERSION}`,
  clippy: `rustup component add clippy --toolchain ${RUST_VERSION}`,
  nextest: "cargo binstall cargo-nextest",
  deny: "cargo binstall cargo-deny",
  machete: "cargo binstall cargo-machete",
};

test.each(["cargo", "fmt", "clippy"])(
  "a local run without %s fails before running any check",
  (tool) => {
    const { status, output, commands } = rustCheck({ missing: [tool] });
    assert.equal(status, 1, output);
    assert.ok(output.includes(REMEDIES[tool]), output);
    assert.deepEqual(commands, []);
  },
);

test.each(Object.keys(REMEDIES))("CI and --strict both fail closed without %s", (tool) => {
  for (const mode of [{ ci: true }, { args: ["--strict"] }]) {
    const { status, output, commands } = rustCheck({ missing: [tool], ...mode });
    assert.equal(status, 1, output);
    assert.ok(output.includes(REMEDIES[tool]), output);
    assert.deepEqual(commands, []);
  }
});

test("a local run without cargo-nextest warns and falls back to cargo test", () => {
  const { status, output, commands } = rustCheck({ missing: ["nextest"] });
  assert.equal(status, 0, output);
  assert.match(output, /\[WARNING\] cargo-nextest.*cargo test --locked/);
  assert.ok(output.includes(REMEDIES.nextest), output);
  assert.ok(commands.includes("cargo test --locked --workspace"));
  assert.ok(commands.includes("cargo deny check"));
});

test.each(["deny", "machete"])("a local run without cargo-%s prints [SKIP] and passes", (tool) => {
  const { status, output, commands } = rustCheck({ missing: [tool] });
  assert.equal(status, 0, output);
  assert.match(output, new RegExp(`\\[SKIP\\] cargo-${tool}`));
  assert.ok(output.includes(REMEDIES[tool]), output);
  assert.equal(
    commands.some((command) => command.startsWith(`cargo ${tool}`)),
    false,
  );
  assert.ok(commands.includes("cargo nextest run --locked --workspace"));
});

test("all missing required tools are reported together", () => {
  const { status, output } = rustCheck({ missing: ["fmt", "clippy"] });
  assert.equal(status, 1);
  assert.ok(output.includes(REMEDIES.fmt), output);
  assert.ok(output.includes(REMEDIES.clippy), output);
});

test("a failing check fails the gate and stops later checks", () => {
  const { status, commands } = rustCheck({ failing: ["nextest"] });
  assert.notEqual(status, 0);
  assert.equal(commands.at(-1), "cargo nextest run --locked --workspace");
});

test("-p scopes every crate-level check and skips the workspace-level ones", () => {
  const { status, output, commands } = rustCheck({ args: ["-p", "sigo", "-p", "sigo-daemon"] });
  assert.equal(status, 0, output);
  assert.deepEqual(commands, [
    // Workspace invariants always run first, whatever the scope (ADR-0097 section 4).
    "cargo xtask invariants",
    "cargo fmt -p sigo -p sigo-daemon --check",
    "cargo clippy --locked -p sigo -p sigo-daemon --lib --bins -- -D warnings",
    "cargo clippy --locked -p sigo -p sigo-daemon --tests --examples -- -D warnings -A clippy::too_many_lines -A clippy::unwrap_used -A clippy::expect_used -A clippy::panic -A clippy::unreachable -A clippy::indexing_slicing -A clippy::disallowed_methods -A clippy::print_stdout -A clippy::print_stderr -A clippy::exit",
    "cargo nextest run --locked -p sigo -p sigo-daemon --no-tests=pass",
    "cargo test --doc --locked -p sigo -p sigo-daemon",
    "RUSTDOCFLAGS=-D warnings cargo doc --no-deps --locked -p sigo -p sigo-daemon",
  ]);
});

test("a scoped run that includes sigo-native also lints its automation feature", () => {
  const { status, output, commands } = rustCheck({ args: ["-p", "sigo-native"] });
  assert.equal(status, 0, output);
  assert.ok(
    commands.includes(
      "cargo clippy --locked -p sigo-native --features automation --lib --bins -- -D warnings",
    ),
    commands.join("\n"),
  );
});

test("a scoped run falls back to scoped cargo test without cargo-nextest", () => {
  const { status, output, commands } = rustCheck({ missing: ["nextest"], args: ["-p", "sigo"] });
  assert.equal(status, 0, output);
  assert.match(output, /\[WARNING\] cargo-nextest/);
  assert.ok(commands.includes("cargo test --locked -p sigo"));
});

test("a scoped run ignores missing tools that only workspace-level checks use", () => {
  const { status, output } = rustCheck({
    missing: ["deny", "machete"],
    args: ["--strict", "-p", "sigo"],
  });
  assert.equal(status, 0, output);
  assert.doesNotMatch(output, /SKIP/);
});

test("-p without a crate name is rejected", () => {
  for (const args of [["-p"], ["-p", "--strict"]]) {
    const { status, output, commands } = rustCheck({ args });
    assert.equal(status, 2);
    assert.match(output, /Usage:/);
    assert.deepEqual(commands, []);
  }
});

test("unknown arguments are rejected instead of silently weakening the gate", () => {
  const { status, output, commands } = rustCheck({ args: ["--stict"] });
  assert.equal(status, 2);
  assert.match(output, /Usage:/);
  assert.deepEqual(commands, []);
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
    pkg("sigo-service-client", "crates/sigo-service-client"),
    pkg("sigo-daemon", "crates/sigo-daemon", [
      { name: "sigo-channel", kind: null, path: `${root}/crates/sigo-channel` },
      { name: "sigo-service-client", kind: null, path: `${root}/crates/sigo-service-client` },
    ]),
    pkg("sigo", "crates/sigo", [
      { name: "sigo-daemon", kind: null, path: `${root}/crates/sigo-daemon` },
    ]),
    pkg(RENDERER_CRATE, "crates/sigo-terminal-renderer"),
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
      "scope=none\ncrates=\ncargo-packages=\nrun-channel-interop=false\nrun-worker-contract=false\nwork=false",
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
      changedFiles: ["crates/sigo-terminal-renderer/src/lib.rs"],
      metadata: syntheticMetadata(),
      workspaceRoot: "/workspace",
    });
    expect(rendererPlan.scope).toBe("partial");
    expect(rendererPlan.crates).toEqual([RENDERER_CRATE]);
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
    // The interop check alone still needs the Rust toolchain steps.
    expect(formatGithubOutputs(plan)).toMatch(/\nwork=true$/);
  });

  test("publishes work=true for any affected crate", () => {
    const plan = resolveRustCheckPlan({
      affectedBase: "HEAD^1",
      changedFiles: ["crates/sigo-channel/src/noise.rs"],
      metadata: syntheticMetadata(),
      workspaceRoot: "/workspace",
    });
    expect(formatGithubOutputs(plan)).toMatch(/\nwork=true$/);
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

test("--partition gives nextest one slice and rejects a malformed one", () => {
  const { output } = rustCheck({
    args: ["--partition", "2/4", "--only", "cargo-nextest"],
  });
  expect(output).toContain("--partition slice:2/4");
  expect(rustCheck({ args: ["--partition", "0/4"] }).status).toBe(2);
});
