// `pnpm release:local`: builds, checks and deploys the Official Service and Web from this Mac, without CI
// (ADR-0138). SKILL.md explains when to use it. `tooling/release` of the released commit does the deployment.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { acquirePidLock } from "../../../../tooling/check/pid-lock.mjs";
import {
  cleanEnvironment,
  duration,
  readOutput,
  releaseId,
  runUninterrupted,
  withChains,
} from "./run.mjs";

const ROOT = resolve(import.meta.dirname, "../../../..");
/** The checkout that owns `.worktrees`, also when this runs in a linked worktree. */
const PRIMARY = dirname(
  execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim(),
);
// The tests build with test hooks into the same `dist` folders, so what ships has a worktree of its own.
const BUILD = join(PRIMARY, ".worktrees/release-local-build");
const CHECKS = join(PRIMARY, ".worktrees/release-local-checks");
const LOGS = join(PRIMARY, ".scratch/release-local");
const ARCHIVE = join(LOGS, "official-service.tar.gz");
const CLI = "tooling/release/src/cli.ts";

const KEYCHAIN_SERVICE = "sigo-release";
const RELAY_TASKS = ["@sigo/relay-worker#test", "@sigo/terminal-engine#test", "//#test:artifacts"];
/** Part of the cache key of tests whose result depends on the machine, as in `run-unit-tests.mjs`. */
const RUNTIME = [process.platform, process.arch, process.version, release()].join("/");
const SHA = /^[0-9a-f]{40}$/;

const environment = cleanEnvironment(process.env);

function step(message) {
  console.log(`\n==> ${message}`);
}

