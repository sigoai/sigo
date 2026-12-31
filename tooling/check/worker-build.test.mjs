import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, test } from "vitest";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const VITEST_BIN = join(
  REPO_ROOT,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "vitest.cmd" : "vitest",
);
const TURBO_BIN = join(
  REPO_ROOT,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "turbo.cmd" : "turbo",
);
const WORKER_BUILD_MODULE_URL = pathToFileURL(
  join(REPO_ROOT, "tooling", "check", "worker-build.mjs"),
).href;

const tempDirs = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Create an isolated minimal turbo monorepo with `@sigo/relay`, `@sigo/relay-worker`,
 * and `@sigo/server` so real Vitest + Turbo globalSetup flows can be exercised without
 * mutating the live repository working tree.
 */
function createWorkerFixture({ relayValue = "v1" } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-worker-build-")));
  tempDirs.push(root);

  writeFileSync(join(root, ".gitignore"), ".turbo/\ndist/\nbuild-log.txt\n");
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "fixture-root", private: true, packageManager: "pnpm@10.34.3" }, null, 2)}\n`,
  );
  writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n  - contexts/*\n");
  writeFileSync(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(
    join(root, "turbo.json"),
    `${JSON.stringify(
      {
        $schema: "https://turbo.build/schema.json",
        globalEnv: ["NODE_ENV"],
        tasks: {
          build: {
            dependsOn: ["^build"],
            outputs: ["dist/**"],
          },
        },
      },
      null,
      2,
    )}\n`,
  );

  // contexts/relay (@sigo/relay)
  const relayContextDir = join(root, "contexts", "relay");
  mkdirSync(join(relayContextDir, "src"), { recursive: true });
  writeFileSync(
    join(relayContextDir, "package.json"),
    `${JSON.stringify(
      {
        name: "@sigo/relay",
        version: "0.0.0",
        private: true,
        type: "module",
        scripts: { build: "node build.mjs" },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(relayContextDir, "src", "marker.mjs"),
    `export const RELAY_MARKER = ${JSON.stringify(relayValue)};\n`,
  );
  writeFileSync(
    join(relayContextDir, "build.mjs"),
    [
      'import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";',
      'const source = readFileSync("src/marker.mjs", "utf8");',
      'if (source.includes("FAIL_BUILD")) {',
      '  process.stderr.write("Simulated relay compile error: FAIL_BUILD\\n");',
      "  process.exit(1);",
      "}",
      'mkdirSync("dist", { recursive: true });',
      'writeFileSync("dist/marker.mjs", source);',
      'appendFileSync("../../build-log.txt", "relay-context\\n");',
      "",
    ].join("\n"),
  );

  // apps/relay (@sigo/relay-worker)
  const relayWorkerDir = join(root, "apps", "relay");
  mkdirSync(relayWorkerDir, { recursive: true });
  writeFileSync(
    join(relayWorkerDir, "package.json"),
    `${JSON.stringify(
      {
        name: "@sigo/relay-worker",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies: { "@sigo/relay": "workspace:*" },
        scripts: { build: "node build.mjs" },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(relayWorkerDir, "build.mjs"),
    [
      'import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";',
      'const marker = readFileSync("../../contexts/relay/dist/marker.mjs", "utf8");',
      'mkdirSync("dist", { recursive: true });',
      'writeFileSync("dist/index.js", `// relay-worker\\n${marker}`);',
      'appendFileSync("../../build-log.txt", "relay-worker\\n");',
      "",
    ].join("\n"),
  );

  // apps/server (@sigo/server)
  const serverDir = join(root, "apps", "server");
  mkdirSync(join(serverDir, "test"), { recursive: true });
  writeFileSync(
    join(serverDir, "package.json"),
    `${JSON.stringify(
      {
        name: "@sigo/server",
        version: "0.0.0",
        private: true,
        type: "module",
        dependencies: { "@sigo/relay": "workspace:*" },
        scripts: { build: "node build.mjs" },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(serverDir, "build.mjs"),
    [
      'import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";',
      'const marker = readFileSync("../../contexts/relay/dist/marker.mjs", "utf8");',
      'mkdirSync("dist", { recursive: true });',
      'writeFileSync("dist/index.js", `// api-worker\\n${marker}`);',
      'appendFileSync("../../build-log.txt", "server-worker\\n");',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(serverDir, "test", "global-setup.mjs"),
    [
      `import { buildWorkerPackages } from ${JSON.stringify(WORKER_BUILD_MODULE_URL)};`,
      "",
      "export function setup() {",
      `  buildWorkerPackages(["@sigo/server", "@sigo/relay-worker"], { cwd: ${JSON.stringify(root)} });`,
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(serverDir, "vitest.config.mjs"),
    [
      "export default {",
      "  test: {",
      '    environment: "node",',
      '    include: ["test/**/*.test.mjs"],',
      '    globalSetup: ["./test/global-setup.mjs"],',
      "  },",
      "};",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(serverDir, "test", "worker-bundle.test.mjs"),
    [
      'import { readFileSync, writeFileSync } from "node:fs";',
      'import { expect, test } from "vitest";',
      "",
      'test("reads rebuilt server and relay worker bundles", () => {',
      '  if (process.env.SENTINEL_FILE) writeFileSync(process.env.SENTINEL_FILE, "ran");',
      '  const serverBundle = readFileSync(new URL("../dist/index.js", import.meta.url), "utf8");',
      '  const relayBundle = readFileSync(new URL("../../relay/dist/index.js", import.meta.url), "utf8");',
      '  const expected = process.env.EXPECTED_RELAY_MARKER ?? "v1";',
      "  expect(serverBundle).toContain(JSON.stringify(expected));",
      "  expect(relayBundle).toContain(JSON.stringify(expected));",
      "});",
      "",
    ].join("\n"),
  );

  writeFileSync(
    join(root, "vitest.config.mjs"),
    [
      "export default {",
      "  test: {",
      '    projects: ["apps/server/vitest.config.mjs"],',
      "  },",
      "};",
      "",
    ].join("\n"),
  );
  // Initialize a minimal git repo so turbo's file hashing works cleanly.
  spawnSync("git", ["init", "-q"], { cwd: root });

  return {
    root,
    relayMarkerPath: join(relayContextDir, "src", "marker.mjs"),
    buildLogPath: join(root, "build-log.txt"),
    serverDir,
    runServerTest(extraEnv = {}) {
      return spawnSync(VITEST_BIN, ["run", "apps/server/test/worker-bundle.test.mjs"], {
        cwd: root,
        encoding: "utf8",
        env: isolatedTurboEnv(extraEnv),
      });
    },
    readBuildLog() {
      try {
        return readFileSync(join(root, "build-log.txt"), "utf8").trim().split("\n").filter(Boolean);
      } catch {
        return [];
      }
    },
  };
}

function isolatedTurboEnv(extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  // Never hit or pollute CI's shared remote Turbo cache from isolated fixture tests.
  delete env.TURBO_API;
  delete env.TURBO_TOKEN;
  delete env.TURBO_TEAM;
  delete env.TURBO_REMOTE_CACHE_SIGNATURE_KEY;
  return env;
}

describe("Worker build globalSetup", () => {
  test("rebuilds server and relay workers when Relay context source changes without a manual build", () => {
    const fixture = createWorkerFixture({ relayValue: "v1" });

    const first = fixture.runServerTest({ EXPECTED_RELAY_MARKER: "v1" });
    expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0);

    // Edit Relay context source directly without running any manual build.
    writeFileSync(fixture.relayMarkerPath, 'export const RELAY_MARKER = "v2";\n');

    const second = fixture.runServerTest({ EXPECTED_RELAY_MARKER: "v2" });
    expect(second.status, `${second.stdout}\n${second.stderr}`).toBe(0);
  }, 30_000);

  test("skips rebuilding on turbo cache hits even after an external build or with TURBO_FORCE set", () => {
    const fixture = createWorkerFixture({ relayValue: "cached-v1" });

    // Simulate an external `pnpm build` / outer turbo task with NODE_ENV unset.
    const externalEnv = isolatedTurboEnv();
    delete externalEnv.NODE_ENV;
    delete externalEnv.TURBO_FORCE;
    delete externalEnv.TURBO_CACHE;
    const prebuild = spawnSync(
      TURBO_BIN,
      [
        "run",
        "build",
        "--output-logs=errors-only",
        "--ui=stream",
        "--filter=@sigo/server",
        "--filter=@sigo/relay-worker",
      ],
      { cwd: fixture.root, encoding: "utf8", env: externalEnv },
    );
    expect(prebuild.status, `${prebuild.stdout}\n${prebuild.stderr}`).toBe(0);
    const buildCountAfterPrebuild = fixture.readBuildLog().length;
    expect(buildCountAfterPrebuild).toBe(3);

    // Vitest sets NODE_ENV=test; globalSetup must still hit the cache populated by the external build.
    const cachedRun = fixture.runServerTest({ EXPECTED_RELAY_MARKER: "cached-v1" });
    expect(cachedRun.status, `${cachedRun.stdout}\n${cachedRun.stderr}`).toBe(0);
    expect(fixture.readBuildLog().length).toBe(buildCountAfterPrebuild);

    // Even if TURBO_FORCE or TURBO_CACHE is present in the caller environment, unchanged sources stay cached.
    const forcedEnvRun = fixture.runServerTest({
      EXPECTED_RELAY_MARKER: "cached-v1",
      TURBO_FORCE: "true",
      TURBO_CACHE: "local:,remote:",
    });
    expect(forcedEnvRun.status, `${forcedEnvRun.stdout}\n${forcedEnvRun.stderr}`).toBe(0);
    expect(fixture.readBuildLog().length).toBe(buildCountAfterPrebuild);
  }, 30_000);

  test("fails with clear build stderr and never runs tests against a stale bundle", () => {
    const fixture = createWorkerFixture({ relayValue: "stale-v1" });

    // Populate a valid stale bundle on disk first.
    const initial = fixture.runServerTest({ EXPECTED_RELAY_MARKER: "stale-v1" });
    expect(initial.status, `${initial.stdout}\n${initial.stderr}`).toBe(0);

    // Break the Relay context build while the stale dist/index.js remains on disk.
    writeFileSync(fixture.relayMarkerPath, 'export const RELAY_MARKER = "FAIL_BUILD";\n');
    const sentinel = join(fixture.root, "test-executed.sentinel");

    const failed = fixture.runServerTest({
      EXPECTED_RELAY_MARKER: "stale-v1",
      SENTINEL_FILE: sentinel,
    });
    const combinedOutput = `${failed.stdout}\n${failed.stderr}`;
    expect(failed.status).not.toBe(0);
    expect(combinedOutput).toContain(
      "Failed to build Worker packages (@sigo/server, @sigo/relay-worker)",
    );
    expect(combinedOutput).toContain("Simulated relay compile error: FAIL_BUILD");
    expect(existsSync(sentinel)).toBe(false);
  }, 30_000);

  test("configures globalSetup on apps/server and apps/relay vitest configs", async () => {
    const serverConfig = (
      await import(pathToFileURL(join(REPO_ROOT, "apps/server/vitest.config.ts")).href)
    ).default;
    const relayConfig = (
      await import(pathToFileURL(join(REPO_ROOT, "apps/relay/vitest.config.ts")).href)
    ).default;

    expect(serverConfig.test.globalSetup).toEqual(["../../tooling/check/worker-build-server.mjs"]);
    expect(relayConfig.test.globalSetup).toEqual(["../../tooling/check/worker-build-relay.mjs"]);

    const serverSetup = await import(
      pathToFileURL(join(REPO_ROOT, "tooling/check/worker-build-server.mjs")).href
    );
    const relaySetup = await import(
      pathToFileURL(join(REPO_ROOT, "tooling/check/worker-build-relay.mjs")).href
    );
    expect(serverSetup.WORKER_PACKAGES).toEqual([
      "@sigo/server",
      "@sigo/relay-worker",
      "@sigo/explainer-public",
      "@sigo/self-host",
    ]);
    expect(typeof serverSetup.setup).toBe("function");
    expect(relaySetup.WORKER_PACKAGES).toEqual(["@sigo/relay-worker"]);
    expect(typeof relaySetup.setup).toBe("function");
  });

  test("Turbo builds every Worker before Vitest can skip its standalone build", async () => {
    for (const app of ["server", "relay"]) {
      const setup = await import(`./worker-build-${app}.mjs`);
      const config = JSON.parse(readFileSync(join(REPO_ROOT, "apps", app, "turbo.json"), "utf8"));
      for (const worker of setup.WORKER_PACKAGES) {
        const task =
          worker === (app === "server" ? "@sigo/server" : "@sigo/relay-worker")
            ? "build"
            : `${worker}#build`;
        expect(config.tasks.test.dependsOn).toContain(task);
      }
    }
  });
});
