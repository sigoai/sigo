import assert from "node:assert/strict";

import { test } from "vitest";

import {
  buildCargoBloatArgs,
  parseRustSizeBudgetArgs,
  shouldRunCargoBloat,
} from "./rust-size-budget.mjs";

test("skips cargo-bloat by default when binary is within budget", () => {
  assert.equal(
    shouldRunCargoBloat({ withinBudget: true, runBloat: false, requireBloat: false }),
    false,
  );
  assert.equal(
    shouldRunCargoBloat({ withinBudget: false, runBloat: false, requireBloat: false }),
    true,
  );
  assert.equal(
    shouldRunCargoBloat({ withinBudget: true, runBloat: true, requireBloat: false }),
    true,
  );
  assert.equal(
    shouldRunCargoBloat({ withinBudget: true, runBloat: false, requireBloat: true }),
    true,
  );
});

test("uses isolated bloat profile for cargo-bloat so stripped release artifacts are untouched", () => {
  assert.deepEqual(buildCargoBloatArgs({ target: "x86_64-unknown-linux-musl" }), [
    "bloat",
    "--profile",
    "bloat",
    "--locked",
    "-p",
    "sigo",
    "--crates",
    "-n",
    "20",
    "--target",
    "x86_64-unknown-linux-musl",
  ]);
  assert.deepEqual(buildCargoBloatArgs({ target: undefined, profile: "bloat" }), [
    "bloat",
    "--profile",
    "bloat",
    "--locked",
    "-p",
    "sigo",
    "--crates",
    "-n",
    "20",
  ]);
});

test("parses CLI flags and rejects unknown options", () => {
  const parsed = parseRustSizeBudgetArgs([
    "--target",
    "x86_64-unknown-linux-musl",
    "--budget-mib",
    "16",
    "--bloat",
  ]);
  assert.equal(parsed.target, "x86_64-unknown-linux-musl");
  assert.equal(parsed.budgetBytes, 16 * 1024 * 1024);
  assert.equal(parsed.runBloat, true);
  assert.equal(parsed.requireBloat, false);
  assert.equal(parsed.profile, "bloat");
  assert.throws(() => parseRustSizeBudgetArgs(["--unknown"]), /Unknown option/);
});
