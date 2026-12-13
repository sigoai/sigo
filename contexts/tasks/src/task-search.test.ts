import { describe, expect, it } from "vitest";

import { isTaskSearchQuery, type SearchTasksInput } from "./contract.ts";
import { searchAcrossWorkspaces, type TaskSearchWorkspace } from "./server.ts";

// Account-wide Task search fan-out (SIGO-742): bounded Workspace count, per-Workspace deadline, partial results,
// and membership re-checked after the fan-out. Workspace stores are stand-ins answering `tasks.search`.

function workspace(id: string, joinedAt: number): TaskSearchWorkspace {
  return { id, rosterVersion: 1, joinedAt };
}

function hit(taskId: string, number: number, tier = "prefix", score = 10) {
  return { taskId, number, identifier: `K-${String(number)}`, title: taskId, tier, score };
}

const never = new Promise<never>(() => undefined);

describe("isTaskSearchQuery", () => {
  it("needs two characters, or one digit that starts a Task number", () => {
    expect(isTaskSearchQuery("")).toBe(false);
    expect(isTaskSearchQuery("  ")).toBe(false);
    expect(isTaskSearchQuery("c")).toBe(false);
    expect(isTaskSearchQuery(" c ")).toBe(false);
    expect(isTaskSearchQuery("4")).toBe(true);
    expect(isTaskSearchQuery("ch")).toBe(true);
    expect(isTaskSearchQuery("登录")).toBe(true);
    expect(isTaskSearchQuery("x".repeat(201))).toBe(false);
  });
});

describe("searchAcrossWorkspaces", () => {
  it("queries at most the Workspace limit, preferred Workspaces first, then the latest joined", async () => {
    const queried: string[] = [];
    const result = await searchAcrossWorkspaces({
      workspaces: [workspace("a", 1), workspace("b", 2), workspace("c", 3), workspace("d", 4)],
      preferredWorkspaceIds: ["b", "outsider"],
      query: "ch",
      workspaceLimit: 2,
      searchWorkspace: async ({ id }) => {
        queried.push(id);
        return { hits: [] };
      },
      currentMemberships: async () => new Set(["a", "b", "c", "d"]),
    });
    expect(queried).toEqual(["b", "d"]);
    expect(result).toEqual({ hits: [], incomplete: true });
  });

  it("skips a Workspace that times out or fails and returns the others, marked incomplete", async () => {
    const result = await searchAcrossWorkspaces({
      workspaces: [workspace("slow", 3), workspace("broken", 2), workspace("fast", 1)],
      preferredWorkspaceIds: [],
      query: "ch",
      timeoutMs: 20,
      searchWorkspace: async ({ id }): Promise<unknown> => {
        if (id === "slow") return never;
        if (id === "broken") throw new Error("Workspace not found.");
        return { hits: [hit("t1", 1)] };
      },
      currentMemberships: async () => new Set(["slow", "broken", "fast"]),
    });
    expect(result).toEqual({
      hits: [{ workspaceId: "fast", taskId: "t1", number: 1, identifier: "K-1", title: "t1" }],
      incomplete: true,
    });
  });

  it("drops hits of a Workspace the Account left while the search ran", async () => {
    const result = await searchAcrossWorkspaces({
      workspaces: [workspace("kept", 2), workspace("left", 1)],
      preferredWorkspaceIds: [],
      query: "ch",
      searchWorkspace: async ({ id }) => ({ hits: [hit(`${id}-task`, 1)] }),
      currentMemberships: async () => new Set(["kept"]),
    });
    expect(result.hits.map(({ workspaceId }) => workspaceId)).toEqual(["kept"]);
    expect(result.incomplete).toBe(false);
  });

  it("merges Workspaces by match quality and caps the total", async () => {
    const inputs: SearchTasksInput[] = [];
    const result = await searchAcrossWorkspaces({
      workspaces: [workspace("w1", 2), workspace("w2", 1)],
      preferredWorkspaceIds: [],
      query: "PAY-4",
      resultLimit: 2,
      searchWorkspace: async ({ id }, input) => {
        inputs.push(input);
        return id === "w1"
          ? { hits: [hit("fuzzy", 7, "fuzzy", 90), hit("prefix-low", 8, "prefix", 5)] }
          : { hits: [hit("exact", 4, "exact", 1)] };
      },
      currentMemberships: async () => new Set(["w1", "w2"]),
    });
    expect(inputs).toEqual([
      { query: "PAY-4", limit: 2 },
      { query: "PAY-4", limit: 2 },
    ]);
    expect(result.hits.map(({ taskId }) => taskId)).toEqual(["exact", "prefix-low"]);
  });

  it("treats a malformed Workspace answer as a skipped Workspace", async () => {
    const result = await searchAcrossWorkspaces({
      workspaces: [workspace("w", 1)],
      preferredWorkspaceIds: [],
      query: "ch",
      searchWorkspace: async () => ({ hits: [{ taskId: "x", description: "secret" }] }),
      currentMemberships: async () => new Set(["w"]),
    });
    expect(result).toEqual({ hits: [], incomplete: true });
  });
});
