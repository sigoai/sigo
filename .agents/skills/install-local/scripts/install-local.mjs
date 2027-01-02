// `pnpm install:local`: builds Sigo Desktop and the `sigo` runtime from this checkout and puts them in
// the place of the installed ones, at the installed version. SKILL.md explains when to use it.
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, homedir, setPriority, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import {
  databasesIn,
  localVersion,
  lockRuntimeStore,
  readRuntimeLink,
  replacePath,
  restoreState,
  signingIdentity,
  snapshotState,
} from "./transaction.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const TARGET = "aarch64-apple-darwin";
const TARGET_DIR = join(REPO_ROOT, "target/install-local");
const OUT_DIR = join(REPO_ROOT, ".scratch/install-local");

const APP = "/Applications/Sigo.app";
const APP_ID = "sh.sigo.desktop";
const STATE_DIR = join(homedir(), ".sigo-host");
const RUNTIME_STORE = join(STATE_DIR, "runtime");
/** Speaks the protocol of the installed Host daemon, which the `sigo` of a build may not. */
const INSTALLED_SIGO = join(RUNTIME_STORE, "current/sigo");
const BACKUP_DIR = join(homedir(), ".sigo-local");
const RELEASE_BACKUP = join(BACKUP_DIR, "release");
const PREVIOUS_STATE = join(BACKUP_DIR, "previous-state");
/** The Info.plist key that tells a local build from a release. */
const LOCAL_BUILD_KEY = "SigoLocalBuild";

const BUILD_PRIORITY = 15;
const QUIT_TIMEOUT_MS = 15_000;
const SERVING_TIMEOUT_MS = 30_000;

// A development shell can name another state directory, core or Service. This command is only about
// the installed Sigo, and the builds must not see a signing credential (ADR-0106).
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(SIGO|HC|CSC|APPLE)_/.test(name)),
);

function step(message) {
  console.log(`\n==> ${message}`);
}

function run(command, args, { env = {} } = {}) {
  const { error, status } = spawnSync(command, args, {
    cwd: REPO_ROOT,
    env: { ...environment, ...env },
    stdio: "inherit",
  });
  if (error) throw error;
  if (status !== 0) throw new Error(`${command} ${args[0]} failed (exit ${status}).`);
}

function read(command, args) {
  return execFileSync(command, args, { cwd: REPO_ROOT, env: environment, encoding: "utf8" }).trim();
}

function plistValue(app, key) {
  const { status, stdout } = spawnSync(
    "/usr/libexec/PlistBuddy",
    ["-c", `Print :${key}`, join(app, "Contents/Info.plist")],
    { encoding: "utf8" },
  );
  return status === 0 ? stdout.trim() : undefined;
}

const installedVersion = () => plistValue(APP, "CFBundleShortVersionString") ?? "";
const installedLocalBuild = () => plistValue(APP, LOCAL_BUILD_KEY);

function signingTeam(app) {
  const { stderr } = spawnSync("codesign", ["--display", "--verbose=2", app], { encoding: "utf8" });
  const team = /^TeamIdentifier=(\w{10})$/m.exec(stderr)?.[1];
  if (!team) throw new Error(`${app} is not signed by a team, so a local build cannot match it.`);
  return team;
}

/** What is built: the commit, and whether the checkout differs from it. */
function describeCheckout() {
  const commit = read("git", ["rev-parse", "--short=9", "HEAD"]);
  return read("git", ["status", "--porcelain"]) ? `${commit}+changes` : commit;
}

