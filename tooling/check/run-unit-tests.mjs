import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { createVitest } from "vitest/node";
import { z } from "zod";

import { unitSuiteProjects } from "./ci-test-suites.mjs";
import { auditDiscoveryParity, auditTestCoverage } from "./test-coverage.mjs";

const cwd = process.cwd();
// Leave CPU capacity for browser, Worker and Git subprocesses.
const concurrency = Math.max(
  1,
  Math.min(process.platform === "darwin" ? 2 : 4, Math.floor(os.availableParallelism() / 2)),
);
const testTaskNames = ["test", "test:tooling", "test:artifacts", "test:browser"];
const runOptions = [`--concurrency=${concurrency}`, "--continue=dependencies-successful"];
const reportSize = 32 * 1024 * 1024;

function readGitPaths(...args) {
  return execFileSync("git", ["ls-files", "-z", ...args], {
    encoding: "utf8",
    maxBuffer: reportSize,
  });
}

function isUnitTest(file) {
  // Playwright's testDir is tooling/tests and its testMatch is *.spec.ts.
  // NSH Desktop TSX component tests under apps/desktop/src/ run via `nsh test`, not Vitest (ADR-0087 section 7).
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) &&
    !/^tooling\/tests\/.+\.spec\.ts$/.test(file) &&
    !/^apps\/desktop\/src\/.+\.test\.tsx?$/.test(file)
  );
}

const packageManifest = z.object({
  name: z.string().min(1),
  scripts: z.record(z.string(), z.string()).optional(),
});
const turboGraph = z.object({
  tasks: z.array(
    z.object({
      task: z.string(),
      taskId: z.string().min(1),
      directory: z.string(),
      command: z.string(),
      dependencies: z.array(z.string()),
      inputs: z.record(z.string(), z.string()),
      environmentVariables: z.object({ passthrough: z.array(z.string()).nullable() }),
    }),
  ),
});

async function collectProjects(directory, options) {
  process.chdir(directory);
  try {
    const vitest = await createVitest({ run: true, ...options });
    try {
      return await Promise.all(
        vitest.projects.map(async (project) => {
          const { testFiles } = await project.globTestFiles();
          return {
            name: project.name,
            browser: project.isBrowserEnabled(),
            directory: project.config.root,
            config: path.relative(cwd, project.viteConfig.configFile),
            files: testFiles.map((file) => path.relative(cwd, file).split(path.sep).join("/")),
          };
        }),
      );
    } finally {
      await vitest.close();
    }
  } finally {
    process.chdir(cwd);
  }
}

async function discoverProjects() {
  const projects = new Map();
  for (const project of await collectProjects(cwd)) {
    const { config, directory } = project;
    if (
      path.resolve(path.dirname(config)) !== directory ||
      !/^vitest(?:\.[a-z-]+)?\.config\.ts$/.test(path.basename(config))
    ) {
      throw new Error(`${config}: expected Vitest to run from its config directory`);
    }
    const rootProject = config === "vitest.config.ts";
    const name = project.browser ? project.name.replace(/ \([^)]+\)$/, "") : project.name;
    if (rootProject && !["tooling", "artifacts"].includes(name)) {
      throw new Error(`${name}: missing root test task`);
    }
    const manifest = rootProject
      ? undefined
      : packageManifest.parse(
          JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8")),
        );
    const browserConfig =
      project.browser && manifest?.scripts?.["test:browser"] ? path.basename(config) : undefined;
    const taskId = rootProject
      ? `//#test:${name}`
      : `${manifest?.name}#${browserConfig ? "test:browser" : "test"}`;
    const command = rootProject
      ? `vitest run --project ${name}`
      : browserConfig
        ? `vitest run --config ${browserConfig}`
        : "vitest run";
    const entry = projects.get(taskId) ?? {
      taskId,
      name,
      names: new Set(),
      directory,
      command,
      browserConfig,
      files: [],
      instances: [],
    };
    entry.names.add(name);
    entry.files.push(...project.files);
    entry.instances.push(project);
    projects.set(taskId, entry);
  }
  return [...projects.values()];
}

