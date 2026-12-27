// The macOS job's plan and check selection in rust-check.mjs (ADR-0097 section 7).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test, vi } from "vitest";

import { formatGithubOutputs, resolveMacosPlan, selectChecks } from "./rust-check.mjs";

const RUST_CHECK = fileURLToPath(new URL("rust-check.mjs", import.meta.url));
const MACOS_SET = ["sigo", "sigo-native", "sigo-platform"];
const roots = [];
vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const partialPlan = (crates) => ({
  scope: "partial",
  crates,
  reasons: [],
  cargoPackages: crates.join(","),
  runChannelInterop: false,
  runWorkerContract: false,
});

describe("resolveMacosPlan", () => {
  const loadMacosCrates = () => MACOS_SET;

  test("a pull request runs the macOS job for affected macOS-specific crates only", () => {
    const plan = resolveMacosPlan(partialPlan(["sigo", "sigo-channel", "sigo-daemon"]), {
      loadMacosCrates,
    });
    expect(plan.macos).toBe(true);
    expect(plan.macosCrates).toEqual(["sigo"]);
    expect(formatGithubOutputs(plan)).toMatch(/\nmacos=true\nmacos-crates=sigo\nwork=true$/);
  });

  test("a pull request that touches no macOS-specific crate skips the macOS job", () => {
    const plan = resolveMacosPlan(partialPlan(["sigo-channel"]), { loadMacosCrates });
    expect(plan.macos).toBe(false);
    expect(plan.macosCrates).toEqual([]);
    expect(formatGithubOutputs(plan)).toMatch(/\nmacos=false\nmacos-crates=\nwork=true$/);
  });

  test("a full plan (main push, schedule, forced PR) checks every macOS-specific crate", () => {
    const plan = resolveMacosPlan(
      { ...partialPlan([]), scope: "all", cargoPackages: "workspace" },
      { loadMacosCrates },
    );
    expect(plan.macos).toBe(true);
    expect(plan.macosCrates).toEqual(MACOS_SET);
  });

  test("scope none skips without computing the macOS set", () => {
    const plan = resolveMacosPlan(
      { ...partialPlan([]), scope: "none" },
      {
        loadMacosCrates: () => {
          throw new Error("not called");
        },
      },
    );
    expect(plan.macos).toBe(false);
  });

  test("a failure to compute the macOS set fails the plan instead of skipping the job", () => {
    expect(() =>
      resolveMacosPlan(partialPlan(["sigo"]), {
        loadMacosCrates: () => {
          throw new Error("xtask failed");
        },
      }),
    ).toThrow(/xtask failed/);
  });

  test("the Linux plan output stays unchanged without --macos", () => {
    expect(formatGithubOutputs(partialPlan(["sigo"]))).not.toMatch(/macos/);
  });
});

describe("selectChecks", () => {
  const checks = [
    { tool: "cargo", args: ["xtask"] },
    { tool: "clippy", args: ["lib"] },
    { tool: "clippy", args: ["tests"] },
    { tool: "cargo-nextest", args: ["run"] },
  ];
  const known = ["cargo", "clippy", "cargo-nextest", "cargo-deny"];

  test("keeps every check of the selected tools, in order", () => {
    expect(selectChecks(checks, ["cargo-nextest", "clippy"], known)).toEqual(checks.slice(1));
    expect(selectChecks(checks, undefined, known)).toBe(checks);
  });

  test("rejects unknown tools and empty selections", () => {
    expect(() => selectChecks(checks, ["clipy"], known)).toThrow(/unknown check tool clipy/);
    expect(() => selectChecks(checks, ["cargo-deny"], known)).toThrow(/selects no check/);
  });
});

// `cargo xtask macos-crates` prints FAKE_MACOS; every other non-probe call is logged.
const FAKE_CARGO = `#!/bin/sh
[ "$1" = --version ] || [ "$2" = --version ] && exit 0
if [ "$1 $2" = "xtask macos-crates" ]; then printf '%s\\n' $FAKE_MACOS; exit 0; fi
echo "cargo $*" >> "$FAKE_LOG"
exit 0
`;

function rustCheck(args) {
  const root = mkdtempSync(join(tmpdir(), "sigo-rust-check-macos-"));
  roots.push(root);
  const bin = join(root, "bin");
  const log = join(root, "log");
  mkdirSync(bin);
  writeFileSync(log, "");
  writeFileSync(join(bin, "cargo"), FAKE_CARGO, { mode: 0o755 });
  const result = spawnSync(process.execPath, [RUST_CHECK, ...args], {
    encoding: "utf8",
    env: { PATH: bin, FAKE_LOG: log, FAKE_MACOS: MACOS_SET.join(" "), CI: "true" },
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    commands: readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}

test("the macOS job runs both clippy passes and nextest on the macOS-specific crates", () => {
  const { status, output, commands } = rustCheck(["--macos", "--only", "clippy,cargo-nextest"]);
  assert.equal(status, 0, output);
  const scope = MACOS_SET.flatMap((crate) => ["-p", crate]).join(" ");
  assert.deepEqual(commands, [
    `cargo clippy --locked ${scope} --lib --bins -- -D warnings`,
    `cargo clippy --locked ${scope} --tests --examples -- -D warnings -A clippy::too_many_lines -A clippy::unwrap_used -A clippy::expect_used -A clippy::panic -A clippy::unreachable -A clippy::indexing_slicing -A clippy::disallowed_methods -A clippy::print_stdout -A clippy::print_stderr -A clippy::exit`,
    // sigo-native is macOS-specific, so its automation feature is linted here too.
    "cargo clippy --locked -p sigo-native --features automation --lib --bins -- -D warnings",
    "cargo clippy --locked -p sigo-native --features automation --tests --examples -- -D warnings -A clippy::too_many_lines -A clippy::unwrap_used -A clippy::expect_used -A clippy::panic -A clippy::unreachable -A clippy::indexing_slicing -A clippy::disallowed_methods -A clippy::print_stdout -A clippy::print_stderr -A clippy::exit",
    `cargo nextest run --locked ${scope} --no-tests=pass --profile ci`,
  ]);
});

test("--plan-only --macos prints the macOS decision without running checks", () => {
  const { status, output, commands } = rustCheck(["--macos", "--plan-only"]);
  assert.equal(status, 0, output);
  const plan = JSON.parse(output);
  assert.equal(plan.macos, true);
  assert.deepEqual(plan.macosCrates, MACOS_SET);
  assert.deepEqual(commands, []);
});

test("--macos with -p and unknown --only tools are rejected before any check", () => {
  for (const args of [["--macos", "-p", "sigo"], ["--only", "clipy"], ["--only"]]) {
    const { status, output, commands } = rustCheck(args);
    assert.equal(status, 2, output);
    assert.deepEqual(commands, []);
  }
});
