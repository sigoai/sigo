import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, expect, test } from "vitest";

import { DevUsageError, parseDevArguments } from "./arguments.ts";
import { devStateDirectory } from "./dev-environment.ts";
import { STATE_NAMESPACES } from "./state-namespaces.ts";
import { installedStateDirectories, resetState, StateResetRefused } from "./state-reset.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// Every directory here is temporary: a reset must never run on the state of a real instance in a test.

let work: string;
let root: string;
let state: string;
const open: DatabaseSync[] = [];

function openDatabase(path: string): DatabaseSync {
  const database = new DatabaseSync(path);
  open.push(database);
  database.exec(
    "PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS t (v); INSERT INTO t VALUES (1);",
  );
  return database;
}

function closeAll() {
  for (const database of open.splice(0)) database.close();
}

/** The databases a used instance has, all closed. */
function fillState(directory: string) {
  mkdirSync(directory, { recursive: true });
  for (const file of ["bots.sqlite", "access.sqlite", "environment.sqlite", "instance.lock"])
    openDatabase(join(directory, file));
  closeAll();
  writeFileSync(join(directory, "connectors-vault.key"), "key");
}

const reset = (namespaces: readonly string[] = ["bots"], protectedDirectories: string[] = []) =>
  resetState({ root, profile: "default", namespaces, protectedDirectories });

beforeEach(() => {
  work = realpathSync(mkdtempSync(join(tmpdir(), "sigo-reset-")));
  root = join(work, "worktree");
  state = devStateDirectory(root, "default");
  fillState(state);
});

afterEach(() => {
  closeAll();
  rmSync(work, { recursive: true, force: true });
});

test("--reset-state bots deletes only the bots database of this instance", () => {
  const neighbours = [
    devStateDirectory(root, "login"),
    devStateDirectory(join(work, "other-worktree"), "default"),
    join(work, "home", ".sigo-host"),
  ];
  for (const directory of neighbours) fillState(directory);
  const before = readdirSync(state);

  expect(reset()).toEqual([join(state, "bots.sqlite")]);

  expect(readdirSync(state)).toEqual(before.filter((name) => name !== "bots.sqlite"));
  for (const directory of neighbours) expect(existsSync(join(directory, "bots.sqlite"))).toBe(true);
});

test("the write-ahead log and shared memory left by a crash go with the database", () => {
  // Copies of the files of an open database are what a killed process leaves behind.
  const database = openDatabase(join(state, "bots.sqlite"));
  const names = ["bots.sqlite", "bots.sqlite-wal", "bots.sqlite-shm"];
  const files = names.map((name) => [name, readFileSync(join(state, name))] as const);
  database.close();
  open.splice(0);
  for (const [name, bytes] of files) writeFileSync(join(state, name), bytes);

  reset();
  expect(readdirSync(state).filter((name) => name.startsWith("bots"))).toEqual([]);

  for (const [name, bytes] of files.slice(1)) writeFileSync(join(state, name), bytes);
  reset();
  expect(readdirSync(state).filter((name) => name.startsWith("bots"))).toEqual([]);
});

test("namespaces of one database are deleted once, and a missing database is fine", () => {
  expect(reset(["skills", "bots", "access", "inbox_marks"])).toEqual([
    join(state, "bots.sqlite"),
    join(state, "access.sqlite"),
  ]);
  rmSync(join(root, ".scratch"), { recursive: true });
  expect(reset()).toEqual([]);
  expect(existsSync(join(root, ".scratch"))).toBe(false);
});

test("refuses while the Host daemon holds the instance lock, and deletes nothing", () => {
  const lock = openDatabase(join(state, "instance.lock"));
  lock.exec("CREATE TABLE holder (pid INTEGER); INSERT INTO holder VALUES (4242); BEGIN IMMEDIATE");
  expect(() => reset()).toThrow(StateResetRefused);
  expect(() => reset()).toThrow(/pid 4242/);
  expect(existsSync(join(state, "bots.sqlite"))).toBe(true);
  lock.exec("ROLLBACK");
  lock.close();
  open.splice(0);
  expect(reset()).toHaveLength(1);
});

