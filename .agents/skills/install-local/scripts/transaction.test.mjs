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
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, test } from "vitest";

import {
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
