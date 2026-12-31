// Rules for .github: the deep property-test tier in the `rust-test` job (ADR-0085 section 4), cache
// wiring, and the supply chain of actions and release jobs (SIGO-1268, end of this file).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, test } from "vitest";

const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const prepareBinaryAction = readFileSync(
  new URL("../../.github/actions/prepare-e2e-binary/action.yml", import.meta.url),
  "utf8",
);

/** The source of one step of the `rust-test` job, without its neighbors. */
function rustStep(name) {
  const job = workflow.match(/^ {2}rust-test:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  const step = job.split(/^ {6}- /m).find((source) => source.startsWith(`name: ${name}\n`));
  assert.ok(step, `the rust-test job has no step named "${name}"`);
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

const source = (name) =>
  readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), "utf8");

test("the macOS checks run clippy and nextest on separate Intel runners", () => {
  const checks = source("macos-checks.yml");
  const job = checks.match(/^ {2}rust:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  assert.match(job, /^ {4}runs-on: macos-15-intel$/m);
  assert.match(job, /^ {8}check: \[clippy, cargo-nextest\]$/m);
  // A failure on one runner must not cancel the other check.
  assert.match(job, /^ {6}fail-fast: false$/m);
  assert.match(
    job,
    /run: node tooling\/check\/rust-check\.mjs --macos --only \$\{\{ matrix\.check \}\}\n/,
  );
  // These checks cover every macOS-specific crate, never a diff.
  assert.doesNotMatch(checks, /SIGO_RUST_AFFECTED_BASE|--affected-base/);
  assert.match(job, /uses: \.\/\.github\/actions\/setup-rust-checks/);
});

test("the full tier and a separate schedule share the macOS checks (ADR-0041)", () => {
  const call = /^ {4}uses: \.\/\.github\/workflows\/macos-checks\.yml$/m;
  const job = workflow.match(/^ {2}macos:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  assert.match(job, /^ {4}if: contains\(fromJSON\(needs\.plan\.outputs\.jobs\), 'macos'\)$/m);
  assert.match(job, call);
  assert.match(workflow, /^ {8}macos,$/m);
  // The Intel pool is small: no other job of this workflow may wait for it.
  assert.doesNotMatch(workflow, /macos-15-intel/);

  const scheduled = source("macos.yml");
  assert.match(scheduled, call);
  assert.match(scheduled, /^ {4}- cron: /m);
  assert.match(scheduled, /^ {2}workflow_dispatch:$/m);
  assert.match(scheduled, /label: ci-macos\n/);
});

test("the connector probe runs weekly without secrets, and nothing waits for it (ADR-0110)", () => {
  const probe = source("connector-probe.yml");
  assert.match(probe, /^ {4}- cron: "\d+ \d+ \* \* \d"$/m);
  assert.match(probe, /^ {2}workflow_dispatch:$/m);
  assert.doesNotMatch(probe, /secrets|^ {2}(?:push|pull_request|workflow_call):/m);
  assert.match(probe, /label: ci-connectors\n/);
  assert.match(probe, /details: \$\{\{ needs\.probe\.outputs\.failures \}\}/);
  for (const name of ["ci.yml", "release.yml", "promote-official-service.yml"]) {
    assert.doesNotMatch(source(name), /connector-probe/);
  }
});

test("a push builds its release beside the checks but deploys only after ci-ok", () => {
  const build = workflow.match(/^ {2}release-build:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  assert.match(build, /^ {4}needs: plan$/m);
  assert.match(build, /^ {4}uses: \.\/\.github\/workflows\/build-official-service\.yml$/m);
  // The early build runs before any check passed, so it must hold no credentials.
  assert.doesNotMatch(build, /secrets/);
  assert.doesNotMatch(source("build-official-service.yml"), /secrets/);

  const release = workflow.match(/^ {2}release:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  assert.match(release, /needs\.ci-ok\.result == 'success'/);
  assert.match(release, /^ {4}needs: \[plan, ci-ok, release-build\]$/m);

  // Rerunning failed jobs keeps the old build, which authorization rejects, so release.yml builds again.
  const releaseWorkflow = source("release.yml");
  assert.match(
    releaseWorkflow,
    /^ {2}build:\n {4}needs: plan\n(?: {4}#.*\n)* {4}if: \$\{\{ needs\.plan\.outputs\.units != '' && inputs\.build-attempt != github\.run_attempt \}\}$/m,
  );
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

/** Every `--only` list that a Rust job of ci.yml passes to rust-check. */
function rustJobChecks() {
  const lint = workflow.match(/^ {2}rust-lint:\n([\s\S]*?)^ {2}\S/m)?.[1] ?? "";
  assert.match(
    lint,
    /run: node tooling\/check\/rust-check\.mjs --only \$\{\{ matrix\.checks \}\}\n/,
  );
  assert.match(lint, /^ {6}fail-fast: false$/m);
  const direct =
    workflow.match(
      /run: pnpm rust:check --partition \S+ matrix\.shard \S+ strategy\.job-total \}\} --only (\S+)\n/,
    )?.[1] ?? "";
  return [...lint.matchAll(/^ {12}checks: (\S+)$/gm)].map(([, list]) => list).concat(direct);
}

test("the parallel Rust jobs together run every rust-check tool exactly once", () => {
  const checks = readFileSync(new URL("./rust-check.mjs", import.meta.url), "utf8");
  const body = checks.slice(checks.indexOf("function buildChecks("));
  const tools = [...body.matchAll(/^ {4,6}(?:\{ )?tool: (?:"([a-z-]+)"|NODE_TOOL)/gm)].map(
    ([, tool]) => tool ?? "node",
  );
  assert.ok(tools.includes("node") && tools.includes("cargo-machete"));
  const scheduled = rustJobChecks().flatMap((list) => list.split(","));
  assert.deepEqual(scheduled.sort(), [...new Set(tools)].sort());
});

test("the Rust jobs set up their toolchain only when the plan has work", () => {
  assert.doesNotMatch(workflow, /run-channel-interop == 'true' \|\|/);
  const setups = workflow
    .split(/^ {6}- /m)
    .filter((step) => step.startsWith("uses: ./.github/actions/setup-rust-checks\n"));
  assert.deepEqual(
    setups.map((step) => step.match(/^ {8}if: (.+)$/m)?.[1]),
    ["steps.rust-plan.outputs.scope != 'none'", "steps.rust-plan.outputs.work == 'true'"],
  );
});

test("Linux and macOS Rust checks cache the libghostty-vt build, which sccache cannot", () => {
  const action = readFileSync(
    new URL("../../.github/actions/setup-rust-checks/action.yml", import.meta.url),
    "utf8",
  );
  // The directory `buildNativeLibVt` writes.
  assert.match(action, /^ {8}path: ~\/\.cache\/sigo\/ghostty-native$/m);
  // Saved before any check runs, so a failed job does not leave the next one to build it again.
  assert.match(action, /uses: actions\/cache\/save@[0-9a-f]{40} # v4$/m);
  assert.match(action, /uses: \.\/\.github\/actions\/setup-sccache/);
});

test("sccache picks read-write or read-only credentials in one place (ADR-0097 section 7)", () => {
  const action = readFileSync(
    new URL("../../.github/actions/setup-sccache/action.yml", import.meta.url),
    "utf8",
  );
  // Only trusted runs (push to main, the nightly schedule) may write, and only with both RW keys.
  assert.match(action, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  assert.match(action, /github\.event_name == 'schedule'/);
  // macos.yml runs several times a day and must reuse the cache that the nightly run rewrites.
  assert.match(
    action,
    /RECACHE: \$\{\{ github\.event_name == 'schedule' && github\.workflow == 'CI' \}\}/,
  );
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

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Workflows whose jobs sign, publish or deploy, or build what those jobs ship. Every job in them
 * follows the cache rule, because a poisoned build input is signed as readily as a poisoned tool.
 */
const RELEASE_WORKFLOWS = [
  "build-official-service.yml",
  "desktop-candidate.yml",
  "desktop-nsh-package.yml",
  "mobile-ghostty-native.yml",
  "nsh-cli.yml",
  "promote-official-service.yml",
  "release.yml",
  "rust-release-archive.yml",
  "self-host.yml",
].map((name) => `.github/workflows/${name}`);

/** External actions a release job may use. None of them restores the Actions cache by itself. */
const CACHE_FREE_ACTIONS = new Set([
  "actions/checkout",
  "actions/download-artifact",
  "actions/setup-node", // Only with its `cache` input off, checked below.
  "actions/upload-artifact",
  "android-actions/setup-android",
  "pnpm/action-setup", // Only with its `cache` input off, checked below.
  "taiki-e/install-action",
]);

const PINNED_ACTION = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d\S*$/;
const CACHE_INPUT_ON = "inputs.cache == 'true'";

function repositorySources() {
  const paths = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ".github"],
    { cwd: REPO_ROOT, encoding: "utf8" },
  )
    .split("\0")
    .filter((path) => /\.ya?ml$/.test(path));
  return new Map(paths.map((path) => [path, readFileSync(`${REPO_ROOT}${path}`, "utf8")]));
}

/** Every `uses:` value in a source, with its trailing comment, however the key is written. */
function actionReferences(source) {
  return [...source.matchAll(/^(?!\s*#).*?(?:^|[\s{,-])["']?uses["']?\s*:\s*(.+?)\s*$/gm)].map(
    ([, value]) => value,
  );
}

function unpinnedActions(sources) {
  return [...sources].flatMap(([path, source]) =>
    actionReferences(source)
      .filter((value) => !value.startsWith("./") && !PINNED_ACTION.test(value))
      .map((value) => `${path}: ${value}`),
  );
}

/** The value of a YAML key at one indentation; folded and literal blocks are joined by spaces. */
function field(block, indent, key) {
  const pattern = new RegExp(`^ {${indent}}${key}:(.*(?:\\n {${indent + 1},}\\S.*)*)`, "m");
  const value = block.match(pattern)?.[1];
  return value
    ?.replace(/^\s*[>|]-?\s*\n/, "")
    .replaceAll(/\s+/g, " ")
    .trim()
    .replace(/^(["'])(.*)\1$/, "$2");
}

/** Steps of a workflow job or a composite action; `indent` is the column of the step dash. */
function parseSteps(block, indent) {
  return block
    .split(new RegExp(`^ {${indent}}- `, "m"))
    .slice(1)
    .map((body) => {
      const step = `${" ".repeat(indent + 2)}${body}`;
      const inputs = step.match(
        new RegExp(`^ {${indent + 2}}with:\\n((?: {${indent + 4},}\\S.*\\n?)+)`, "m"),
      )?.[1];
      return {
        uses: field(step, indent + 2, "uses")?.replace(/\s+#.*$/, ""),
        condition: field(step, indent + 2, "if") ?? "",
        input: (name) => field(inputs ?? "", indent + 4, name),
      };
    });
}

function parseJobs(source) {
  const [, body = ""] = source.split(/^jobs:\n/m);
  return body
    .split(/^(?= {2}[\w-]+:\s*$)/m)
    .filter((block) => /^ {2}[\w-]+:/.test(block))
    .map((block) => ({
      name: block.match(/^ {2}([\w-]+):/)[1],
      block,
      call: field(block, 4, "uses"),
      steps: parseSteps(block, 6),
    }));
}

/** Local composite actions list their steps at one level less than jobs do. */
function localAction(sources, uses) {
  const directory = uses.replace(/^\.\//, "");
  const source = sources.get(`${directory}/action.yml`) ?? sources.get(`${directory}/action.yaml`);
  assert.ok(source, `${uses} has no action file`);
  return parseSteps(source, 4);
}

/** Cache restores that a list of steps can reach when the composite `cache` input has this value. */
function reachableCaches(sources, steps, cache, trail) {
  return steps.flatMap((step) => {
    if (!step.uses) return [];
    const guarded = step.condition.includes(CACHE_INPUT_ON) && !step.condition.includes("||");
    if (guarded && cache === "false") return [];
    const next = `${trail} > ${step.uses}`;
    if (step.uses.startsWith("./")) {
      const requested = step.input("cache") ?? "true";
      const passed = requested === "${{ inputs.cache }}" ? cache : requested;
      return reachableCaches(sources, localAction(sources, step.uses), passed, next);
    }
    const [name] = step.uses.split("@");
    if (!CACHE_FREE_ACTIONS.has(name)) return [next];
    const requested = step.input("cache");
    const off =
      requested === undefined ||
      requested === "false" ||
      (requested === `\${{ ${CACHE_INPUT_ON} && 'pnpm' || '' }}` && cache === "false");
    return off ? [] : [`${next} (cache: ${requested})`];
  });
}

function releaseCaches(sources, workflows) {
  return workflows.flatMap((path) =>
    parseJobs(sources.get(path)).flatMap((job) => {
      const trail = `${path} ${job.name}`;
      if (!job.call) return reachableCaches(sources, job.steps, "true", trail);
      return workflows.includes(job.call.replace(/^\.\//, "")) ? [] : [`${trail} > ${job.call}`];
    }),
  );
}

const RELEASE_AUTHORITY =
  /^ {4}environment:|^ {4}permissions: write-all|(?:contents|packages|id-token): write|^ {4}secrets: inherit/m;
const WORKFLOW_WRITE =
  /^permissions:(?: write-all|\n(?: {2}.*\n)*? {2}(?:contents|packages|id-token): write)/m;

/** Jobs outside the release workflows that hold release authority of their own. */
function unlistedReleaseJobs(sources, workflows) {
  return [...sources]
    .filter(([path]) => path.startsWith(".github/workflows/") && !workflows.includes(path))
    .flatMap(([path, source]) => {
      const jobs = parseJobs(source)
        .filter(
          ({ block, call }) =>
            RELEASE_AUTHORITY.test(block) && !workflows.includes(call?.replace(/^\.\//, "")),
        )
        .map(({ name }) => `${path} ${name}`);
      return WORKFLOW_WRITE.test(source) ? [`${path} (workflow permissions)`].concat(jobs) : jobs;
    });
}

const sources = repositorySources();
const SHA = "0123456789abcdef0123456789abcdef01234567";

describe("external actions are pinned by commit", () => {
  test("every workflow and composite action names a 40-hex commit and its tag", () => {
    assert.deepEqual(unpinnedActions(sources), []);
  });

  test("the step parser sees every action reference, so no rule below skips one", () => {
    for (const [path, source] of sources) {
      const parsed = path.startsWith(".github/actions/")
        ? parseSteps(source, 4).map(({ uses }) => uses)
        : parseJobs(source).flatMap(({ call, steps }) =>
            [call].concat(steps.map(({ uses }) => uses)),
          );
      const written = actionReferences(source).map((value) => value.replace(/\s+#.*$/, ""));
      assert.deepEqual(parsed.filter(Boolean), written, path);
    }
  });

  test("a mutable tag, branch, short commit, container or missing tag comment is reported", () => {
    const bad = [
      "      - uses: a/b@v4",
      "      - uses: a/b@main # v4",
      "      - uses: a/b@0123456 # v4",
      `      - uses: a/b@${SHA}`,
      "        uses: docker://alpine:3",
      '      - "uses": a/b@v4',
      "      - { name: x, uses: a/b@v4 }",
    ];
    for (const line of bad) {
      assert.equal(unpinnedActions(new Map([["w.yml", `${line}\n`]])).length, 1, line);
    }
    const good = `      - uses: a/b/c@${SHA} # v4.1.0\n      - uses: ./.github/actions/x\n`;
    assert.deepEqual(unpinnedActions(new Map([["w.yml", good]])), []);
  });
});

describe("release jobs do not restore the Actions cache", () => {
  test("no signing, publishing or release build job reaches a cache restore", () => {
    assert.deepEqual(releaseCaches(sources, RELEASE_WORKFLOWS), []);
  });

  test("every job with release authority belongs to a listed release workflow", () => {
    assert.deepEqual(unlistedReleaseJobs(sources, RELEASE_WORKFLOWS), []);
    // Each listed workflow exists, so a rename cannot drop one from the rule.
    for (const path of RELEASE_WORKFLOWS) assert.ok(sources.has(path), path);
  });

  const workflow = (step) => `jobs:\n  publish:\n    steps:\n${step}`;
  const action = (step) => `runs:\n  using: composite\n  steps:\n${step}`;
  const cachesOf = (step, actions = {}) =>
    releaseCaches(
      new Map([
        ["w.yml", workflow(step)],
        ...Object.entries(actions).map(([name, body]) => [
          `.github/actions/${name}/action.yml`,
          action(body),
        ]),
      ]),
      ["w.yml"],
    );
  const outer = "      - uses: ./.github/actions/outer\n";
  const outerOff = `${outer}        with:\n          cache: "false"\n`;
  const cacheStep = `    - uses: actions/cache@${SHA}\n`;
  const guard = "      if: inputs.cache == 'true'\n";

  test("a cache is found directly and through nested composite actions", () => {
    assert.equal(cachesOf(`      - uses: actions/cache/restore@${SHA}\n`).length, 1);
    assert.equal(cachesOf(`      - uses: vendor/new-tool@${SHA}\n`).length, 1);
    assert.equal(
      cachesOf(`      - uses: actions/setup-node@${SHA}\n        with:\n          cache: pnpm\n`)
        .length,
      1,
    );
    const nested = { outer: "    - uses: ./.github/actions/inner\n", inner: cacheStep };
    assert.equal(cachesOf(outerOff, nested).length, 1);
  });

  test("only the cache input, off at the caller and forwarded all the way, disables a cache", () => {
    const inner = `${cacheStep}${guard}`;
    const forwards =
      "    - uses: ./.github/actions/inner\n      with:\n        cache: ${{ inputs.cache }}\n";
    assert.deepEqual(cachesOf(outerOff, { outer: forwards, inner }), []);
    assert.equal(cachesOf(outer, { outer: forwards, inner }).length, 1);
    const drops = "    - uses: ./.github/actions/inner\n";
    assert.equal(cachesOf(outerOff, { outer: drops, inner }).length, 1);
    const weakened = `${cacheStep}      if: inputs.cache == 'true' || runner.os == 'macOS'\n`;
    assert.equal(cachesOf(outerOff, { outer: weakened }).length, 1);
  });

  test("a signing job in an unlisted workflow is reported", () => {
    for (const authority of [
      "    environment: desktop-signing\n",
      "    permissions:\n      contents: write\n",
      "    secrets: inherit\n",
    ]) {
      const unlisted = new Map([[".github/workflows/new.yml", `jobs:\n  sign:\n${authority}`]]);
      assert.deepEqual(unlistedReleaseJobs(unlisted, []), [".github/workflows/new.yml sign"]);
    }
  });
});