async function auditDiscovery(projects, tasks) {
  const tasksById = new Map(tasks.map((task) => [task.taskId, task]));
  const problems = [];
  // Match each command's working directory and project filter. Check browser instances independently.
  for (const project of projects) {
    const task = tasksById.get(project.taskId);
    if (!task || task.command !== project.command) continue;
    if (path.resolve(task.directory) !== project.directory) {
      problems.push(
        `${project.taskId}: expected to run from ${path.relative(cwd, project.directory) || "."}`,
      );
      continue;
    }
    const execution = await collectProjects(
      project.directory,
      project.browserConfig
        ? { config: project.browserConfig }
        : task.task.startsWith("test:")
          ? { project: [project.name] }
          : {},
    );
    problems.push(...auditDiscoveryParity(project.taskId, project.instances, execution));
  }
  return problems;
}

function swiftProfile() {
  const swift = spawnSync("swiftc", ["--version"], { encoding: "utf8" });
  return createHash("sha256")
    .update(JSON.stringify([swift.error?.code, swift.status, swift.stdout, swift.stderr]))
    .digest("hex");
}

function runtimeProfile() {
  const releaseFile = "/etc/os-release";
  const release =
    process.platform === "linux" && existsSync(releaseFile)
      ? readFileSync(releaseFile, "utf8")
          .match(/^(?:ID|VERSION_ID)=.*$/gm)
          ?.join(" ")
      : os.release();
  return [process.platform, process.arch, process.version, release].join("/");
}

const laneByTask = new Map([
  ["@sigo/web#test", "web"],
  ["@sigo/web#test:browser", "browser"],
  ["@sigo/desktop-electron#test", "integration"],
  ["@sigo/dev#test", "integration"],
  ["@sigo/server#test", "integration"],
  ["@sigo/relay-worker#test", "integration"],
  ["@sigo/self-host#test", "integration"],
  ["@sigo/turbo-cache#test", "integration"],
  ["//#test:artifacts", "integration"],
  ["@sigo/secure-channel#test", "browser"],
  ["@sigo/terminal-renderer#test", "browser"],
  ["@sigo/terminal-view#test", "browser"],
  ["@sigo/terminal-vt#test", "browser"],
]);

const ordinaryForbiddenDependencies = new Set(["@sigo/terminal-renderer#build"]);

function unitLane(task) {
  return laneByTask.get(task.taskId) ?? "ordinary";
}

export function auditOrdinaryLaneDependencies(tasks) {
  const tasksById = new Map(tasks.map((task) => [task.taskId, task]));
  const problems = [];
  for (const task of tasks) {
    if (!testTaskNames.includes(task.task) || unitLane(task) !== "ordinary") continue;
    if (!task.command || task.command === "<NONEXISTENT>") continue;
    const seen = new Set(task.dependencies);
    for (const dependency of seen) {
      if (ordinaryForbiddenDependencies.has(dependency)) {
        problems.push(
          `${task.taskId}: ordinary lane runs without Rust; assign a non-ordinary lane because it depends on ${dependency}`,
        );
        break;
      }
      for (const next of tasksById.get(dependency)?.dependencies ?? []) seen.add(next);
    }
  }
  return problems;
}

async function auditUnitProjects(testTasks, allTasks) {
  const files = [...new Set(readGitPaths("--cached", "--others", "--exclude-standard").split("\0"))]
    .filter((file) => isUnitTest(file) && existsSync(file))
    .sort();
  const { SIGO_PERF, SIGO_RENDERER_NO_GPU } = process.env;
  // Check the active invocation and the superset that includes the opt-in renderer suites.
  const activeProjects = await discoverProjects();
  const problems = await auditDiscovery(activeProjects, testTasks);
  for (const [lane, key] of [
    ["web", "test-web"],
    ["browser", "test-browser"],
  ]) {
    const laneProjects = activeProjects
      .filter((project) => unitLane(project) === lane)
      .flatMap(({ names }) => Array.from(names));
    const expected = unitSuiteProjects[key];
    if (
      !new Set(laneProjects).isSubsetOf(new Set(expected)) ||
      laneProjects.length !== expected.length
    ) {
      problems.push(
        `${key}: runner projects [${expected.join(", ")}] do not match lane [${laneProjects.join(", ")}]`,
      );
    }
  }
  for (const project of activeProjects) {
    if (project.instances.some(({ browser }) => browser) && unitLane(project) !== "browser") {
      problems.push(`${project.name}: real browser tests require the browser lane`);
    }
  }
  let projects = activeProjects;
  if (SIGO_PERF !== "1" || SIGO_RENDERER_NO_GPU === "1") {
    process.env.SIGO_PERF = "1";
    delete process.env.SIGO_RENDERER_NO_GPU;
    try {
      projects = await discoverProjects();
      problems.push(...(await auditDiscovery(projects, testTasks)));
    } finally {
      if (SIGO_PERF === undefined) delete process.env.SIGO_PERF;
      else process.env.SIGO_PERF = SIGO_PERF;
      if (SIGO_RENDERER_NO_GPU !== undefined)
        process.env.SIGO_RENDERER_NO_GPU = SIGO_RENDERER_NO_GPU;
    }
  }
  problems.push(...auditOrdinaryLaneDependencies(allTasks));
  problems.push(...auditTestCoverage({ files, projects, tasks: testTasks }));
  if (problems.length > 0) {
    throw new Error(`Turbo test coverage failed:\n${problems.join("\n")}`);
  }
  console.log(`Turbo test coverage: ${projects.length} tasks, ${files.length} unit files.`);
}

