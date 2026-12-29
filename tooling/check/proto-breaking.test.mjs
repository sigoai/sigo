import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  latestDesktopTag,
  publishedDesktop,
  waitsForDesktop,
  workingEnvironmentProtocol,
} from "./environment-protocol.mjs";
import { runProtoBreaking } from "./proto-breaking.mjs";
import { releaseHolds, syncContractAt } from "./web-release-hold.mjs";

let dir;

function runGit(...args) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" }).trim();
}

function write(file, text) {
  const target = path.join(dir, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function speak(rust, typescript = rust) {
  write(
    "crates/sigo-protocol/src/lib.rs",
    `pub const SUPPORTED_PROTOCOL_VERSIONS: &[u32] = &[${rust}];\n`,
  );
  write(
    "contexts/environment/src/protocol.ts",
    `return { appVersion, protocolVersion: [${typescript}], features: [] };\n`,
  );
}

const sync = (version) =>
  write(
    "contexts/workspaces/src/contract/sync-contract-version.ts",
    `export const WORKSPACE_SYNC_CONTRACT_VERSION = ${version};\n`,
  );

const ping = (fields) =>
  write(
    "proto/demo/v1/demo.proto",
    `syntax = "proto3";\npackage demo.v1;\nmessage Ping { ${fields} }\n`,
  );

function commit(message) {
  runGit("add", ".");
  runGit("commit", "-q", "-m", message);
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "sigo-proto-breaking-"));
  runGit("init", "-q", "-b", "main");
  runGit("config", "user.email", "tests@example.com");
  runGit("config", "user.name", "Sigo tests");
  runGit("config", "commit.gpgsign", "false");
  write("buf.yaml", "version: v2\nmodules:\n  - path: proto\nbreaking:\n  use:\n    - FILE\n");
  speak(2);
  sync(2);
  ping("string id = 1;");
  commit("Release");
  runGit("tag", "desktop-v0.1.9");
  runGit("tag", "desktop-v0.1.10");
  runGit("tag", "desktop-v0.1.11-rehearsal.1");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const check = (options = {}) =>
  runProtoBreaking({ cwd: dir, stdio: "pipe", log: () => {}, ...options });

describe("proto:breaking (ADR-0108)", () => {
  test("a break since the last release needs a higher protocol, also once it is committed", () => {
    ping("string id = 1; string note = 2;");
    expect(check().exitCode).toBe(0);
    ping("int32 id = 1;");
    expect(check().exitCode).toBe(100);
    commit("Break on main");
    expect(check().exitCode).toBe(100);
    speak(3);
    expect(check().exitCode).toBe(0);
  }, 40_000);

  test("a comparison that failed is no break that a higher protocol allows", () => {
    speak(3);
    expect(check({ runBuf: () => ({ status: 1 }) }).exitCode).toBe(1);
    expect(check({ runBuf: () => ({ status: null }) }).exitCode).toBe(1);
  });

  test("the protocol never goes back", () => {
    speak(1);
    expect(() => check({ runBuf: () => ({ status: 0 }) })).toThrow("older than 2");
  });
});

describe("the Environment protocol of a tree", () => {
  test("has to be the same in Rust and TypeScript", () => {
    speak(3, 2);
    expect(() => workingEnvironmentProtocol(dir)).toThrow("is 3 in crates");
  });

  test("compares with the newest stable tag, in version order", () => {
    expect(latestDesktopTag(dir)).toBe("desktop-v0.1.10");
  });

  test("is read from the release in the feed, not from the newest tag", async () => {
    runGit("remote", "add", "origin", dir);
    speak(3);
    commit("Next");
    runGit("tag", "desktop-v0.1.12");
    const feed = async () => Response.json({ version: "0.1.10" });
    expect(await publishedDesktop(dir, feed)).toEqual({
      version: "0.1.10",
      tag: "refs/tags/desktop-v0.1.10",
      protocol: 2,
    });
    await expect(
      publishedDesktop(dir, async () => new Response("", { status: 503 })),
    ).rejects.toThrow("answered 503");
    await expect(
      publishedDesktop(dir, async () => Response.json({ version: "../x" })),
    ).rejects.toThrow("no stable version");
  });
});

describe("an official release", () => {
  const desktop = { version: "0.1.10", tag: "refs/tags/desktop-v0.1.10" };
  const head = () => runGit("rev-parse", "HEAD");
  const holds = (live) => releaseHolds(dir, { candidate: head(), live, desktop });

  test("goes out while Desktop speaks both versions", () => {
    const live = head();
    write("notes.md", "A change that raises nothing.\n");
    commit("Next");
    expect(holds(live)).toEqual([]);
  });

  test("waits for a Desktop with its Workspace sync contract, also when the protocol stays (ADR-0090)", () => {
    const live = head();
    sync(3);
    commit("Raise the sync contract");
    const reason = ["Workspace sync contract 3, and Desktop 0.1.10 speaks 2"];
    expect(holds(live)).toEqual(reason);
    // Later commits wait too, until the feed offers a Desktop that has the contract.
    write("notes.md", "A later change.\n");
    commit("Later");
    expect(holds(live)).toEqual(reason);
    runGit("tag", "desktop-v0.1.12");
    const next = { version: "0.1.12", tag: "refs/tags/desktop-v0.1.12" };
    expect(releaseHolds(dir, { candidate: head(), live, desktop: next })).toEqual([]);
  });

  test("names every version that waits (ADR-0108)", () => {
    const live = head();
    speak(3);
    sync(4);
    commit("Raise both");
    expect(holds(live)).toEqual([
      "Environment protocol 3, and Desktop 0.1.10 speaks 2",
      "Workspace sync contract 4, and Desktop 0.1.10 speaks 2",
    ]);
  });

  test("does not wait for versions that production already has", () => {
    speak(3);
    sync(3);
    commit("Released ahead of Desktop");
    expect(holds(head())).toEqual([]);
  });

  test("waits when main never had the commit of production", () => {
    sync(3);
    commit("Raise the sync contract");
    expect(holds("a".repeat(40))).toHaveLength(1);
    expect(holds(null)).toHaveLength(1);
  });

  test("stops when a tree does not state its sync contract", () => {
    sync('"three"');
    commit("Unreadable");
    expect(() => syncContractAt(dir, "HEAD")).toThrow("does not state one");
  });
});

test("a client waits only for a protocol that is neither published nor live", () => {
  expect(waitsForDesktop({ candidate: 3, published: 2 })).toBe(true);
  expect(waitsForDesktop({ candidate: 3, published: 2, live: 2 })).toBe(true);
  expect(waitsForDesktop({ candidate: 3, published: 2, live: 3 })).toBe(false);
  expect(waitsForDesktop({ candidate: 3, published: 3, live: 2 })).toBe(false);
});
