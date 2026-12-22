// `rust-check.mjs --linux`: Linux clippy passes from another OS.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, expect, test, vi } from "vitest";

import { buildLinuxChecks } from "./rust-check.mjs";

const RUST_CHECK = fileURLToPath(new URL("rust-check.mjs", import.meta.url));
const CROSS_DIR = fileURLToPath(new URL("linux-cross", import.meta.url));
const roots = [];
vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot() {
  const root = mkdtempSync(join(tmpdir(), "sigo-rust-check-linux-"));
  roots.push(root);
  return root;
}

/** Runs the gate with a cargo that knows two platform-specific crates and a rustc without the target. */
function rustCheck(args) {
  const root = tempRoot();
  const bin = join(root, "bin");
  const log = join(root, "log");
  mkdirSync(bin);
  writeFileSync(log, "");
  writeFileSync(
    join(bin, "cargo"),
    `#!/bin/sh
if [ "$1 $2" = "xtask macos-crates" ]; then printf 'sigo-native\\nsigo-platform\\n'; exit 0; fi
echo "cargo $*" >> "${log}"
`,
    { mode: 0o755 },
  );
  writeFileSync(join(bin, "rustc"), `#!/bin/sh\necho "${root}/missing"\n`, { mode: 0o755 });
  const result = spawnSync(process.execPath, [RUST_CHECK, ...args], {
    encoding: "utf8",
    env: { PATH: bin },
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    commands: readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}

test("runs only the clippy passes, for the glibc Linux target", () => {
  const commands = buildLinuxChecks(["sigo-platform"]).map(({ args }) => args);
  expect(commands).toHaveLength(2);
  for (const args of commands) {
    expect(args.slice(0, 6)).toEqual([
      "clippy",
      "--target",
      "x86_64-unknown-linux-gnu",
      "--locked",
      "-p",
      "sigo-platform",
    ]);
  }
  // sigo-native adds both passes of its automation feature.
  expect(buildLinuxChecks(["sigo-native"])).toHaveLength(4);
});

test.skipIf(process.platform === "linux")(
  "a missing Rust target is a visible skip locally and a failure under --strict",
  () => {
    const local = rustCheck(["--linux", "-p", "sigo-platform"]);
    assert.equal(local.status, 0, local.output);
    assert.match(local.output, /^\[SKIP\] .*Linux-only clippy errors are NOT checked\.$/m);
    assert.match(local.output, /^ {2}Install: rustup target add x86_64-unknown-linux-gnu$/m);
    assert.deepEqual(local.commands, []);
    assert.equal(rustCheck(["--linux", "--strict"]).status, 1);
  },
);

test.skipIf(process.platform === "linux")(
  "crates without platform-specific code need no Linux passes",
  () => {
    const { status, output, commands } = rustCheck(["--linux", "--strict", "-p", "sigo-channel"]);
    assert.equal(status, 0, output);
    assert.match(output, /No platform-specific Rust crates in scope/);
    assert.deepEqual(commands, []);
  },
);

test("--linux rejects options that select other checks", () => {
  for (const args of [["--macos"], ["--plan-only"], ["--only", "clippy"]]) {
    const { status, output, commands } = rustCheck(["--linux", ...args]);
    assert.equal(status, 2, output);
    assert.deepEqual(commands, []);
  }
});

test("the cross toolchain runs Zig for Linux and drops the Rust target triple", () => {
  const zig = join(tempRoot(), "zig");
  writeFileSync(zig, `#!/bin/sh\nprintf '%s\\n' "$@"\n`, { mode: 0o755 });
  const run = (tool, args) =>
    spawnSync(join(CROSS_DIR, tool), args, {
      encoding: "utf8",
      env: { ...process.env, SIGO_ZIG: zig },
    })
      .stdout.trimEnd()
      .split("\n");
  const args = ["--target=x86_64-unknown-linux-gnu", "-c", "a file.c"];
  assert.deepEqual(run("cc", args), ["cc", "-target", "x86_64-linux-gnu", "-c", "a file.c"]);
  assert.deepEqual(run("c++", args), ["c++", "-target", "x86_64-linux-gnu", "-c", "a file.c"]);
  assert.deepEqual(run("ar", ["cq", "lib.a", "a.o"]), ["ar", "cq", "lib.a", "a.o"]);
});
