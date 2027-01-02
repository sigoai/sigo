// The file changes of a local install. Every path is an argument, so the tests run them in a private
// directory.
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/**
 * The version that a local build carries: the one that is installed. A higher one would keep the next
 * release away, and a lower one would leave the installed Host daemon in place.
 */
export function localVersion(appVersion, runtimeLink) {
  if (!SEMVER.test(appVersion) || appVersion === "0.0.0") {
    throw new Error(`The installed Sigo has no release version: ${appVersion}`);
  }
  if (runtimeLink !== `versions/${appVersion}`) {
    throw new Error(
      `Sigo is ${appVersion}, but its Host daemon is ${runtimeLink.replace("versions/", "")}. Open Sigo once so that both are the same version, then run this again.`,
    );
  }
  return appVersion;
}

export function readRuntimeLink(runtimeStore) {
  return readlinkSync(join(runtimeStore, "current"));
}

/** The only Developer ID Application identity of `team` in `security find-identity` output. */
export function signingIdentity(output, team) {
  const identities = [
    ...new Set(
      [
        ...output.matchAll(
          /^\s*\d+\)\s+([0-9A-F]{40})\s+"Developer ID Application: .*\((\w{10})\)"/gm,
        ),
      ]
        .filter(([, , owner]) => owner === team)
        .map(([, hash]) => hash),
    ),
  ];
  if (identities.length !== 1) {
    throw new Error(
      `Expected one valid "Developer ID Application" identity of team ${team} in the keychain, found ${identities.length}.`,
    );
  }
  return identities[0];
}

/** Puts a copy of `source` at `target` with renames only, and returns how to undo it. */
export function replacePath(source, target) {
  const next = join(dirname(target), ".sigo-local-next");
  const previous = join(dirname(target), ".sigo-local-previous");
  if (!existsSync(target) && existsSync(previous)) {
    // An install was killed between its two renames.
    renameSync(previous, target);
  }
  rmSync(next, { recursive: true, force: true });
  rmSync(previous, { recursive: true, force: true });
  cpSync(source, next, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  renameSync(target, previous);
  try {
    renameSync(next, target);
  } catch (error) {
    renameSync(previous, target);
    throw error;
  }
  return {
    undo() {
      rmSync(next, { recursive: true, force: true });
      renameSync(target, next);
      renameSync(previous, target);
      rmSync(next, { recursive: true, force: true });
    },
    commit() {
      rmSync(previous, { recursive: true, force: true });
    },
  };
}

export function databasesIn(directory) {
  return readdirSync(directory)
    .filter((name) => name.endsWith(".sqlite"))
    .sort();
}

/** Copies every database of a live state directory, including what is still in its WAL. */
export async function snapshotState(stateDir, destination) {
  const pending = `${destination}.pending`;
  rmSync(pending, { recursive: true, force: true });
  mkdirSync(pending, { recursive: true, mode: 0o700 });
  for (const name of databasesIn(stateDir)) {
    const database = new DatabaseSync(join(stateDir, name), { readOnly: true });
    try {
      await backup(database, join(pending, name));
    } finally {
      database.close();
    }
    chmodSync(join(pending, name), 0o600);
  }
  rmSync(destination, { recursive: true, force: true });
  renameSync(pending, destination);
}

/**
 * Puts the databases of `snapshot` back while no daemon runs. The ones they replace move to `aside`,
 * because they hold everything written since the snapshot.
 */
export function restoreState(snapshot, stateDir, aside) {
  mkdirSync(aside, { recursive: true, mode: 0o700 });
  for (const name of databasesIn(snapshot)) {
    for (const file of [name, `${name}-wal`, `${name}-shm`]) {
      if (existsSync(join(stateDir, file))) renameSync(join(stateDir, file), join(aside, file));
    }
    cpSync(join(snapshot, name), join(stateDir, name));
    chmodSync(join(stateDir, name), 0o600);
  }
}

/** Holds the lock that Sigo's own updater takes, so that the two never run side by side. */
export function lockRuntimeStore(runtimeStore) {
  const lock = new DatabaseSync(join(runtimeStore, "update.lock"));
  try {
    lock.exec("BEGIN IMMEDIATE");
  } catch (error) {
    lock.close();
    throw new Error("Sigo is updating itself. Run this again when it is done.", { cause: error });
  }
  return () => lock.close();
}

/**
 * Puts every `[source, target]` of `replacements` in place and restarts the Host daemon. When the new
 * one does not serve, everything goes back, and the databases too if the previous daemon cannot use
 * them anymore. `restoredState` also replaces the databases.
 *
 * `daemon.serves("new" | "previous", action)` runs the action and tells whether that daemon then serves.
 */
export async function exchange({
  replacements,
  daemon,
  stateDir,
  previousState,
  restoredState,
  asideRoot,
  log,
}) {
  let asides = 0;
  const putBack = (snapshot) => {
    const time = new Date().toISOString().replaceAll(":", "-");
    asides += 1;
    const aside = join(asideRoot, `replaced-state-${time}-${asides}`);
    daemon.stop();
    restoreState(snapshot, stateDir, aside);
    log(`The databases that were replaced are in ${aside}`);
  };

  const replaced = [];
  try {
    for (const [source, target] of replacements) replaced.push(replacePath(source, target));
    if (restoredState) putBack(restoredState);
    if (!daemon.isOff && !(await daemon.serves("new", restoredState ? "start" : "restart"))) {
      throw new Error("The new Host daemon did not start. See `sigo daemon logs`.");
    }
  } catch (error) {
    log("\n==> Going back to the Sigo that was installed");
    const isComplete = replaced.length === replacements.length;
    for (const change of replaced.toReversed()) change.undo();
    // Before the last replacement nothing touched the daemon or the databases.
    if (isComplete) {
      const isBack =
        !restoredState && (daemon.isOff || (await daemon.serves("previous", "restart")));
      if (!isBack) {
        putBack(previousState);
        if (!daemon.isOff && !(await daemon.serves("previous", "start"))) {
          log("The previous Host daemon does not serve either. Run `sigo doctor`.");
        }
      }
    }
    throw error;
  }
  for (const change of replaced) change.commit();
}