function read(command, args, cwd = PRIMARY) {
  return execFileSync(command, args, {
    cwd,
    env: environment,
    encoding: "utf8",
    maxBuffer: 1024 ** 3,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

const succeeds = (command, args) =>
  spawnSync(command, args, { cwd: PRIMARY, env: environment, stdio: "ignore" }).status === 0;

// ---- Credentials ---------------------------------------------------------------------------------

const CREDENTIALS = ["account-id", "read", "staging", "production"];

const keychainItem = (name) => ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", name];

/** Looks only whether the items exist, which asks nobody for permission. */
function requireCredentials(names) {
  const missing = names.filter((name) => !succeeds("security", keychainItem(name)));
  if (missing.length === 0) return;
  throw new Error(
    `The Cloudflare credentials of a release are not in the keychain: ${missing.join(", ")}. Add each one yourself in a terminal. The command asks for the value:\n${missing
      .map(
        (name) => `  security add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${name} -T '' -w`,
      )
      .join("\n")}`,
  );
}

function credential(name) {
  const { status, stdout } = spawnSync("security", [...keychainItem(name), "-w"], {
    encoding: "utf8",
  });
  if (status !== 0) throw new Error(`The keychain did not give the ${name} credential.`);
  return stdout.trim();
}

/** The environment of a release command. It alone gets credentials, and only those it needs. */
function releaseEnvironment(run, env) {
  const readToken = credential("read");
  return {
    ...environment,
    // Wrangler asks before it applies migrations unless it runs unattended.
    CI: "1",
    SIGO_LOCAL_RELEASE: run,
    CLOUDFLARE_ACCOUNT_ID: credential("account-id"),
    CLOUDFLARE_RELEASE_READ_TOKEN: readToken,
    CLOUDFLARE_API_TOKEN: env ? credential(env) : readToken,
  };
}

// ---- Source --------------------------------------------------------------------------------------

function fetchMain() {
  read("git", ["fetch", "--quiet", "origin", "main", "+refs/tags/desktop-v*:refs/tags/desktop-v*"]);
}

function chooseCommit(wanted, mustBeOnMain) {
  if (wanted !== undefined && !SHA.test(wanted))
    throw new Error("--sha needs the full 40-character commit SHA.");
  const sha = wanted ?? read("git", ["rev-parse", "origin/main"]);
  if (mustBeOnMain && !succeeds("git", ["merge-base", "--is-ancestor", sha, "origin/main"]))
    throw new Error(`${sha} is not on origin/main. Push it first.`);
  return sha;
}

/** Puts a worktree of this command at `sha`. Nobody else works there, so what is left over goes. */
function checkOut(path, sha) {
  if (!existsSync(path)) {
    read("git", ["worktree", "add", "--detach", path, sha]);
    return;
  }
  read("git", ["checkout", "--quiet", "--force", "--detach", sha], path);
  read("git", ["clean", "--quiet", "-fd"], path);
}

// ---- Plan ----------------------------------------------------------------------------------------

/** Runs a script of the released commit and returns a value that it wrote for GitHub. */
function planStep(script, name, env) {
  const directory = mkdtempSync(join(tmpdir(), "sigo-release-local-"));
  const output = join(directory, "output");
  try {
    writeFileSync(output, "");
    const { status, stderr } = spawnSync(process.execPath, [script], {
      cwd: BUILD,
      env: { ...environment, ...env, GITHUB_OUTPUT: output },
      encoding: "utf8",
    });
    if (status !== 0) throw new Error(stderr.trim() || `${script} failed.`);
    return readOutput(readFileSync(output, "utf8"), name);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Compares production with `sha`. Returns null when production has everything already. */
function planRelease({ sha, scope, run }) {
  const baseline = spawnSync(process.execPath, [CLI, "baseline", "--env", "production"], {
    cwd: BUILD,
    env: releaseEnvironment(run),
    encoding: "utf8",
  });
  if (baseline.status !== 0) throw new Error(baseline.stderr.trim());
  const env = {
    RELEASE_BASELINE: baseline.stdout.trim(),
    RELEASE_SHA: sha,
    RELEASE_SCOPE: scope,
    SKIP_RELEASED: "true",
  };
  const units = planStep("tooling/check/official-release-units.mjs", "units", env);
  if (units === "") return null;
  const plan = planStep("tooling/check/plan-official-release.mjs", "plan", {
    ...env,
    RELEASE_UNITS: units,
  });
  return { units: units.split(","), plan, live: JSON.parse(env.RELEASE_BASELINE).shas };
}

/** The commits and the migrations that reach production, so that a person can still say no. */
function describePlan({ units, live }, sha) {
  console.log(`Releasing: ${units.join(", ")}`);
  const from = live?.[units[0]];
  if (!from) return;
  const commits = read("git", ["log", "--oneline", "--no-merges", `${from}..${sha}`]).split("\n");
  console.log(`${commits.length} commit(s) since ${from.slice(0, 9)}:`);
  for (const line of commits.slice(0, 20)) console.log(`  ${line}`);
  if (commits.length > 20) console.log(`  and ${commits.length - 20} more`);
  if (!units.includes("service")) return;
  const range = `${live.service}..${sha}`;
  const migrations = read("git", ["diff", "--name-only", range, "--", "apps/server/migrations"]);
  const names = migrations.split("\n").filter((file) => file.endsWith(".sql"));
  console.log(
    names.length === 0
      ? "No database migrations."
      : `Database migrations, which a rollback does not undo:\n${names.map((name) => `  ${name}`).join("\n")}`,
  );
}

// ---- Build and checks ----------------------------------------------------------------------------

const pnpm = (...args) => ({ command: ["pnpm", ...args] });
const install = pnpm("install", "--frozen-lockfile");

/** Wrangler and tsdown keep files of an older build, and the archive takes the whole folder. */
function removeOldBuild() {
  for (const zone of ["apps", "contexts", "packages", "tooling"]) {
    for (const name of readdirSync(join(BUILD, zone)))
      rmSync(join(BUILD, zone, name, "dist"), { recursive: true, force: true });
  }
}

function buildChain(sha, androidKey) {
  return {
    name: "Build",
    log: join(LOGS, "build.log"),
    cwd: BUILD,
    steps: [
      install,
      {
        // As on GitHub, nothing is read from a cache that other builds wrote.
        command: [
          "pnpm",
          "exec",
          "turbo",
          "run",
          "build",
          "--cache=local:w",
          ...["web", "server", "relay-worker"].map((name) => `--filter=@sigo/${name}...`),
        ],
        env: {
          VITE_SIGO_OFFICIAL_RELEASE: "1",
          VITE_SIGO_ANDROID_APP_SIGNING_SHA256: androidKey,
          SIGO_RELEASE_SHA: sha,
        },
      },
    ],
  };
}

/** What has to exist before the checks run side by side: two Turbo runs must not build the same package. */
function checksPreparation() {
  return {
    name: "Prepare checks",
    log: join(LOGS, "prepare-checks.log"),
    cwd: CHECKS,
    steps: [
      install,
      pnpm("proto:gen"),
      {
        command: [
          "pnpm",
          "exec",
          "turbo",
          "run",
          "build",
          "build:wasm",
          "build:desktop",
          ...["web", "server", "relay-worker", "self-host", "turbo-cache", "explainer-public"].map(
            (name) => `--filter=@sigo/${name}...`,
          ),
        ],
        env: { VITE_SIGO_TEST_HOOKS: "1" },
      },
    ],
  };
}

const check = (name, log, args, env = {}) => ({
  name,
  log: join(LOGS, `${log}.log`),
  cwd: CHECKS,
  steps: [{ ...pnpm(...args), env }],
});

function checkChains() {
  return [
    check("Types", "types", ["types:check"]),
    check("Sync contract", "sync-contract", ["check:sync-contract", "--check"]),
    check("Web tests", "web", ["exec", "turbo", "run", "test", "--filter=@sigo/web"], {
      VITE_SIGO_TEST_HOOKS: "1",
      VITEST_MAX_WORKERS: "3",
    }),
    // One run, not shards: Turbo gives every shard builds of its own, which would meet in one folder.
    check("Service tests", "server", ["test:unit:run", "--lane=server"], {
      VITEST_MAX_WORKERS: "5",
    }),
    // What ships and nothing else: the self-host bundle and the development tools have tests of their own in CI.
    check("Relay and artifacts", "relay", ["exec", "turbo", "run", ...RELAY_TASKS], {
      VITE_SIGO_TEST_HOOKS: "1",
      VITEST_MAX_WORKERS: "2",
      SIGO_TEST_RUNTIME: RUNTIME,
    }),
  ];
}

async function buildAndCheck(sha) {
  // Public: the fingerprint that lets the Android app open links of sigo.sh. Empty while GitHub has none,
  // as in the build of the Release workflow.
  const variables = JSON.parse(read("gh", ["variable", "list", "--json", "name,value"]));
  const androidKey =
    variables.find(({ name }) => name === "SIGO_ANDROID_APP_SIGNING_SHA256")?.value ?? "";
  removeOldBuild();
  const started = Date.now();
  step("Building, and checking beside it");
  console.log(`Logs: ${LOGS}`);
  await withChains({ env: environment }, async (runChains) => {
    const checks = async () => {
      await runChains([checksPreparation()]);
      await runChains(checkChains());
    };
    const results = await Promise.allSettled([runChains([buildChain(sha, androidKey)]), checks()]);
    const failed = results.find(({ status }) => status === "rejected");
    if (failed) throw failed.reason;
  });
  console.log(`  ${"Together".padEnd(20)}${duration(Date.now() - started)}`);
}

function pack(sha, run) {
  const env = { ...environment, SIGO_LOCAL_RELEASE: run };
  const cli = (...args) =>
    execFileSync(process.execPath, [CLI, ...args], { cwd: BUILD, env, encoding: "utf8" }).trim();
  const archive = ["--archive", ARCHIVE, "--sha", sha];
  const { digest } = JSON.parse(cli("pack-artifact", "--workspace", BUILD, ...archive));
  console.log(cli("verify-artifact", ...archive, "--digest", digest, "--build-attempt", "1"));
  return digest;
}

// ---- Release -------------------------------------------------------------------------------------

function authorize({ plan, digest, run }) {
  const args = ["authorize", "--artifact-id", run, "--digest", digest, "--build-attempt", "1"];
  return execFileSync(process.execPath, [CLI, ...args], {
    cwd: BUILD,
    env: { ...environment, SIGO_LOCAL_RELEASE: run, RELEASE_PLAN: plan },
    encoding: "utf8",
  }).trim();
}

/** Deploys to one environment. Returns the proof of a staging release that production asks for. */
async function deploy(env, { sha, run, digest, authorization, staged }) {
  step(`Deploying to ${env}`);
  const output = join(LOGS, `${env}.output`);
  writeFileSync(output, "");
  const args = [
    "deploy",
    "--env",
    env,
    "--sha",
    sha,
    "--release",
    run,
    "--archive",
    ARCHIVE,
    "--digest",
    digest,
    "--artifact-id",
    run,
    "--build-attempt",
    "1",
    "--authorization",
    authorization,
    ...(staged ? ["--staged", staged] : []),
  ];
  await runUninterrupted([process.execPath, CLI, ...args], {
    cwd: BUILD,
    env: { ...releaseEnvironment(run, env), GITHUB_OUTPUT: output },
  });
  return env === "staging" ? readOutput(readFileSync(output, "utf8"), "staged") : undefined;
}

function reportStatus() {
  const hasToken = ["account-id", "read"].every((name) => succeeds("security", keychainItem(name)));
  const env = hasToken ? releaseEnvironment(releaseId(new Date())) : environment;
  execFileSync(process.execPath, [join(ROOT, CLI), "status"], { cwd: ROOT, env, stdio: "inherit" });
}

async function releaseCommit({ sha, scope, run, stagingOnly }) {
  const planned = planRelease({ sha, scope, run });
  if (!planned) {
    console.log("There is nothing to release. Production has this commit or a later one.");
    return;
  }
  describePlan(planned, sha);
  await buildAndCheck(sha);

  step("Packing the release");
  const digest = pack(sha, run);
  // The checks take minutes, in which GitHub may have released.
  const current = planRelease({ sha, scope, run });
  if (!current) {
    console.log("Another release put this commit or a later one in production meanwhile.");
    return;
  }
  const authorization = authorize({ plan: current.plan, digest, run });
  const options = { sha, run, digest, authorization };
  const staged = await deploy("staging", options);
  if (!stagingOnly) await deploy("production", { ...options, staged });
  step(stagingOnly ? "Released to staging only" : "Released");
  reportStatus();
}

// ---- Command -------------------------------------------------------------------------------------

function readOptions() {
  const { values } = parseArgs({
    options: {
      scope: { type: "string", default: "all" },
      sha: { type: "string" },
      "check-only": { type: "boolean", default: false },
      "staging-only": { type: "boolean", default: false },
      status: { type: "boolean", default: false },
      rollback: { type: "string" },
    },
  });
  if (!["all", "service", "web"].includes(values.scope))
    throw new Error("--scope is all, service or web.");
  if (values.rollback !== undefined && !["staging", "production"].includes(values.rollback))
    throw new Error("--rollback is staging or production.");
  return values;
}

async function main() {
  const options = readOptions();
  if (process.platform !== "darwin") throw new Error("pnpm release:local runs on a Mac only.");
  if (options.status) {
    reportStatus();
    return;
  }
  const run = releaseId(new Date());
  if (options.rollback) {
    requireCredentials(["account-id", "read", options.rollback]);
    step(`Rolling ${options.rollback} back`);
    await runUninterrupted([process.execPath, CLI, "rollback", "--env", options.rollback], {
      cwd: ROOT,
      env: releaseEnvironment(run, options.rollback),
    });
    reportStatus();
    return;
  }

  const checkOnly = options["check-only"];
  const stagingOnly = options["staging-only"];
  if (!checkOnly)
    requireCredentials(CREDENTIALS.filter((name) => !stagingOnly || name !== "production"));
  mkdirSync(LOGS, { recursive: true });
  const unlock = acquirePidLock(join(LOGS, "lock"), {
    log: (pid) => console.log(`Waiting for another pnpm release:local (process ${pid}).`),
  });
  // Sleep would stop a deployment halfway.
  spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" }).unref();
  try {
    fetchMain();
    const sha = chooseCommit(options.sha, !checkOnly);
    step(
      `${checkOnly ? "Checking" : "Releasing"} ${read("git", ["log", "-1", "--format=%h %s", sha])}`,
    );
    for (const path of [BUILD, CHECKS]) checkOut(path, sha);
    if (!checkOnly) {
      // The release command of the commit plans the release, so its packages come first.
      read("pnpm", ["install", "--frozen-lockfile"], BUILD);
      await releaseCommit({ sha, scope: options.scope, run, stagingOnly });
      return;
    }
    await buildAndCheck(sha);
    step("Packing the release");
    pack(sha, run);
    console.log("\nEverything passed. Nothing was deployed.");
  } finally {
    unlock();
  }
}

try {
  await main();
} catch (error) {
  console.error(`\n${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
