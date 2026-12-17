import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, test, vi } from "vitest";

const RUST_CHECK = fileURLToPath(new URL("rust-check.mjs", import.meta.url));
const roots = [];
// Each test spawns about ten short processes, which is slow on a loaded machine.
vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// `cargo <missing subcommand>` and `cargo <failing subcommand>` exit non-zero; every non-probe call is logged.
const FAKE_CARGO = `#!/bin/sh
case " $FAKE_MISSING " in *" $1 "*) exit 101 ;; esac
[ "$1" = --version ] || [ "$2" = --version ] && exit 0
if [ "$1" = metadata ]; then printf '{"workspace_root":"%s","packages":[]}\\n' "$PWD"; exit 0; fi
echo "cargo $*" >> "$FAKE_LOG"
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
  writeFileSync(join(bin, "rustc"), `#!/bin/sh\necho "${root}"\n`, { mode: 0o755 });
  if (!missing.includes("wasm32")) {
    mkdirSync(join(root, "lib", "rustlib", "wasm32-unknown-unknown"), { recursive: true });
  }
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
  assert.ok(commands.includes("cargo fmt --all --check"));
  assert.ok(commands.includes("cargo deny check"));
  assert.ok(commands.includes("cargo machete --with-metadata"));
  assert.ok(
    commands.includes(
      "cargo clippy --locked -p sigo-terminal-renderer --target wasm32-unknown-unknown -- -D warnings",
    ),
  );
  assert.doesNotMatch(output, /SKIP|WARNING/);
});

test("CI runs nextest with the ci profile", () => {
  const { status, output, commands } = rustCheck({ ci: true });
  assert.equal(status, 0, output);
  assert.ok(commands.includes("cargo nextest run --locked --workspace --profile ci"));
  assert.ok(commands.includes("cargo test --doc --locked --workspace"));
});

const REMEDIES = {
  cargo: "rustup toolchain install 1.99.1",
  fmt: "rustup component add rustfmt --toolchain 1.99.1",
  clippy: "rustup component add clippy --toolchain 1.99.1",
  wasm32: "rustup target add wasm32-unknown-unknown --toolchain 1.99.1",
  nextest: "cargo binstall cargo-nextest",
  deny: "cargo binstall cargo-deny",
  machete: "cargo binstall cargo-machete",
};

test.each(["cargo", "fmt", "clippy", "wasm32"])(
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
  const { status, output } = rustCheck({ missing: ["fmt", "wasm32"] });
  assert.equal(status, 1);
  assert.ok(output.includes(REMEDIES.fmt), output);
  assert.ok(output.includes(REMEDIES.wasm32), output);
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
    "cargo fmt -p sigo -p sigo-daemon --check",
    "cargo clippy --locked -p sigo -p sigo-daemon --lib --bins -- -D warnings",
    "cargo clippy --locked -p sigo -p sigo-daemon --tests --examples -- -D warnings -A clippy::unwrap_used -A clippy::expect_used -A clippy::panic",
    "cargo nextest run --locked -p sigo -p sigo-daemon --no-tests=pass",
    "cargo test --doc --locked -p sigo -p sigo-daemon",
  ]);
});

test("the wasm32 check and its target are required only when the terminal renderer is in scope", () => {
  const unaffected = rustCheck({ missing: ["wasm32"], args: ["-p", "sigo"] });
  assert.equal(unaffected.status, 0, unaffected.output);

  const missing = rustCheck({ missing: ["wasm32"], args: ["-p", "sigo-terminal-renderer"] });
  assert.equal(missing.status, 1);
  assert.ok(missing.output.includes(REMEDIES.wasm32), missing.output);

  const { commands } = rustCheck({ args: ["-p", "sigo-terminal-renderer"] });
  assert.ok(
    commands.includes(
      "cargo clippy --locked -p sigo-terminal-renderer --target wasm32-unknown-unknown -- -D warnings",
    ),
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
