import { readFileSync } from "node:fs";

import { matchedLabels, matchItem, type PaletteItem } from "@sigo/commands";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  buildTaskLabelIndex,
  SEARCH_TASKS_QUERY,
  searchTasksResultSchema,
  taskLabelRowSchema,
  taskPaletteItems,
  taskRowSchema,
  taskSearchPaletteItems,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

// The Command palette on this device and the search of the Service give the same answer for a Task, and it is the
// one in the cases that the list and the CLI pass too (Design Decision 0281).

const { cases } = z
  .object({
    cases: z.array(
      z.object({
        name: z.string(),
        query: z.string(),
        task: z.object({
          identifier: z.string().default("SIGO-90000"),
          title: z.string(),
          labels: z.array(z.string()).default([]),
          description: z.string().default(""),
        }),
        circle: z.enum(["primary", "description"]).nullable(),
      }),
    ),
  })
  .parse(
    JSON.parse(readFileSync(new URL("../fixtures/match-tasks.json", import.meta.url), "utf8")),
  );

/** What a row shows of a match. */
function shown(query: string, item: PaletteItem) {
  const match = matchItem(query, item);
  if (!match) return null;
  const labels = matchedLabels(item, match).map(({ name, positions }) => ({ name, positions }));
  return { tier: match.tier, score: match.score, positions: match.positions, labels };
}

async function workspace() {
  const store = openNodeSqliteStore(":memory:");
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    modules: [createTasksWorkspaceModule()],
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "sigo",
    workspaceKey: "SIGO",
    deletedAt: null,
    rosterVersion: 1,
    members: [{ accountId: "member", name: "Mei", role: "owner" }],
  });
  const mutate = (type: string, payload: unknown) =>
    kernel.executeMutation({
      type,
      payload,
      accountId: "member",
      mutationId: crypto.randomUUID(),
    });
  return {
    mutate,
    setNumber: (number: number) => store.run("UPDATE tasks SET number = ?", number),
    /** As the Document service writes it: a client cannot. */
    describeTask: (id: string, text: string) =>
      store.run("UPDATE tasks SET description_markdown = ? WHERE id = ?", text, id),
    search: async (query: string) =>
      searchTasksResultSchema.parse(
        await kernel.query({
          accountId: "member",
          type: SEARCH_TASKS_QUERY,
          payload: { query, limit: 50 },
        }),
      ).hits,
    /** What the palette of a device that has the Workspace open lists. */
    localItems: async () => {
      const { collections } = await kernel.pull({ accountId: "member", sinceSeq: 0 });
      const rows = (name: string) =>
        collections?.find(({ collection }) => collection === name)?.items ?? [];
      return taskPaletteItems({
        workspaceId: "sigo",
        workspaceName: "Sigo",
        tasks: taskRowSchema.array().parse(rows("tasks")),
        statusName: () => undefined,
        labels: buildTaskLabelIndex(taskLabelRowSchema.array().parse(rows("task_labels"))),
      });
    },
  };
}

describe("the palette and the Service agree on a Task", () => {
  it.each(cases)("$name", async ({ query, task, circle }) => {
    const { mutate, setNumber, describeTask, search, localItems } = await workspace();
    for (const [index, name] of task.labels.entries())
      await mutate("taskLabels.create", { id: `label-${String(index)}`, name });
    await mutate("tasks.create", {
      id: "task",
      title: task.title,
      labelIds: task.labels.map((_, index) => `label-${String(index)}`),
    });
    describeTask("task", task.description);
    setNumber(Number(task.identifier.split("-")[1]));

    const [local] = await localItems();
    if (!local) throw new Error("The Task is missing.");
    const hits = await search(query);
    const [remote] = taskSearchPaletteItems(
      hits.map((hit) => Object.assign(hit, { workspaceId: "sigo" })),
      () => "Sigo",
    );
    const localRow = shown(query, local);
    expect(localRow !== null).toBe(circle === "primary");
    // The answer of the Service is matched again here. The row must not change when it arrives.
    expect(remote ? shown(query, remote) : null).toEqual(localRow);
  });
});

describe("the search of the Service", () => {
  it("returns the labels that a Task was found by, below Tasks found by title, and no description", async () => {
    const { mutate, describeTask, search } = await workspace();
    await mutate("taskLabels.create", { id: "defect", name: "Defect" });
    await mutate("taskLabels.create", { id: "bug", name: "Bug" });
    await mutate("taskLabels.create", { id: "docs", name: "Docs" });
    await mutate("tasks.create", {
      id: "labeled",
      title: "Slow list",
      labelIds: ["defect", "docs"],
    });
    await mutate("tasks.create", {
      id: "titled",
      title: "Debug the list",
      labelIds: ["defect"],
    });
    await mutate("tasks.create", { id: "other", title: "Other" });
    describeTask("labeled", "A secret bug.");
    describeTask("other", "A bug.");
    await mutate("taskLabels.merge", { sourceId: "defect", targetId: "bug" });

    const hits = await search("bug");
    expect(hits.map(({ taskId, labels }) => ({ taskId, labels }))).toEqual([
      { taskId: "titled", labels: undefined },
      { taskId: "labeled", labels: [{ name: "Bug", color: expect.any(String) }] },
    ]);
    // A Worker of before this field refuses a whole Workspace for a tier that it does not know.
    expect(hits.map(({ tier }) => tier)).toEqual(["fuzzy", "fuzzy"]);
    expect(JSON.stringify(hits)).not.toContain("secret");
    expect(await search("defect")).toEqual([]);
  });
});
