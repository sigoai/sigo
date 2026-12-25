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

test("the macOS Rust job plans its own crates and runs clippy and nextest on separate runners", () => {
  const job = workflow.match(/^ {2}rust-macos:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  const rust = workflow.match(/^ {2}rust:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  assert.match(job, /^ {4}runs-on: macos-15-intel$/m);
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
    .find((step) => step.startsWith("name: Run ${{ matrix.check }} on macOS-specific crates\n"));
  assert.ok(checks, "the rust-macos job has no check step");
  assert.match(checks, /^ {8}if: steps\.rust-plan\.outputs\.macos == 'true'$/m);
  assert.match(
    checks,
    /run: node tooling\/check\/rust-check\.mjs --macos --only \$\{\{ matrix\.check \}\}\n/,
  );
  assert.match(job, /^ {8}check: \[clippy, cargo-nextest\]$/m);
  // A failure on one runner must not cancel the other check.
  assert.match(job, /^ {6}fail-fast: false$/m);
  assert.match(job, /uses: \.\/\.github\/actions\/setup-sccache/);
  // The directory `buildNativeLibVt` writes; sccache cannot cache that Zig build.
  assert.match(job, /^ {10}path: ~\/\.cache\/sigo\/ghostty-native$/m);
  assert.match(workflow, /^ {8}rust-macos,$/m);
});

const rootManifest = readFileSync(new URL("../../Cargo.toml", import.meta.url), "utf8");

/** The body of one `[section]` of the root Cargo manifest, without the next section. */
function manifestSection(name) {
  const start = rootManifest.indexOf(`\n[${name}]\n`);
  assert.notEqual(start, -1, `Cargo.toml has no [${name}] section`);
  const body = rootManifest.slice(start + name.length + 4);
  return body.slice(0, body.search(/^\[/m) === -1 ? undefined : body.search(/^\[/m));
}

test("local and CI builds share one dev profile with panic line numbers (ADR-0097 section 7)", () => {
  assert.match(manifestSection("profile.dev"), /^debug = "line-tables-only"$/m);
  assert.match(manifestSection('profile.dev.package."*"'), /^debug = false$/m);
  assert.doesNotMatch(workflow, /CARGO_PROFILE_/);
});

test("the rust job gates its toolchain setup on the plan's single work output", () => {
  assert.doesNotMatch(workflow, /run-channel-interop == 'true' \|\|/);
  for (const name of [
    "Install Rust test tools",
    "Enable mold linker for Linux host dev/test builds",
    "Set up sccache",
    "Cache C sys crate build script outputs",
  ]) {
    assert.match(rustStep(name), /^ {8}if: steps\.rust-plan\.outputs\.work == 'true'$/m);
  }
});

test("sccache picks read-write or read-only credentials in one place (ADR-0097 section 7)", () => {
  const action = readFileSync(
    new URL("../../.github/actions/setup-sccache/action.yml", import.meta.url),
    "utf8",
  );
  // Only trusted runs (push to main, the nightly schedule) may write, and only with both RW keys.
  assert.match(action, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  assert.match(action, /github\.event_name == 'schedule'/);
  assert.doesNotMatch(workflow, /SCCACHE_RW_[A-Z_]+ != ''/);
  assert.doesNotMatch(workflow, /'schedule'\) && secrets\.SCCACHE/);
  const uses = workflow
    .split(/^ {6}- /m)
    .filter((step) => step.includes("uses: ./.github/actions/setup-sccache"));
  assert.ok(uses.length >= 2);
  for (const step of uses) {
    assert.match(step, /read-write-access-key-id: \$\{\{ secrets\.SCCACHE_RW_ACCESS_KEY_ID \}\}/);
    assert.match(step, /access-key-id: \$\{\{ secrets\.SCCACHE_RO_ACCESS_KEY_ID \}\}/);
    assert.doesNotMatch(step, /read-only:|recache:/);
  }
});

test("the wasm build sees every variable that setup-sccache configures for sccache", () => {
  const action = readFileSync(
    new URL("../../.github/actions/setup-sccache/action.yml", import.meta.url),
    "utf8",
  );
  const configured = [
    ...action.matchAll(/printf '((?:RUSTC_WRAPPER|SCCACHE_|AWS_)[A-Z0-9_]*)=/g),
  ].map(([, name]) => name);
  assert.ok(configured.includes("AWS_SECRET_ACCESS_KEY"));
  // Turbo hides every other variable from the task, and sccache without its credentials fails the build.
  const turbo = readFileSync(
    new URL("../../packages/terminal-engine/turbo.json", import.meta.url),
    "utf8",
  );
  const passed = JSON.parse(turbo.match(/"passThroughEnv": (\[[^\]]*\])/)?.[1] ?? "[]");
  const hidden = configured.filter(
    (name) =>
      !passed.some(
        (entry) => name === entry || (entry === "SCCACHE_*" && name.startsWith("SCCACHE_")),
      ),
  );
  assert.deepEqual(hidden, []);
});

test("the wasm build is cached by every crate that it compiles", () => {
  const turbo = readFileSync(
    new URL("../../packages/terminal-engine/turbo.json", import.meta.url),
    "utf8",
  );
  const crates = new Set(["sigo-web-bindings"]);
  for (const crate of crates) {
    const manifest = readFileSync(
      new URL(`../../crates/${crate}/Cargo.toml`, import.meta.url),
      "utf8",
    );
    for (const section of manifest.split(/^(?=\[)/m)) {
      if (!/^\[(?:.+\.)?(?:build-)?dependencies\]/.test(section)) continue;
      for (const [, name] of section.matchAll(/^(sigo-[a-z-]+)\b/gm)) crates.add(name);
    }
  }
  assert.ok(crates.size > 1);
  const missing = [...crates].filter((crate) => !turbo.includes(`$TURBO_ROOT$/crates/${crate}/**`));
  assert.deepEqual(missing, [], "a change in these crates would restore an old engine");
});

test("the Web unit shards build the terminal engine that their tests load", () => {
  const job = workflow.match(/^ {2}test-web:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  const engine = job.indexOf("- run: pnpm build:wasm\n");
  assert.notEqual(engine, -1, "test-web does not build the terminal engine");
  assert.ok(engine < job.indexOf("run-ci-test-suite.mjs test-web"));
});

test("the real-hc contract runs under nextest", () => {
  const step = rustStep("Run herdr-client real-hc contract tests");
  assert.match(
    step,
    /cargo nextest run --locked --profile ci -p herdr-client --test real_hc_contract/,
  );
  assert.doesNotMatch(step, /cargo test /);
});

test("the shared build task leaves out the native Desktop build, which needs the NSH CLI", () => {
  // `pnpm build` and `pnpm build:test` run on CI jobs and contributor machines without that CLI.
  const { scripts } = JSON.parse(
    readFileSync(new URL("../../apps/desktop/package.json", import.meta.url), "utf8"),
  );
  assert.equal(scripts.build, undefined);
  assert.match(scripts["build:native"], /nsh-cli\.mjs build$/);
});
