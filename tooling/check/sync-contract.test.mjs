import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { diffSyncContracts } from "./sync-contract-diff.mjs";
import {
  checkSyncContract,
  CONTRACT_DIR,
  readMergeBaseContracts,
  RELEASE_COUPLED,
  RUST_CONSTANTS,
} from "./sync-contract.mjs";

const string = { type: "string" };
const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] });
const object = (properties, required = Object.keys(properties), extra = {}) => ({
  type: "object",
  properties,
  required,
  ...extra,
});

function contract(version = 2) {
  // Tests edit the result, so never hand out the shared field schemas.
  return structuredClone({
    version,
    events: {
      caught_up: object({ type: { type: "string", const: "caught_up" }, seq: { type: "integer" } }),
    },
    collections: {
      tasks: object({ id: string, title: string, priority: { type: "string", enum: ["low"] } }),
    },
    mutations: {
      "tasks.create": {
        input: object({ id: string, title: { type: "string", maxLength: 100 } }, ["id"], {
          additionalProperties: false,
        }),
        result: object({ id: string }),
      },
    },
    rpc: { pull: { input: object({ sinceSeq: { type: "integer" } }), result: object({}) } },
  });
}

const roots = [];
afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop(), { recursive: true, force: true });
});

function repository(committed = contract()) {
  const root = mkdtempSync(path.join(tmpdir(), "sigo-sync-contract-"));
  roots.push(root);
  expect(check(root, committed, { baseline: new Map() }).status).toBe(0);
  return root;
}

function check(root, next, options = {}) {
  return checkSyncContract({
    root,
    contract: next,
    handshake: {
      protocol: `sigo-workspace-sync.v${next.version}`,
      header: "Sigo-Sync-Contract",
      closeCode: 4426,
    },
    baseline: new Map([[2, contract()]]),
    write: true,
    ...options,
  });
}

const file = (root, version) => path.join(root, CONTRACT_DIR, `v${version}.json`);

describe("check:sync-contract", () => {
  test("passes an added optional field and updates the committed file", () => {
    const root = repository();
    const next = contract();
    next.collections.tasks.properties.estimate = { type: "integer" };

    const result = check(root, next);
    expect(result).toEqual({
      status: 0,
      lines: [
        "[sync-contract] additive: collections.tasks.estimate: optional field added",
        `[sync-contract] updated ${CONTRACT_DIR}/v2.json`,
      ],
    });
    expect(
      JSON.parse(readFileSync(file(root, 2), "utf8")).collections.tasks.properties,
    ).toHaveProperty("estimate");
    // Running again changes nothing.
    expect(check(root, next, { baseline: new Map([[2, next]]) })).toEqual({ status: 0, lines: [] });
  });

  test("fails a removed field while the version stays the same, without touching the file", () => {
    const root = repository();
    const before = readFileSync(file(root, 2), "utf8");
    const next = contract();
    delete next.collections.tasks.properties.title;
    next.collections.tasks.required = ["id", "priority"];

    const result = check(root, next);
    expect(result.status).toBe(1);
    expect(result.lines).toContain("  collections.tasks.title: field removed");
    expect(readFileSync(file(root, 2), "utf8")).toBe(before);
  });

  test("passes a breaking change with a raised version, a new file and a release marker", () => {
    const root = repository();
    const next = contract(3);
    delete next.collections.tasks.properties.title;
    next.collections.tasks.required = ["id", "priority"];

    const result = check(root, next);
    expect(result.status).toBe(0);
    expect(result.lines).toContain(`[sync-contract] updated ${CONTRACT_DIR}/v3.json`);
    expect(result.lines.at(-1)).toContain(`${RELEASE_COUPLED}: contract v3 is new`);
    expect(existsSync(file(root, 2))).toBe(true);
    expect(readFileSync(path.join(root, RUST_CONSTANTS), "utf8")).toContain(
      "WORKSPACE_SYNC_CONTRACT_VERSION: u32 = 3;",
    );
  });

  test("fails stale outputs in check mode, including a Rust constant that disagrees", () => {
    const root = repository();
    expect(check(root, contract(3), { write: false }).lines.at(-1)).toMatch(/v3\.json is stale/);

    writeFileSync(path.join(root, RUST_CONSTANTS), "pub const EDITED: u32 = 1;\n");
    const result = check(root, contract(), { write: false });
    expect(result.status).toBe(1);
    expect(result.lines.at(-1)).toContain(`${RUST_CONSTANTS} is stale`);
  });

  test("compares against main, so rewriting the committed file cannot hide a break", () => {
    const next = contract();
    delete next.collections.tasks.properties.title;
    next.collections.tasks.required = ["id", "priority"];
    const root = repository(next);
    expect(check(root, next).status).toBe(1);
    expect(check(root, contract(1)).lines.at(-1)).toContain("lower than v2 on main");
  });

  test("reads the contracts at the branch point with main", () => {
    const root = mkdtempSync(path.join(tmpdir(), "sigo-sync-contract-git-"));
    roots.push(root);
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
        cwd: root,
        stdio: "pipe",
      });
    git("init", "-q", "-b", "main");
    mkdirSync(path.join(root, CONTRACT_DIR), { recursive: true });
    writeFileSync(file(root, 2), JSON.stringify(contract()));
    git("add", ".");
    git("commit", "-q", "-m", "contract");
    git("switch", "-q", "-c", "feature");
    git("rm", "-q", file(root, 2));
    git("commit", "-q", "-m", "remove contract");
    expect(readMergeBaseContracts(root)).toEqual(new Map([[2, contract()]]));
  });
});

