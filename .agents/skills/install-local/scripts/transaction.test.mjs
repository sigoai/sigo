import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, test } from "vitest";

import {
  exchange,
  localVersion,
  lockRuntimeStore,
  readRuntimeLink,
  replacePath,
  restoreState,
  signingIdentity,
  snapshotState,
} from "./transaction.mjs";

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-install-local-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function notes(path) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    return database
      .prepare("SELECT text FROM notes ORDER BY text")
      .all()
      .map(({ text }) => text);
  } finally {
    database.close();
  }
}

test("a local build keeps the installed version", () => {
  symlinkSync("versions/0.1.43", join(root, "current"));
  assert.equal(localVersion("0.1.43", readRuntimeLink(root)), "0.1.43");
});

test("an app and a Host daemon of different versions are refused", () => {
  assert.throws(() => localVersion("0.1.43", "versions/0.1.42"), /Open Sigo once/);
  assert.throws(() => localVersion("", "versions/"), /no release version/);
});

test("only the Developer ID identity of the installed team signs", () => {
  const hash = "A".repeat(40);
  const output = [
    `  1) ${hash} "Developer ID Application: Someone (TEAM000001)"`,
    `  2) ${"B".repeat(40)} "Apple Development: Someone (TEAM000001)"`,
    `  3) ${"C".repeat(40)} "Developer ID Application: Other (TEAM000002)"`,
  ].join("\n");
  assert.equal(signingIdentity(output, "TEAM000001"), hash);
  assert.throws(() => signingIdentity(output, "TEAM000003"), /found 0/);
});

test("a replaced path can be undone or committed", () => {
  const target = join(root, "Sigo.app");
  const source = join(root, "build");
  for (const [directory, text] of [
    [target, "release"],
    [source, "local"],
  ]) {
    mkdirSync(directory);
    writeFileSync(join(directory, "version"), text);
  }
  const read = () => readFileSync(join(target, "version"), "utf8");

  const first = replacePath(source, target);
  assert.equal(read(), "local");
  first.undo();
  assert.equal(read(), "release");

  replacePath(source, target).commit();
  assert.equal(read(), "local");
  assert.equal(existsSync(join(root, ".sigo-local-previous")), false);
});

test("an install that was killed between its renames is repaired", () => {
  writeFileSync(join(root, ".sigo-local-previous"), "release");
  writeFileSync(join(root, "build"), "local");
  const replaced = replacePath(join(root, "build"), join(root, "sigo"));
  replaced.undo();
  assert.equal(readFileSync(join(root, "sigo"), "utf8"), "release");
});

test("a snapshot includes the WAL, and restoring it keeps the newer data aside", async () => {
  const state = join(root, "state");
  mkdirSync(state);
  const live = new DatabaseSync(join(state, "bots.sqlite"));
  live.exec("PRAGMA journal_mode=WAL; CREATE TABLE notes (text); INSERT INTO notes VALUES ('a')");
  await snapshotState(state, join(root, "snapshot"));
  live.exec("INSERT INTO notes VALUES ('b')");
  live.close();

  restoreState(join(root, "snapshot"), state, join(root, "aside"));
  assert.deepEqual(notes(join(state, "bots.sqlite")), ["a"]);
  assert.deepEqual(notes(join(root, "aside", "bots.sqlite")), ["a", "b"]);
});

test("only one installer holds the runtime store", () => {
  const unlock = lockRuntimeStore(root);
  assert.throws(() => lockRuntimeStore(root), /updating itself/);
  unlock();
  lockRuntimeStore(root)();
});

