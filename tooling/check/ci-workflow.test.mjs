// The deep property-test tier in the `rust` job (ADR-0085 section 4).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { test } from "vitest";

const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const prepareBinaryAction = readFileSync(
  new URL("../../.github/actions/prepare-e2e-binary/action.yml", import.meta.url),
  "utf8",
);

/** The source of one step of the `rust` job, without its neighbors. */
function rustStep(name) {
  const job = workflow.match(/^ {2}rust:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  const step = job.split(/^ {6}- /m).find((source) => source.startsWith(`name: ${name}\n`));
  assert.ok(step, `the rust job has no step named "${name}"`);
  return step;
}

/** The source of one step in `.github/actions/prepare-e2e-binary/action.yml`. */
function prepareBinaryStep(name) {
  const step = prepareBinaryAction
    .split(/^ {4}- /m)
    .find((source) => source.includes(`name: ${name}\n`));
  assert.ok(step, `prepare-e2e-binary has no step named "${name}"`);
  return step;
}

test("only a forced full run deepens every property and simulation test", () => {
  const step = rustStep("Run property and simulation tests with the deep budget");
  assert.match(step, /^ {8}if: needs\.plan\.outputs\.force == 'true'$/m);
  assert.match(step, /^ {10}SIGO_PROPTEST_PROFILE: deep$/m);
  assert.match(step, /cargo nextest run --locked --profile ci --workspace/);
  assert.equal(workflow.match(/SIGO_PROPTEST_PROFILE/g)?.length, 1);

  const pattern = step.match(/test\(\/(.+?)\/\)/)?.[1];
  assert.ok(pattern, "the step has no test name filter");
  const selected = new RegExp(pattern);
  for (const name of ["prop_round_trip", "archive::prop_tests::prop_safe_paths", "sim_crash"]) {
    assert.match(name, selected);
  }
  for (const name of ["archive::tests::accepts_safe_paths", "rejects_prop_names", "property"]) {
    assert.doesNotMatch(name, selected);
  }
});

test("a forced full run raises the Secure channel interop check to 128 iterations", () => {
  const step = rustStep("Run bidirectional Rust <-> TS Secure channel differential fuzzing");
  assert.match(
    step,
    /^ {10}SIGO_FUZZ_ITERS: \$\{\{ needs\.plan\.outputs\.force == 'true' && '128' \|\| '24' \}\}$/m,
  );
});

test("prepare-e2e-binary installs cargo-bloat whenever a build or bloat check can run", () => {
  const installBloat = prepareBinaryStep("Install cargo-bloat");
  assert.match(
    installBloat,
    /if: inputs\.check-size-budget == 'true' && \(steps\.restore\.outputs\.hit != 'true' \|\| inputs\.require-bloat == 'true'\)/,
  );
  assert.doesNotMatch(installBloat, /runner\.os == 'Linux'/);

  for (const name of [
    "Guard release binary linkage and size (Linux)",
    "Guard release binary linkage and size (macOS)",
  ]) {
    const guardStep = prepareBinaryStep(name);
    assert.match(
      guardStep,
      /BLOAT_FLAG: \$\{\{ inputs\.require-bloat == 'true' && '--bloat' \|\| \(steps\.restore\.outputs\.hit == 'true' && '--no-bloat' \|\| ''\) \}\}/,
    );
  }
});

test("the macOS Rust job plans its own crates and runs only clippy and nextest", () => {
  const job = workflow.match(/^ {2}rust-macos:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  const rust = workflow.match(/^ {2}rust:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  assert.match(job, /^ {4}runs-on: macos-15$/m);
  assert.match(job, /^ {4}if: contains\(fromJSON\(needs\.plan\.outputs\.jobs\), 'rust-macos'\)$/m);
  // PRs prune by the same base as the Linux job; main, nightly, and forced runs take the full plan.
  const base = (source) => source.match(/^ {6}SIGO_RUST_AFFECTED_BASE: (.+)$/m)?.[1];
  assert.ok(base(job));
  assert.equal(base(job), base(rust));
  assert.match(
    job,
    /run: node tooling\/check\/rust-check\.mjs --macos --plan-only --github-output\n/,
  );
  const checks = job
    .split(/^ {6}- /m)
    .find((step) => step.startsWith("name: Run clippy and nextest on macOS-specific crates\n"));
  assert.ok(checks, "the rust-macos job has no check step");
  assert.match(checks, /^ {8}if: steps\.rust-plan\.outputs\.macos == 'true'$/m);
  assert.match(
    checks,
    /run: node tooling\/check\/rust-check\.mjs --macos --only clippy,cargo-nextest\n/,
  );
  assert.match(job, /uses: \.\/\.github\/actions\/setup-sccache/);
  assert.match(workflow, /^ {8}rust-macos,$/m);
});
