import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { expect, onTestFinished, test } from "vitest";

import { planVerification } from "./verification-plan.mjs";

function repository() {
  const cwd = mkdtempSync(join(tmpdir(), "sigo-verification-plan-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-C",
        cwd,
        "-c",
        "user.name=CI",
        "-c",
        "user.email=ci@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { encoding: "utf8" },
    ).trim();
  const commit = (files = {}) => {
    for (const [path, content] of Object.entries(files)) {
      const file = join(cwd, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    }
    git("add", "--all");
    git("commit", "--quiet", "--allow-empty", "-m", "verification fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet");
  return { cwd, git, commit };
}

test("plans the docs check for a Markdown-only tested tree", () => {
  const repo = repository();
  const base = repo.commit({ "README.md": "baseline" });
  const candidate = repo.commit({ "README.md": "revised" });
  expect(planVerification({ cwd: repo.cwd, base, candidate })).toMatchObject({
    base,
    candidate,
    jobs: ["static"],
    docsOnly: true,
  });
});

test("retains the baseline's reverse dependency after a workspace edge is removed", () => {
  const repo = repository();
  const base = repo.commit({
    "apps/server/package.json": {
      name: "@sigo/server",
      dependencies: { "@sigo/state": "workspace:*" },
    },
    "packages/state/package.json": { name: "@sigo/state" },
    "packages/state/src/index.ts": "baseline",
  });
  const candidate = repo.commit({
    "apps/server/package.json": { name: "@sigo/server" },
    "packages/state/src/index.ts": "changed",
  });
  expect(planVerification({ cwd: repo.cwd, base, candidate })).toMatchObject({
    affectedPackages: {
      "@sigo/server": ["apps/server/package.json", "packages/state/src/index.ts"],
      "@sigo/state": ["packages/state/src/index.ts"],
    },
    jobs: ["static", "types", "test", "test-discovery", "test-integration", "sigo-bin", "e2e"],
  });
});

test.each([
  "apps/web/src/features/workbench/terminal-viewport.ts",
  "apps/web/src/features/files/files-send-to-terminal.ts",
])("selects real-Core verification and release risk for an isolated change to %s", (file) => {
  const repo = repository();
  const base = repo.commit({ "apps/web/package.json": { name: "@sigo/web" } });
  const candidate = repo.commit({ [file]: "changed" });
  expect(planVerification({ cwd: repo.cwd, base, candidate })).toMatchObject({
    checks: {
      "e2e-real-core": {
        reasons: [file],
        prerequisites: ["sigo-bin", "build:test", "playwright:chromium", "herdr-core"],
      },
    },
    releaseRisk: ["e2e-real-core"],
  });
});

test("reports failures outside the plan when the full matrix executed", () => {
  const repo = repository();
  const base = repo.commit({ "apps/desktop/package.json": { name: "@sigo/desktop" } });
  const candidate = repo.commit({ "apps/desktop/src/main.ts": "changed" });
  const planner = fileURLToPath(new URL("./verification-shadow.mjs", import.meta.url));
  const results = {
    plan: { result: "success" },
    static: { result: "success" },
    types: { result: "success" },
    rust: { result: "success" },
    test: { result: "success" },
    "test-discovery": { result: "success" },
    "test-web": { result: "success" },
    "test-integration": { result: "success" },
    "sigo-bin": { result: "success" },
    "cli-binary": { result: "success" },
    "test-browser": { result: "success" },
    "mobile-bundle": { result: "success" },
    "gallery-linux": { result: "success" },
    e2e: { result: "success" },
    "renderer-gpu": { result: "success" },
    "e2e-real-core": { result: "failure" },
    desktop: { result: "failure" },
  };
  const output = execFileSync(process.execPath, [planner], {
    cwd: repo.cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      EVENT: "schedule",
      CI_RESULTS: JSON.stringify(results),
      GITHUB_STEP_SUMMARY: "",
    },
  });
  expect(JSON.parse(output)).toMatchObject({
    plan: {
      base,
      candidate,
      jobs: [
        "static",
        "types",
        "test",
        "test-discovery",
        "test-integration",
        "sigo-bin",
        "desktop",
      ],
    },
    comparison: {
      fullMatrix: true,
      selectedFailures: ["desktop"],
      unselectedFailures: ["e2e-real-core"],
      selectedWithoutResult: [],
    },
  });
});

test.each([
  [
    "apps/web/src/settings.ts",
    [
      "static",
      "types",
      "test",
      "test-discovery",
      "test-web",
      "test-integration",
      "sigo-bin",
      "gallery-linux",
      "e2e",
    ],
    ["apps/web/src/settings.ts"],
  ],
  [
    "apps/web/src/features/environment/channel.worker.ts",
    [
      "static",
      "types",
      "test",
      "test-discovery",
      "test-web",
      "test-integration",
      "sigo-bin",
      "test-browser",
      "gallery-linux",
      "e2e",
    ],
    ["apps/web/src/features/environment/channel.worker.ts"],
  ],
  [
    "apps/server/src/routes.ts",
    ["static", "types", "test", "test-discovery", "test-integration", "sigo-bin", "e2e"],
    undefined,
  ],
])("selects ordinary verification for %s", (file, jobs, desktopImpact) => {
  const repo = repository();
  const base = repo.commit({
    "apps/web/package.json": { name: "@sigo/web" },
    "apps/server/package.json": { name: "@sigo/server" },
    "apps/desktop/package.json": {
      name: "@sigo/desktop",
      dependencies: { "@sigo/web": "workspace:*" },
    },
  });
  const candidate = repo.commit({ [file]: "source change" });
  const plan = planVerification({ cwd: repo.cwd, base, candidate });
  expect(plan.jobs).toEqual(jobs);
  expect(plan.releaseRisk).toEqual([]);
  expect(plan.affectedPackages["@sigo/desktop"]).toEqual(desktopImpact);
});

test.each([
  [
    "Terminal",
    "packages/terminal-renderer",
    "@sigo/terminal-renderer",
    "src/frame-budget.test.ts",
    [
      "static",
      "types",
      "rust",
      "test",
      "test-discovery",
      "sigo-bin",
      "test-browser",
      "renderer-gpu",
      "e2e-real-core",
    ],
  ],
  [
    "Desktop",
    "apps/desktop",
    "@sigo/desktop",
    "src/clipboard-image.ts",
    ["static", "types", "test", "test-discovery", "test-integration", "sigo-bin", "desktop"],
  ],
  [
    "Mobile",
    "apps/mobile",
    "@sigo/mobile",
    "index.js",
    ["static", "types", "test", "test-discovery", "mobile-bundle"],
  ],
])("selects the expected checks for %s changes", (_, workspace, name, path, jobs) => {
  const repo = repository();
  const base = repo.commit({ [`${workspace}/package.json`]: { name } });
  const candidate = repo.commit({ [`${workspace}/${path}`]: "source change" });
  expect(planVerification({ cwd: repo.cwd, base, candidate }).jobs).toEqual(jobs);
});

test.each([
  ["crates/sigo-daemon/src/lib.rs", "@sigo/web", true],
  ["crates/sigo/src/main.rs", "@sigo/web", true],
  ["apps/web/src/features/desktop/use-desktop-bridge.ts", "@sigo/web", false],
  ["apps/web/src/features/workbench/user-terminal-clipboard.ts", "@sigo/web", true],
  ["contexts/environment/src/infrastructure/local-core-sockets.ts", "@sigo/environment", true],
  ["contexts/terminals/src/image-paste-contract.ts", "@sigo/terminals", true],
  ["packages/keymap/src/desktop-defaults.ts", "@sigo/keymap", true],
  ["packages/daemon-protocol/src/index.ts", "@sigo/daemon-protocol", true],
  ["tooling/test-fixtures/keymap.ts", "@sigo/test-fixtures", true],
])("selects native verification for %s", (file, name, realCore) => {
  const repo = repository();
  const workspace = file.startsWith("crates/") ? "apps/web" : file.split("/").slice(0, 2).join("/");
  const base = repo.commit({ [`${workspace}/package.json`]: { name } });
  const candidate = repo.commit({ [file]: "source change" });
  const plan = planVerification({ cwd: repo.cwd, base, candidate });
  expect(plan.checks.desktop?.reasons).toEqual([file]);
  expect(plan.releaseRisk).toEqual(realCore ? ["e2e-real-core", "desktop"] : ["desktop"]);
});

test("retains both owners when a file is renamed across workspaces", () => {
  const repo = repository();
  const base = repo.commit({
    "apps/web/package.json": { name: "@sigo/web" },
    "apps/server/package.json": { name: "@sigo/server" },
    "apps/web/settings.ts": "export const settings = {};",
  });
  repo.git("mv", "apps/web/settings.ts", "apps/server/settings.ts");
  const candidate = repo.commit();
  expect(planVerification({ cwd: repo.cwd, base, candidate }).affectedPackages).toEqual({
    "@sigo/server": ["apps/server/settings.ts"],
    "@sigo/web": ["apps/web/settings.ts"],
  });
});

test("recomputes release risk for the exact baseline and each candidate without dropping an unreleased Relay change", () => {
  const repo = repository();
  const production = repo.commit({
    "apps/relay/package.json": { name: "@sigo/relay-worker" },
    "apps/web/package.json": { name: "@sigo/web" },
  });
  const relay = "apps/relay/src/environment-relay.ts";
  const unpromoted = repo.commit({ [relay]: "changed transport" });
  const candidate = repo.commit({ "apps/web/src/copy.ts": "copy edit" });
  const infer = (base, tree) => planVerification({ cwd: repo.cwd, base, candidate: tree });
  for (const tree of [unpromoted, candidate]) {
    expect(infer(production, tree)).toMatchObject({
      base: production,
      candidate: tree,
      checks: {
        e2e: {
          reasons: expect.arrayContaining([relay]),
          prerequisites: ["sigo-bin", "build:test", "playwright:chromium"],
        },
        "e2e-real-core": {
          reasons: [relay],
          prerequisites: ["sigo-bin", "build:test", "playwright:chromium", "herdr-core"],
        },
      },
      releaseRisk: ["e2e-real-core"],
    });
  }
  expect(infer(unpromoted, candidate).releaseRisk).toEqual([]);
});

const matrix = [
  "static",
  "types",
  "rust",
  "test",
  "test-discovery",
  "test-web",
  "test-integration",
  "sigo-bin",
  "cli-binary",
  "mobile-bundle",
  "test-browser",
  "gallery-linux",
  "e2e",
  "renderer-gpu",
  "e2e-real-core",
  "desktop",
];

test.each([
  ["pnpm-lock.yaml", "Shared input: pnpm-lock.yaml"],
  ["tooling/check/rust-bin-cache.mjs", "Shared input: tooling/check/rust-bin-cache.mjs"],
  ["new-area/entry.ts", "Unknown input: new-area/entry.ts"],
])("expands the plan for %s with a reason", (path, reason) => {
  const repo = repository();
  const base = repo.commit();
  const candidate = repo.commit({ [path]: "changed" });
  expect(planVerification({ cwd: repo.cwd, base, candidate })).toMatchObject({
    jobs: matrix,
    fallbackReasons: [reason],
  });
});

test("expands the plan when the baseline or graph is unavailable", () => {
  const repo = repository();
  const base = repo.commit();
  const candidate = repo.commit({
    "apps/server/package.json": {
      name: "@sigo/server",
      dependencies: { "@sigo/missing": "workspace:*" },
    },
  });
  expect(planVerification({ cwd: repo.cwd, base: "missing", candidate })).toMatchObject({
    base: null,
    candidate,
    jobs: matrix,
    fallbackReasons: ["Diff unavailable"],
  });
  expect(planVerification({ cwd: repo.cwd, base, candidate })).toMatchObject({
    jobs: matrix,
    fallbackReasons: [
      "Incomplete workspace graph: Unresolved workspace dependency @sigo/missing in @sigo/server",
    ],
  });
});

test("fails visibly when the candidate commit cannot be resolved", () => {
  const repo = repository();
  expect(() => planVerification({ cwd: repo.cwd, base: "HEAD", candidate: "missing" })).toThrow(
    /rev-parse .*missing/,
  );
});

test("compares the tested PR merge tree with its target base", () => {
  const repo = repository();
  repo.commit({
    "apps/server/package.json": { name: "@sigo/server" },
    "apps/web/package.json": { name: "@sigo/web" },
  });
  const target = repo.git("branch", "--show-current");
  repo.git("checkout", "--quiet", "-b", "proposal");
  repo.commit({ "apps/web/src/copy.ts": "proposal" });
  repo.git("checkout", "--quiet", target);
  const base = repo.commit({ "apps/server/src/routes.ts": "target branch change" });
  repo.git("merge", "--quiet", "--no-ff", "--no-edit", "proposal");
  const candidate = repo.git("rev-parse", "HEAD");

  const script = fileURLToPath(new URL("./verification-shadow.mjs", import.meta.url));
  const output = execFileSync(process.execPath, [script], {
    cwd: repo.cwd,
    encoding: "utf8",
    env: { ...process.env, EVENT: "pull_request", CI_RESULTS: "{}", GITHUB_STEP_SUMMARY: "" },
  });
  expect(JSON.parse(output)).toMatchObject({
    plan: { base, candidate, files: ["apps/web/src/copy.ts"] },
    comparison: {
      fullMatrix: false,
      selectedWithoutResult: [
        "static",
        "types",
        "test",
        "test-discovery",
        "test-web",
        "test-integration",
        "sigo-bin",
        "gallery-linux",
        "e2e",
      ],
    },
  });
});

test("selects Web and Desktop checks for a fixture imported in both projects", () => {
  const repo = repository();
  const fixture = "tooling/tests/desktop-keyboard.ts";
  const base = repo.commit({ [fixture]: "baseline" });
  const candidate = repo.commit({ [fixture]: "changed" });
  expect(planVerification({ cwd: repo.cwd, base, candidate }).checks).toMatchObject({
    e2e: { reasons: [fixture] },
    "e2e-real-core": { reasons: [fixture] },
    desktop: { reasons: [fixture] },
  });
});

test.each(["tooling/tests/server-state-purity.test.mjs", "tooling/tests/web-bundle.test.mjs"])(
  "selects the integration lane when only %s changes",
  (file) => {
    const repo = repository();
    const base = repo.commit({ [file]: "baseline" });
    const candidate = repo.commit({ [file]: "test edit" });
    const { checks } = planVerification({ cwd: repo.cwd, base, candidate });
    expect(checks["test-integration"]?.reasons).toEqual([file]);
  },
);

test("uses the execution plan only after incremental CI is enabled", () => {
  const repo = repository();
  repo.commit({ "apps/mobile/package.json": { name: "@sigo/mobile" } });
  repo.commit({ "apps/mobile/index.js": "mobile change" });
  const planner = fileURLToPath(new URL("./ci-scope.mjs", import.meta.url));
  const run = (mode, labels = []) => {
    const output = execFileSync(process.execPath, [planner], {
      cwd: repo.cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        EVENT: "pull_request",
        PR_LABELS: JSON.stringify(labels),
        CI_PLAN_MODE: mode,
        GITHUB_OUTPUT: "",
        GITHUB_STEP_SUMMARY: "",
      },
    });
    return JSON.parse(output.match(/^jobs=(.+)$/m)[1]);
  };
  expect(run("")).toContain("test-web");
  expect(run("incremental")).toEqual([
    "static",
    "types",
    "test",
    "test-discovery",
    "mobile-bundle",
  ]);
  expect(run("incremental", ["ci:full"])).toEqual(matrix);
});

test.each([
  ["Cargo.toml", ["static", "types", "rust", "test", "test-discovery", "sigo-bin", "cli-binary"]],
  ["deny.toml", ["static", "types", "rust", "test", "test-discovery"]],
  ["clippy.toml", ["static", "types", "rust", "test", "test-discovery"]],
  [".config/nextest.toml", ["static", "types", "rust", "test", "test-discovery"]],
  [
    ".cargo/config.toml",
    ["static", "types", "rust", "test", "test-discovery", "sigo-bin", "cli-binary"],
  ],
  [
    "rust-toolchain.toml",
    ["static", "types", "rust", "test", "test-discovery", "sigo-bin", "cli-binary"],
  ],
  [
    "proto/sigo/v1/daemon.proto",
    ["static", "types", "rust", "test", "test-discovery", "sigo-bin", "cli-binary"],
  ],
  [
    "herdr.lock.toml",
    ["static", "types", "rust", "test", "test-discovery", "sigo-bin", "cli-binary"],
  ],
  [
    "packages/golden-vectors/vectors/inbox/inbox.json",
    ["static", "types", "rust", "test", "test-discovery"],
  ],
  [
    "contexts/conversations/test/fixtures/claude-real-shape.jsonl",
    ["static", "types", "rust", "test", "test-discovery", "sigo-bin", "cli-binary"],
  ],
  [
    "crates/sigo/src/main.rs",
    [
      "static",
      "types",
      "rust",
      "test",
      "test-discovery",
      "sigo-bin",
      "cli-binary",
      "e2e-real-core",
      "desktop",
    ],
  ],
])("selects the expected checks for root workspace Rust file %s", (file, expectedJobs) => {
  const repo = repository();
  const base = repo.commit();
  const candidate = repo.commit({ [file]: "rust change" });
  const plan = planVerification({ cwd: repo.cwd, base, candidate });
  expect(plan.fallbackReasons).toEqual([]);
  expect(plan.checks.rust?.reasons).toEqual([file]);
  expect(plan.jobs).toEqual(expectedJobs);
});

test("selects rust and cli-binary when tooling/tests/cli-attach-pty.py changes", () => {
  const repo = repository();
  const file = "tooling/tests/cli-attach-pty.py";
  const base = repo.commit({ [file]: "baseline" });
  const candidate = repo.commit({ [file]: "changed" });
  const plan = planVerification({ cwd: repo.cwd, base, candidate });
  expect(plan.fallbackReasons).toEqual([]);
  expect(plan.checks.rust?.reasons).toEqual([file]);
  expect(plan.checks["cli-binary"]?.reasons).toEqual([file]);
});