/** An installed Sigo with a database, a build to replace it, and a Host daemon that answers as told. */
async function installation({ answers = [], isOff = false } = {}) {
  const path = (name) => join(root, name);
  for (const name of ["state", "earlier"]) {
    mkdirSync(path(name));
    const database = new DatabaseSync(join(path(name), "bots.sqlite"));
    database.exec("CREATE TABLE notes (text)");
    database.prepare("INSERT INTO notes VALUES (?)").run(name);
    database.close();
  }
  await snapshotState(path("state"), path("previous-state"));
  // As on a Mac, the app and the runtime are in different directories.
  const targets = { app: path("applications/app"), sigo: path("runtime/sigo") };
  for (const [name, target] of Object.entries(targets)) {
    mkdirSync(dirname(target));
    writeFileSync(target, "installed");
    writeFileSync(path(`new-${name}`), "new");
  }
  const calls = [];
  const options = {
    replacements: [
      [path("new-app"), targets.app],
      [path("new-sigo"), targets.sigo],
    ],
    daemon: {
      isOff,
      stop: () => calls.push("stop"),
      serves: async (which, action) => {
        calls.push(`${which} ${action}`);
        const database = new DatabaseSync(join(path("state"), "bots.sqlite"));
        database.prepare("INSERT INTO notes VALUES (?)").run(`written by ${which}`);
        database.close();
        return answers.shift();
      },
    },
    stateDir: path("state"),
    previousState: path("previous-state"),
    asideRoot: root,
    log: () => {},
  };
  return {
    options,
    calls,
    installed: () => Object.values(targets).map((target) => readFileSync(target, "utf8")),
    data: () => notes(join(path("state"), "bots.sqlite")),
  };
}

test("a build whose Host daemon serves stays", async () => {
  const { options, calls, installed, data } = await installation({ answers: [true] });
  await exchange(options);
  assert.deepEqual(installed(), ["new", "new"]);
  assert.deepEqual(calls, ["new restart"]);
  assert.deepEqual(data(), ["state", "written by new"]);
});

test("a build whose Host daemon does not serve goes back and keeps the data", async () => {
  const { options, calls, installed, data } = await installation({ answers: [false, true] });
  await assert.rejects(exchange(options), /did not start/);
  assert.deepEqual(installed(), ["installed", "installed"]);
  assert.deepEqual(calls, ["new restart", "previous restart"]);
  assert.deepEqual(data(), ["state", "written by new", "written by previous"]);
});

test("the databases go back when the previous Host daemon cannot use them anymore", async () => {
  const { options, calls, installed, data } = await installation({ answers: [false, false, true] });
  await assert.rejects(exchange(options), /did not start/);
  assert.deepEqual(installed(), ["installed", "installed"]);
  assert.deepEqual(calls, ["new restart", "previous restart", "stop", "previous start"]);
  assert.deepEqual(data(), ["state", "written by previous"]);
});

test("restoring data replaces the databases, and a failure brings the newer ones back", async () => {
  const { options, calls, installed, data } = await installation({ answers: [false, true] });
  await assert.rejects(
    exchange({ ...options, restoredState: join(root, "earlier") }),
    /did not start/,
  );
  assert.deepEqual(installed(), ["installed", "installed"]);
  assert.deepEqual(calls, ["stop", "new start", "stop", "previous start"]);
  assert.deepEqual(data(), ["state", "written by previous"]);
});

test("restoring data keeps the earlier databases when the Host daemon serves", async () => {
  const { options, installed, data } = await installation({ answers: [true] });
  await exchange({ ...options, restoredState: join(root, "earlier") });
  assert.deepEqual(installed(), ["new", "new"]);
  assert.deepEqual(data(), ["earlier", "written by new"]);
});

test("a replacement that fails leaves the Host daemon and the data alone", async () => {
  const { options, calls, installed, data } = await installation();
  rmSync(join(root, "new-sigo"));
  await assert.rejects(exchange(options), /ENOENT/);
  assert.deepEqual(installed(), ["installed", "installed"]);
  assert.deepEqual(calls, []);
  assert.deepEqual(data(), ["state"]);
});

test("a Host daemon that is turned off stays off", async () => {
  const { options, calls, installed } = await installation({ isOff: true });
  await exchange(options);
  assert.deepEqual(installed(), ["new", "new"]);
  assert.deepEqual(calls, []);
});