describe("diffSyncContracts", () => {
  const diff = (edit) => {
    const next = contract();
    edit(next);
    return diffSyncContracts(contract(), next);
  };

  test.each([
    ["a new collection", (c) => (c.collections.notes = object({ id: string }))],
    ["a new event type", (c) => (c.events.upgrade_required = object({}))],
    ["a new mutation", (c) => (c.mutations["tasks.star"] = c.mutations["tasks.create"])],
    [
      "an optional mutation input",
      (c) => (c.mutations["tasks.create"].input.properties.dueDate = string),
    ],
    ["a mutation opened to Guests", (c) => (c.mutations["tasks.create"].minimumRole = "guest")],
    [
      "a looser mutation input",
      (c) => (c.mutations["tasks.create"].input.properties.title.maxLength = 200),
    ],
  ])("allows %s", (_name, edit) => {
    const report = diff(edit);
    expect(report.breaking).toEqual([]);
    expect(report.additive).toHaveLength(1);
  });

  const row = (c) => c.collections.tasks;
  test.each([
    ["a removed collection", (c) => delete c.collections.tasks],
    [
      "a renamed field",
      (c) => {
        row(c).properties.name = row(c).properties.title;
        delete row(c).properties.title;
      },
    ],
    ["a changed type", (c) => (row(c).properties.title = { type: "integer" })],
    [
      "a new required field",
      (c) => {
        row(c).properties.manualOrderKey = string;
        row(c).required.push("manualOrderKey");
      },
    ],
    [
      "an optional field that became required",
      (c) => c.mutations["tasks.create"].input.required.push("title"),
    ],
    [
      "tighter validation",
      (c) => (c.mutations["tasks.create"].input.properties.title.maxLength = 50),
    ],
    [
      "a row field older clients reject as null",
      (c) => (row(c).properties.title = nullable(string)),
    ],
    ["a row value older clients reject", (c) => row(c).properties.priority.enum.push("high")],
    ["an unknown keyword", (c) => (row(c).properties.title.contentEncoding = "base64")],
  ])("rejects %s", (_name, edit) => {
    expect(diff(edit).breaking.length).toBeGreaterThan(0);
  });

  test("names the mutations a Guest may send in Rust, and refuses to take one back", () => {
    const root = repository();
    const next = contract(3);
    next.mutations["tasks.create"].minimumRole = "guest";
    expect(check(root, next).status).toBe(0);
    expect(readFileSync(path.join(root, RUST_CONSTANTS), "utf8")).toContain(
      'WORKSPACE_GUEST_MUTATIONS: &[&str] = &["tasks.create"];',
    );
    expect(diffSyncContracts(next, contract(3)).breaking).toEqual([
      "mutations.tasks.create: no longer open to Guests",
    ]);
  });

  test("rejects a field added to a row whose readers refuse unknown fields", () => {
    const closed = contract();
    closed.collections.tasks.additionalProperties = false;
    const next = structuredClone(closed);
    next.collections.tasks.properties.estimate = { type: "integer" };
    expect(diffSyncContracts(closed, next).breaking).toEqual([
      "collections.tasks.estimate: field added to an object that rejects unknown fields",
    ]);
  });
});
