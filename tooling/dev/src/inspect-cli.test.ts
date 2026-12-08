import { describe, expect, test } from "vitest";

import { firstCoreId, parseApiArguments, selectInstance } from "./inspect-cli.ts";
import type { DevInstance } from "./instances.ts";

function instance(pid: number, worktree: string, startedAt: number): DevInstance {
  return {
    pid,
    name: "herdbeat",
    branch: "main",
    worktree,
    page: "http://127.0.0.1:5173/",
    companionPort: 50_000,
    core: { kind: "daily", socket: "/tmp/core.sock" },
    startedAt,
  };
}

describe("selectInstance", () => {
  test("selects the most recently started instance for the current worktree", () => {
    const instances = [
      instance(1, "/repo/main", 1),
      instance(2, "/repo/main", 2),
      instance(3, "/repo/other", 3),
    ];
    expect(selectInstance(instances, "/repo/main")?.pid).toBe(2);
    expect(selectInstance(instances, "/repo/missing")).toBeUndefined();
  });
});

describe("parseApiArguments", () => {
  test("parses path, core, and JSON body", () => {
    expect(parseApiArguments(["/api/layout", "--core", "core-1", "--body", '{"foo":1}'])).toEqual({
      path: "/api/layout",
      core: "core-1",
      body: { foo: 1 },
    });
    expect(parseApiArguments(["/api/terminals"])).toEqual({ path: "/api/terminals" });
  });

  test("rejects non-/api paths, invalid coreId, invalid JSON, and unknown arguments", () => {
    for (const argv of [
      ["/status"],
      ["/api/layout", "--core", "../bad"],
      ["/api/layout", "--body", "[]"],
      ["/api/layout", "--body", "{"],
      ["/api/layout", "--wat"],
    ]) {
      expect(parseApiArguments(argv)).toHaveProperty("error");
    }
  });
});

describe("firstCoreId", () => {
  test("returns the first coreId from a terminal directory and undefined for invalid shapes", () => {
    expect(firstCoreId({ cores: [{ coreId: "core-1" }, { coreId: "core-2" }] })).toBe("core-1");
    expect(firstCoreId({ cores: [] })).toBeUndefined();
    expect(firstCoreId({ cores: [{ name: "x" }] })).toBeUndefined();
    expect(firstCoreId(null)).toBeUndefined();
  });
});
