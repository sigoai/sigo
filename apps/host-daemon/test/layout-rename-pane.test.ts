import { layoutEditSchema } from "@sigo/layout/contract";
import { editLayout } from "@sigo/layout/server";
import { expect, test } from "vitest";

import { memoryDocStore } from "./memory-doc-store.ts";

const target = { spaceId: "space", tabId: "tab", paneId: "pane" };
const terminal = {
  type: "block",
  id: "pane",
  content: { terminal: "t1", future: "keep" },
  size: { weight: 2, future: "keep" },
  future: ["keep"],
};
const root = {
  id: "split",
  type: "column",
  future: "keep",
  children: [
    terminal,
    { ...terminal, id: "other-pane" },
    { type: "block", id: "file", content: { file: { path: "/notes" } } },
    { type: "future", id: "future", content: { terminal: "t2" } },
    { type: "block", id: "mixed", content: { terminal: "t3", file: { path: "/notes" } } },
  ],
};
const tab = { id: "tab", name: "Tab name", root, future: "keep" };
const space = { id: "space", name: "Space name", tabs: [tab], future: "keep" };
const seed = { spaces: [space], future: "keep" };

function rename(version: number, name: string, paneId = target.paneId) {
  return layoutEditSchema.parse({
    coreId: "core",
    version,
    intent: { kind: "rename-pane", ...target, paneId, name },
  });
}

test("renames only the pane title and clears it by omitting title", async () => {
  const { docStore, current } = memoryDocStore(seed);
  const name = "排查 🛠 review";
  expect(await editLayout(docStore, rename(1, `  ${name}  `))).toMatchObject({
    kind: "settled",
    obsolete: false,
    snapshot: { version: 2 },
  });
  expect(current().value).toEqual({
    ...seed,
    spaces: [
      {
        ...space,
        tabs: [
          {
            ...tab,
            root: { ...root, children: [{ ...terminal, title: name }, ...root.children.slice(1)] },
          },
        ],
      },
    ],
  });
  await editLayout(docStore, rename(2, name));
  expect(current().version).toBe(2);
  await editLayout(docStore, rename(2, "  "));
  expect(current()).toEqual({ version: 3, value: seed });
  await editLayout(docStore, rename(3, ""));
  expect(current().version).toBe(3);
});

test("rebases on conflict and settles missing or non-terminal targets without writing", async () => {
  const { docStore, beforeWrite, current } = memoryDocStore(seed);
  beforeWrite.push((value) => ({ ...value, future: "updated elsewhere" }));
  expect(await editLayout(docStore, rename(1, "Title"))).toMatchObject({
    kind: "conflict",
    snapshot: { version: 2, value: { future: "updated elsewhere" } },
  });
  expect(await editLayout(docStore, rename(2, "Title"))).toMatchObject({
    kind: "settled",
    obsolete: false,
    snapshot: { version: 3, value: { future: "updated elsewhere" } },
  });
  for (const paneId of ["missing", "file", "split", "future", "mixed"]) {
    expect(await editLayout(docStore, rename(3, "No write", paneId))).toMatchObject({
      kind: "settled",
      obsolete: true,
      snapshot: { version: 3 },
    });
  }
  expect(current().version).toBe(3);
});

test("accepts duplicate names and rejects names longer than 100 characters", async () => {
  const { docStore, current } = memoryDocStore(seed);
  const name = "查".repeat(100);
  expect(() => rename(1, name + "查")).toThrow(/100 characters/);
  await editLayout(docStore, rename(1, name));
  await editLayout(docStore, rename(2, name, "other-pane"));
  expect(current().version).toBe(3);
  const panes = current().value.spaces[0]?.tabs[0]?.root.children;
  expect(panes?.slice(0, 2).map((pane) => pane.title)).toEqual([name, name]);
});