test("refuses while an orphaned process has a database open, before it deletes another one", () => {
  openDatabase(join(state, "bots.sqlite"));
  expect(() => reset(["access", "bots"])).toThrow(/in use/);
  expect(existsSync(join(state, "access.sqlite"))).toBe(true);
  expect(existsSync(join(state, "bots.sqlite"))).toBe(true);
});

test("refuses a file that is not a database, because nobody can tell whether it is in use", () => {
  writeFileSync(join(state, "bots.sqlite"), "not a database".repeat(100));
  expect(() => reset()).toThrow(StateResetRefused);
  expect(existsSync(join(state, "bots.sqlite"))).toBe(true);
});

test.each([".scratch", ".scratch/dev", ".scratch/dev/state"])(
  "refuses when %s is a symlink to a directory outside this instance",
  (link) => {
    const outside = join(work, "outside");
    renameSync(join(root, link), outside);
    symlinkSync(outside, join(root, link));
    expect(() => reset()).toThrow(/symlink/);
    expect(existsSync(join(state, "bots.sqlite"))).toBe(true);
  },
);

test.each(["bots.sqlite", "bots.sqlite-wal", "bots.sqlite-shm", "instance.lock"])(
  "refuses when %s is a symlink",
  (name) => {
    const target = join(work, "elsewhere.sqlite");
    openDatabase(target);
    closeAll();
    rmSync(join(state, name), { force: true });
    symlinkSync(target, join(state, name));
    expect(() => reset()).toThrow(/not a regular file/);
    expect(existsSync(target)).toBe(true);
    expect(existsSync(join(state, name))).toBe(true);
  },
);

test("refuses a state directory in, at or around the installed Host daemon or the daily core", () => {
  mkdirSync(join(state, "inner"));
  for (const directory of [state, root, join(state, "inner")])
    expect(() => reset(["bots"], [directory])).toThrow(/protected/);
  // The protected directory is reached through a symlink, the way a moved home directory is.
  symlinkSync(root, join(work, ".sigo-host"));
  expect(() => reset(["bots"], [join(work, ".sigo-host")])).toThrow(/protected/);
  expect(existsSync(join(state, "bots.sqlite"))).toBe(true);
  expect(reset(["bots"], [join(work, "missing"), `${root}-sibling`])).toHaveLength(1);
});

test("the installed Host daemon state and the daily core are protected, wherever HOME points", () => {
  const directories = installedStateDirectories({ HOME: "/h", XDG_STATE_HOME: "/x" });
  expect(directories).toEqual(
    expect.arrayContaining([
      "/h/.sigo-host",
      "/h/.local/state/herdr-core/default",
      "/x/herdr-core/default",
      join(userInfo().homedir, ".sigo-host"),
    ]),
  );
});

test("refuses an unknown namespace, so no path can be built from one", () => {
  expect(() => reset(["../login/bots"])).toThrow(StateResetRefused);
});

test("--reset-state takes known namespaces, more than once", () => {
  expect(parseDevArguments([])).not.toHaveProperty("resetState");
  expect(
    parseDevArguments(["--reset-state", "bots", "--reset-state=access", "--login"]),
  ).toMatchObject({ resetState: ["bots", "access"], login: "pat" });
});

test.each([
  ["--reset-state", "bot"],
  ["--reset-state=../bots"],
  ["--reset-state"],
  ["--reset-state", "toString"],
])("%s %s lists the namespaces to choose from", (...argv) => {
  expect(() => parseDevArguments(argv)).toThrow(DevUsageError);
  expect(() => parseDevArguments(argv)).toThrow(
    /access, bots, chat-apps, connectors, .*workspace_replica/,
  );
});

test.each(["--isolated", "--no-login"])("--reset-state cannot be combined with %s", (flag) => {
  expect(() => parseDevArguments([flag, "--reset-state", "bots"])).toThrow(/temporary state/);
});

test("the choices are the namespaces of the migration lock file", () => {
  const lock = readFileSync(join(repositoryRoot, "crates/sigo-store/migrations.lock"), "utf8");
  const locked = lock.split("\n").filter((line) => line && !line.startsWith("#"));
  expect(new Set(STATE_NAMESPACES)).toEqual(new Set(locked.map((line) => line.split(" ")[0])));
});
