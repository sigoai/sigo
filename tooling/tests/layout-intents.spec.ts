// Layout intents against a real core's herdr-app document: connect to an isolated core (temporary HOME/XDG, explicit HC_SOCKET)
// and verify doc.get / doc.set version semantics match server write-backs -- preserving unknown fields on success and having core
// reject and return the latest snapshot when another writer modifies the document between read and write.
// Per-intent branch logic (ordering, bounds, staleness, weight validation) lives in apps/host-daemon/test/layout-intents.test.ts. Skipped without SIGO_TEST_HC.
import { mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import { expect, test } from "@playwright/test";

import type { LayoutIntent } from "../../contexts/layout/src/contract.ts";
import { layoutEditSchema } from "../../contexts/layout/src/contract.ts";
import { editLayout, type CoreDocuments } from "../../contexts/layout/src/server.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";

const hc = process.env.SIGO_TEST_HC;

const pane = (id: string) => ({ id, type: "block", content: { terminal: "t7" } });
const seed = {
  spaces: [
    {
      id: "sp-a",
      name: "sigo",
      folder: "",
      futureSpace: true,
      tabs: [
        {
          id: "tb-1",
          name: "收尾",
          futureTab: ["keep"],
          root: {
            id: "tb-1",
            type: "row",
            children: [
              { ...pane("p-left"), size: { weight: 1, futureSize: "keep" } },
              pane("p-right"),
            ],
          },
        },
        {
          id: "tb-2",
          name: "排查",
          root: { id: "tb-2", type: "row", children: [pane("p-2")] },
        },
      ],
    },
  ],
  futureLayout: { keep: true },
};

/** CoreDocuments talks directly to core's doc.get / doc.set; `beforeWrite` injects another device's write between read and write. */
function coreDocuments(socketPath: string, beforeWrite?: () => Promise<void>): CoreDocuments {
  return {
    read: async (name) => {
      expect(name).toBe("herdr-app");
      return (await layoutRpc(socketPath, "doc.get")).result;
    },
    write: async (name, version, value) => {
      expect(name).toBe("herdr-app");
      await beforeWrite?.();
      const reply = await layoutRpc(socketPath, "doc.set", { version, value });
      if (reply.error?.data?.kind === "conflict") return { kind: "conflict" };
      return { kind: "result", value: reply.result };
    },
  };
}

const edit = (version: number, intent: LayoutIntent) =>
  layoutEditSchema.parse({ coreId: "core", version, intent });

test("真实 core：标签与分隔线 intent 写回 herdr-app，读写之间被别人写入时 core 拒绝并回最新快照", async () => {
  test.skip(!hc, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  const root = mkdtempSync("/tmp/hb-layout-hc-");
  const core = await startCore(join(root, basename(root)), "layout-probe");
  const document = async () => (await layoutRpc(core.socketPath, "doc.get")).result;
  try {
    expect(
      (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: seed })).result,
    ).toEqual({ version: 1 });
    const documents = coreDocuments(core.socketPath);

    expect(
      await editLayout(
        documents,
        edit(1, { kind: "rename", spaceId: "sp-a", tabId: "tb-2", name: "白屏排查" }),
      ),
    ).toMatchObject({ kind: "settled", obsolete: false, snapshot: { version: 2 } });
    expect(
      await editLayout(
        documents,
        edit(2, {
          kind: "resize-split",
          spaceId: "sp-a",
          tabId: "tb-1",
          splitId: "tb-1",
          sizes: [
            { id: "p-left", weight: 1.5 },
            { id: "p-right", weight: 0.5 },
          ],
        }),
      ),
    ).toMatchObject({ kind: "settled", obsolete: false, snapshot: { version: 3 } });
    expect(
      await editLayout(
        documents,
        edit(3, { kind: "move-tab", spaceId: "sp-a", tabId: "tb-2", index: 0 }),
      ),
    ).toMatchObject({ kind: "settled", obsolete: false, snapshot: { version: 4 } });
    const written = await document();
    expect(written.version).toBe(4);
    expect(written.value).toMatchObject({
      futureLayout: { keep: true },
      spaces: [
        {
          futureSpace: true,
          tabs: [
            { id: "tb-2", name: "白屏排查" },
            {
              id: "tb-1",
              futureTab: ["keep"],
              root: {
                children: [
                  { id: "p-left", size: { weight: 1.5, futureSize: "keep" } },
                  { id: "p-right", size: { weight: 0.5 } },
                ],
              },
            },
          ],
        },
      ],
    });

    // After reading version 4 and before writing, another device writes a revision: core's doc.set rejects and server returns conflict + latest snapshot without overwriting.
    const racing = coreDocuments(core.socketPath, async () => {
      const other = structuredClone(written.value);
      other.spaces[0].name = "别的设备改了名";
      expect(
        (await layoutRpc(core.socketPath, "doc.set", { version: 4, value: other })).result,
      ).toEqual({
        version: 5,
      });
    });
    const result = await editLayout(
      racing,
      edit(4, { kind: "close-tab", spaceId: "sp-a", tabId: "tb-1" }),
    );
    expect(result).toMatchObject({ kind: "conflict", snapshot: { version: 5 } });
    const after = await document();
    expect(after.version).toBe(5);
    expect(after.value.spaces[0].name).toBe("别的设备改了名");
    expect(after.value.spaces[0].tabs.map(({ id }: { id: string }) => id)).toEqual([
      "tb-2",
      "tb-1",
    ]);
  } finally {
    try {
      await core.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("真实 core：reorder-spaces 写回完整顺序，未知字段和 Space 本身都不变", async () => {
  test.skip(!hc, "需要隔离测试用的 hc（SIGO_TEST_HC）。");
  const root = mkdtempSync("/tmp/hb-layout-order-");
  const core = await startCore(join(root, basename(root)), "layout-order-probe");
  const document = async () => (await layoutRpc(core.socketPath, "doc.get")).result;
  try {
    const spaces = [
      { id: "sp-main", name: "sigo", folder: "/repo", futureSpace: "keep", tabs: [] },
      { id: "sp-wt", name: "sigo-feat", folder: "/repo-feat", tabs: [] },
      { id: "sp-note", name: "笔记", folder: "/notes", tabs: [] },
    ];
    expect(
      (await layoutRpc(core.socketPath, "doc.set", { version: 0, value: { spaces } })).result,
    ).toEqual({ version: 1 });
    const documents = coreDocuments(core.socketPath);
    expect(
      await editLayout(
        documents,
        edit(1, { kind: "reorder-spaces", order: ["sp-note", "sp-main", "sp-wt"] }),
      ),
    ).toMatchObject({ kind: "settled", obsolete: false, snapshot: { version: 2 } });
    const written = await document();
    expect(written.value.spaces.map(({ id }: { id: string }) => id)).toEqual([
      "sp-note",
      "sp-main",
      "sp-wt",
    ]);
    expect(written.value.spaces[1]).toMatchObject({
      name: "sigo",
      folder: "/repo",
      futureSpace: "keep",
    });
    // Order already matches: no further write.
    expect(
      await editLayout(
        documents,
        edit(2, { kind: "reorder-spaces", order: ["sp-note", "sp-main", "sp-wt"] }),
      ),
    ).toMatchObject({ kind: "settled", obsolete: false, snapshot: { version: 2 } });
    expect((await document()).version).toBe(2);
  } finally {
    try {
      await core.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