/** Builds and signs the app. Returns the app and the `sigo` inside it, which is signed with it. */
function build(version) {
  const identity = signingIdentity(
    read("security", ["find-identity", "-v", "-p", "codesigning"]),
    signingTeam(APP),
  );
  // Public keys. With them the local build finds and verifies the next release, as the installed one does.
  const runtimeKey = read("gh", ["variable", "get", "SIGO_RUNTIME_PUBLIC_KEY"]);
  const desktopKey = read("gh", ["variable", "get", "SIGO_DESKTOP_UPDATE_PUBLIC_KEY"]);
  if (!runtimeKey || !desktopKey) throw new Error("The public release keys are missing on GitHub.");

  // The person and other agents use this Mac during the build. Child processes inherit the priority.
  setPriority(BUILD_PRIORITY);
  const source = describeCheckout();
  // The release profiles without the whole-program optimization that makes them slow to build. NSH
  // builds Desktop with a profile of its own, `runner`.
  const cargo = {
    CARGO_TARGET_DIR: TARGET_DIR,
    CARGO_BUILD_JOBS: String(Math.max(1, Math.floor(availableParallelism() / 2))),
  };
  for (const profile of ["RELEASE", "RUNNER"]) {
    cargo[`CARGO_PROFILE_${profile}_LTO`] = "off";
    cargo[`CARGO_PROFILE_${profile}_CODEGEN_UNITS`] = "16";
    cargo[`CARGO_PROFILE_${profile}_INCREMENTAL`] = "true";
  }

  step(`Building sigo ${version} from ${source}`);
  run("pnpm", ["install", "--frozen-lockfile"]);
  run("cargo", ["build", "--release", "--locked", "--target", TARGET, "-p", "sigo"], {
    env: { ...cargo, SIGO_RUNTIME_RELEASE_VERSION: version, SIGO_RUNTIME_PUBLIC_KEY: runtimeKey },
  });

  step("Building Sigo.app");
  // Turbo restores the current bundle but keeps files of an older one.
  rmSync(join(REPO_ROOT, "apps/web/dist-desktop"), { recursive: true, force: true });
  const shared = ["--version", version, "--out", OUT_DIR, "--mode", "release", "--signed", "true"];
  run(
    "bash",
    [
      "apps/desktop/scripts/build-nsh-mac.sh",
      ...shared,
      "--daemon",
      join(TARGET_DIR, TARGET, "release/sigo"),
    ],
    { env: { ...cargo, SIGO_DESKTOP_UPDATE_PUBLIC_KEY: desktopKey } },
  );
  const app = join(OUT_DIR, "Sigo.app");
  run("/usr/libexec/PlistBuddy", [
    "-c",
    `Add :${LOCAL_BUILD_KEY} string ${source}`,
    join(app, "Contents/Info.plist"),
  ]);

  step("Signing for this Mac");
  run("bash", [
    "apps/desktop/scripts/sign-nsh-mac.sh",
    ...shared,
    "--sign-identity",
    identity,
    "--notarize",
    "false",
  ]);
  return { app, sigo: join(app, "Contents/Resources/host-daemon/sigo") };
}

function sigoJson(sigo, args) {
  const { status, stdout } = spawnSync(sigo, [...args, "--json"], {
    env: environment,
    encoding: "utf8",
    timeout: 20_000,
  });
  if (status !== 0) return undefined;
  return JSON.parse(stdout.trim().split("\n").at(-1));
}

/** The PID of the service, once the same process also answers. */
function servingPid(sigo) {
  const service = sigoJson(sigo, ["daemon", "status"]);
  const status = sigoJson(sigo, ["status"]);
  return service?.pid && service.pid === status?.holder?.pid ? service.pid : undefined;
}

async function waitFor(check, timeoutMs, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await sleep(intervalMs);
  }
  return false;
}