async function main(args) {
  const lane = args.find((argument) => argument.startsWith("--lane="))?.slice(7);
  const flags = args.filter((argument) => !argument.startsWith("--lane="));
  if (
    (lane && flags.includes("--coverage-only")) ||
    args.length - flags.length > 1 ||
    flags.length > 1 ||
    (flags.length === 1 && !["--force", "--coverage-only"].includes(flags[0])) ||
    (lane !== undefined && !["ordinary", "integration", "browser"].includes(lane))
  ) {
    throw new Error(
      "Usage: pnpm test:unit:run [--force | --coverage-only] [--lane=ordinary|integration|browser]",
    );
  }
  const env = {
    ...process.env,
    VITE_SIGO_TEST_HOOKS: "1",
    VITEST_MAX_WORKERS: process.env.VITEST_MAX_WORKERS || "2",
    SIGO_TEST_SWIFT: swiftProfile(),
    SIGO_TEST_RUNTIME: runtimeProfile(),
    // The docs tests observe Git index membership even when the worktree bytes match.
    SIGO_TRACKED_TEST_PATHS: createHash("sha256").update(readGitPaths("--cached")).digest("hex"),
  };
  const graph = turboGraph.parse(
    JSON.parse(
      execFileSync("turbo", ["run", ...testTaskNames, ...runOptions, "--dry=json"], {
        encoding: "utf8",
        env,
        maxBuffer: reportSize,
      }),
    ),
  );
  const testTasks = graph.tasks.filter(({ task }) => testTaskNames.includes(task));
  if (!lane) await auditUnitProjects(testTasks, graph.tasks);
  if (flags.includes("--coverage-only")) return 0;
  const selected = lane ? testTasks.filter((task) => unitLane(task) === lane) : testTasks;
  const taskIds = selected
    .filter(({ command }) => command && command !== "<NONEXISTENT>")
    .map(({ taskId }) => taskId);
  if (taskIds.length === 0) throw new Error(`No executable tests for lane ${lane}`);

  const passthrough = selected.flatMap(
    ({ environmentVariables }) => environmentVariables.passthrough ?? [],
  );
  // Web build keys also hash dotenv inputs, including in the builds that run before this entry point.
  const hasWebEnvOverride = [
    ".env",
    ".env.local",
    ".env.production",
    ".env.production.local",
    ".env.test",
    ".env.test.local",
  ].some((file) => existsSync(path.join("apps/web", file)));
  const cacheArgs = unitTestCacheArgs({ env, passthrough, hasWebEnvOverride, args: flags });
  const result = spawnSync("turbo", ["run", ...taskIds, ...runOptions, ...cacheArgs], {
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export function unitTestCacheArgs({ env, passthrough, hasWebEnvOverride = false, args = [] }) {
  // External tools, wall-clock baselines and evidence writes require actual execution.
  const externalTools = ["SIGO_PERF", "GHOSTTY_SRC", "ZIG", "WASM_BINDGEN"];
  // The dry run reports resolved pass-through entries as NAME=hash.
  const variables = [...externalTools, ...passthrough.map((entry) => entry.split("=")[0])];
  const customRuntime = variables.some((name) => Boolean(env[name]));
  return customRuntime || hasWebEnvOverride ? ["--cache=local:,remote:"] : args;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