/** Runs the migrations of `sigo` on a copy, so that a build that cannot read the data stops here. */
function rehearse(sigo, snapshot) {
  const root = mkdtempSync(join(tmpdir(), "sigo-rehearsal-"));
  try {
    const copy = join(root, "state");
    cpSync(snapshot, copy, { recursive: true });
    const { status, stderr } = spawnSync(sigo, ["--internal-rehearse-migrations", copy], {
      env: environment,
      encoding: "utf8",
    });
    return status === 0 ? undefined : stderr.trim() || `exit ${status}`;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** `undefined` when the daemon runs but does not say, as releases before this command do not. */
function botActivity() {
  const { state } = sigoJson(INSTALLED_SIGO, ["daemon", "status"]) ?? {};
  if (state !== undefined && state !== "running") return "idle";
  return sigoJson(INSTALLED_SIGO, ["status"])?.activity;
}

function requireKnownActivity(interruptsBots) {
  if (interruptsBots || botActivity() !== undefined) return;
  throw new Error(
    "The installed Host daemon does not say whether a Bot is working, and restarting it ends a running Bot turn. Check that no Bot is working, then add --interrupt-bots.",
  );
}

async function waitForIdleBots(interruptsBots) {
  requireKnownActivity(interruptsBots);
  if (interruptsBots || botActivity() === "idle") return;
  step("A Bot is working. Waiting until it is done (Ctrl-C leaves everything as it is)");
  await waitFor(() => botActivity() === "idle", Number.POSITIVE_INFINITY, 2_000);
}

const isDesktopRunning = () =>
  spawnSync("pgrep", ["-f", `^${APP}/Contents/MacOS/Sigo`]).status === 0;

async function quitDesktop() {
  if (!isDesktopRunning()) return;
  // NSH answers every quit request with "cancel" and then ends the process itself, so osascript reports
  // "User canceled (-128)" for a normal quit. Only the process tells whether Sigo quit.
  const request = spawnSync("osascript", ["-e", `tell application id "${APP_ID}" to quit`], {
    encoding: "utf8",
  });
  if (!(await waitFor(() => !isDesktopRunning(), QUIT_TIMEOUT_MS))) {
    const reason = request.error?.message ?? request.stderr.trim();
    throw new Error(
      `Sigo did not quit. Quit it yourself, then run this again.${reason ? `\n${reason}` : ""}`,
    );
  }
}

/** Keeps the release that a local build replaces, for `--restore`. */
function keepRelease(version) {
  const pending = `${RELEASE_BACKUP}.pending`;
  rmSync(pending, { recursive: true, force: true });
  mkdirSync(pending, { recursive: true, mode: 0o700 });
  cpSync(APP, join(pending, "Sigo.app"), { recursive: true, verbatimSymlinks: true });
  cpSync(INSTALLED_SIGO, join(pending, "sigo"));
  cpSync(PREVIOUS_STATE, join(pending, "state"), { recursive: true });
  writeFileSync(join(pending, "version"), version);
  rmSync(RELEASE_BACKUP, { recursive: true, force: true });
  renameSync(pending, RELEASE_BACKUP);
}

/**
 * Puts `app` and `sigo` in the place of the installed ones and restarts the Host daemon. When the new
 * one does not serve, everything goes back. `restoredState` also replaces the databases.
 */
async function install({ app, sigo, version, interruptsBots, restoredState }) {
  // The binary inside the build asks and controls the service, so a broken installed one does not matter.
  const serviceState = sigoJson(sigo, ["daemon", "status"])?.state;
  if (!serviceState) throw new Error("Could not read the state of the Host daemon service.");
  const isOff = ["turned_off", "not_installed", "blocked"].includes(serviceState);
  await waitForIdleBots(interruptsBots);

  step("Replacing the installed Sigo");
  await quitDesktop();
  // Quitting can install an update that was waiting.
  localVersion(installedVersion(), readRuntimeLink(RUNTIME_STORE));
  if (installedVersion() !== version) {
    throw new Error(`Sigo updated itself to ${installedVersion()}. Run this again.`);
  }

  // Bots may have worked since the rehearsal, and a failure below must not cost their work.
  await snapshotState(STATE_DIR, PREVIOUS_STATE);
  if (!installedLocalBuild()) keepRelease(version);

  const putBack = (snapshot) => {
    const time = new Date().toISOString().replaceAll(":", "-");
    const aside = join(BACKUP_DIR, `replaced-state-${time}`);
    sigoJson(sigo, ["daemon", "stop"]);
    restoreState(snapshot, STATE_DIR, aside);
    console.log(`The databases that were replaced are in ${aside}`);
  };
  // Asks with the `sigo` of the daemon that has to serve: another one may not speak its protocol.
  const serves = async (asker, action) => {
    const replacedPid = sigoJson(asker, ["daemon", "status"])?.pid;
    sigoJson(asker, ["daemon", action]);
    return await waitFor(() => {
      const pid = servingPid(asker);
      return pid !== undefined && pid !== replacedPid;
    }, SERVING_TIMEOUT_MS);
  };

  const unlock = lockRuntimeStore(RUNTIME_STORE);
  const replaced = [];
  try {
    replaced.push(replacePath(app, APP));
    replaced.push(replacePath(sigo, join(RUNTIME_STORE, "versions", version, "sigo")));
    if (restoredState) putBack(restoredState);
    if (!isOff && !(await serves(sigo, restoredState ? "start" : "restart"))) {
      throw new Error("The new Host daemon did not start. See `sigo daemon logs`.");
    }
  } catch (error) {
    step("Going back to the Sigo that was installed");
    for (const change of replaced.toReversed()) change.undo();
    if (!isOff && replaced.length > 1) {
      const isBack = !restoredState && (await serves(INSTALLED_SIGO, "restart"));
      if (!isBack) {
        putBack(PREVIOUS_STATE);
        if (!(await serves(INSTALLED_SIGO, "start"))) {
          console.error("The previous Host daemon does not serve either. Run `sigo doctor`.");
        }
      }
    }
    unlock();
    spawnSync("open", [APP]);
    throw error;
  }
  for (const change of replaced) change.commit();
  unlock();
  run("open", [APP]);
  if (isOff) console.log("The Host daemon stays turned off, as it was.");
}

async function restoreRelease({ withData, interruptsBots }) {
  if (!existsSync(join(RELEASE_BACKUP, "version")))
    throw new Error("There is no release to restore.");
  const version = readFileSync(join(RELEASE_BACKUP, "version"), "utf8");
  if (!installedLocalBuild() || installedVersion() !== version) {
    throw new Error(
      `The installed Sigo is not a local build of ${version}, so there is nothing to restore.`,
    );
  }
  const sigo = join(RELEASE_BACKUP, "sigo");
  await snapshotState(STATE_DIR, PREVIOUS_STATE);
  const problem = withData ? undefined : rehearse(sigo, PREVIOUS_STATE);
  if (problem) {
    throw new Error(
      `Sigo ${version} cannot read the data that the local build wrote: ${problem}\nTo also return the data to how it was before the first local build, run: pnpm install:local --restore --with-data`,
    );
  }
  await install({
    app: join(RELEASE_BACKUP, "Sigo.app"),
    sigo,
    version,
    interruptsBots,
    restoredState: withData ? join(RELEASE_BACKUP, "state") : undefined,
  });
  console.log(`\nSigo ${version} is the release again.`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      "build-only": { type: "boolean", default: false },
      restore: { type: "boolean", default: false },
      "with-data": { type: "boolean", default: false },
      "interrupt-bots": { type: "boolean", default: false },
      status: { type: "boolean", default: false },
    },
  });
  if (values["with-data"] && !values.restore) throw new Error("--with-data belongs to --restore.");
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("Sigo Desktop runs on Apple Silicon Macs only.");
  }
  if (!existsSync(APP)) throw new Error(`Install a release of Sigo first: ${APP} is missing.`);

  if (values.status) {
    const local = installedLocalBuild();
    console.log(`Sigo ${installedVersion()}: ${local ? `local build of ${local}` : "release"}`);
    return;
  }
  const interruptsBots = values["interrupt-bots"];
  if (values.restore) {
    await restoreRelease({ withData: values["with-data"], interruptsBots });
    return;
  }

  const version = localVersion(installedVersion(), readRuntimeLink(RUNTIME_STORE));
  // Before the build, so that nobody waits for a build that then cannot be installed.
  if (!values["build-only"]) requireKnownActivity(interruptsBots);
  const built = build(version);

  step(`Checking that this build reads your data (${databasesIn(STATE_DIR).length} databases)`);
  if (values["build-only"]) {
    const root = mkdtempSync(join(tmpdir(), "sigo-snapshot-"));
    try {
      await snapshotState(STATE_DIR, join(root, "state"));
      reportRehearsal(rehearse(built.sigo, join(root, "state")));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    console.log(`\nBuilt ${built.app}. Nothing was installed.`);
    return;
  }
  await snapshotState(STATE_DIR, PREVIOUS_STATE);
  reportRehearsal(rehearse(built.sigo, PREVIOUS_STATE));
  await install({ ...built, version, interruptsBots });
  console.log(
    `\nSigo ${version} now runs ${installedLocalBuild()}. Go back with: pnpm install:local --restore`,
  );
}

function reportRehearsal(problem) {
  if (problem) throw new Error(`This build cannot read your data, so nothing changed: ${problem}`);
}

try {
  await main();
} catch (error) {
  console.error(`\n${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
