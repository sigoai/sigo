import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import {
  findFilePane,
  isFilePane,
  isTerminalPane,
  layoutEditSchema,
  layoutIds,
  layoutReceiptSchema,
  versionedLayoutSchema,
  nodeFiles,
  nodeTerminals,
  type LayoutSnapshot,
  type LayoutEdit,
  type LayoutIntent,
  type LayoutNode,
} from "@sigo/layout/contract";
import { closingTerminals, editLayout } from "@sigo/layout/server";
import { TerminalControl } from "@sigo/terminals/server";
import { describe, expect, test, vi } from "vitest";

import { handleWorkbenchApi, TerminalReruns } from "../src/workbench.ts";
import { memoryDocuments } from "./memory-documents.ts";

// File pane in shared LayoutSnapshot (ADR-0039, SIGO-432):
// verifies `{ file: { path } }` block content schema, unknown content preservation, `open-file-pane`
// CAS write / duplicate-path focus / undo via close-pane, and closing without killing terminals.

function parseEdit(version: number, intent: LayoutIntent): LayoutEdit {
  return layoutEditSchema.parse({ coreId: "core-1", version, intent });
}

function seedLayout(): LayoutSnapshot {
  return {
    spaces: [
      {
        id: "sp-a",
        name: "sigo",
        folder: "/repos/sigo",
        futureSpace: { keep: 1 },
        tabs: [
          {
            id: "tb-1",
            name: "Main",
            futureTab: "keep",
            root: {
              id: "tb-1",
              type: "row",
              children: [
                {
                  id: "p-term-1",
                  type: "block",
                  content: { terminal: "t1", futureField: "keep-content" },
                },
                {
                  id: "p-unknown-1",
                  type: "block",
                  content: { widget: { id: "w-1", mode: "compact" } },
                },
              ],
            },
          },
          {
            id: "tb-2",
            name: "Second",
            root: {
              id: "p-term-2",
              type: "block",
              content: { terminal: "t2" },
            },
          },
        ],
      },
    ],
    futureRoot: true,
  };
}

describe("LayoutSnapshot file content schema & helpers (SIGO-432)", () => {
  test("accepts { file: { path } } blocks and preserves unknown content kinds and fields", () => {
    const raw = {
      version: 4,
      value: {
        spaces: [
          {
            id: "sp-1",
            tabs: [
              {
                id: "tb-1",
                root: {
                  id: "row-1",
                  type: "row",
                  children: [
                    { id: "p-t", type: "block", content: { terminal: "t1" } },
                    {
                      id: "p-f",
                      type: "block",
                      content: {
                        file: { path: "/repos/sigo/src/app.ts", futureFileMeta: 42 },
                        futureBlockMeta: "keep",
                      },
                    },
                    {
                      id: "p-u",
                      type: "block",
                      content: { customWidget: { kind: "canvas", zoom: 2 } },
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    };

    const parsed = versionedLayoutSchema.parse(raw);
    const children = parsed.value?.spaces[0]?.tabs[0]?.root.children ?? [];
    expect(children).toHaveLength(3);

    const termNode = children[0] as LayoutNode;
    const fileNode = children[1] as LayoutNode;
    const unknownNode = children[2] as LayoutNode;

    expect(isTerminalPane(termNode)).toBe(true);
    expect(isFilePane(termNode)).toBe(false);
    expect(isFilePane(fileNode)).toBe(true);
    expect(isTerminalPane(fileNode)).toBe(false);
    expect(isFilePane(unknownNode)).toBe(false);
    expect(isTerminalPane(unknownNode)).toBe(false);

    expect(fileNode.content?.file).toEqual({ path: "/repos/sigo/src/app.ts", futureFileMeta: 42 });
    expect((fileNode.content as Record<string, unknown>).futureBlockMeta).toBe("keep");
    expect((unknownNode.content as Record<string, unknown>).customWidget).toEqual({
      kind: "canvas",
      zoom: 2,
    });

    const root = parsed.value!.spaces[0]!.tabs[0]!.root;
    expect(nodeTerminals(root)).toEqual(["t1"]);
    expect(nodeFiles(root)).toEqual(["/repos/sigo/src/app.ts"]);
    expect(findFilePane(root, "/repos/sigo/src/app.ts")?.id).toBe("p-f");
    expect(findFilePane(root, "/repos/sigo/other.ts")).toBeUndefined();
  });

  test("validates open-file-pane intent paths (accepts absolute POSIX/Windows, rejects relative/NUL)", () => {
    const base = {
      kind: "open-file-pane" as const,
      id: crypto.randomUUID(),
      spaceId: "sp-a",
      tabId: "tb-1",
      paneId: "p-term-1",
      direction: "right" as const,
    };

    for (const path of [
      "/repos/sigo/src/app.ts",
      "/Users/dev/中文目录/README.md",
      "C:\\repos\\sigo\\src\\app.ts",
      "D:/repos/sigo/index.ts",
      "\\\\server\\share\\file.txt",
    ]) {
      expect(
        layoutEditSchema.safeParse({ coreId: "core-1", version: 1, intent: { ...base, path } })
          .success,
      ).toBe(true);
    }

    for (const path of ["", "src/app.ts", "./app.ts", "../etc/passwd", "/a\0b", "/a\nb"]) {
      expect(
        layoutEditSchema.safeParse({ coreId: "core-1", version: 1, intent: { ...base, path } })
          .success,
      ).toBe(false);
    }
  });
});

describe("open-file-pane CAS write, deduplication, conflict, and undo (SIGO-432)", () => {
  test("splits target pane to create a File pane, preserves unknown content, and focuses existing pane on duplicate path", async () => {
    const memory = memoryDocuments(seedLayout());
    const id1 = crypto.randomUUID();
    const expectedPaneId = layoutIds({ id: id1 }).paneId;
    const filePath = "/repos/sigo/apps/web/src/main.tsx";

    // 1. First open creates the File pane via version CAS and returns createdPaneId.
    const first = await editLayout(
      memory.documents,
      parseEdit(1, {
        kind: "open-file-pane",
        id: id1,
        spaceId: "sp-a",
        tabId: "tb-1",
        paneId: "p-term-1",
        direction: "right",
        path: filePath,
      }),
    );
    expect(first).toMatchObject({
      kind: "settled",
      obsolete: false,
      createdPaneId: expectedPaneId,
      snapshot: { version: 2 },
    });

    const tab1Root = memory.current().value.spaces[0]!.tabs[0]!.root;
    expect(nodeFiles(tab1Root)).toEqual([filePath]);
    expect(nodeTerminals(tab1Root)).toEqual(["t1"]);
    expect(findFilePane(tab1Root, filePath)?.id).toBe(expectedPaneId);
    // Unknown content node and extra fields remain untouched.
    const unknownBlock = tab1Root.children?.find((child) => child.id === "p-unknown-1");
    expect((unknownBlock?.content as Record<string, unknown> | undefined)?.widget).toEqual({
      id: "w-1",
      mode: "compact",
    });
    expect((memory.current().value as Record<string, unknown>).futureRoot).toBe(true);

    // 2. Re-opening the same file path in the SAME tab focuses the existing File pane without duplicating or bumping version.
    const id2 = crypto.randomUUID();
    const duplicate = await editLayout(
      memory.documents,
      parseEdit(2, {
        kind: "open-file-pane",
        id: id2,
        spaceId: "sp-a",
        tabId: "tb-1",
        paneId: "p-term-1",
        direction: "down",
        path: filePath,
      }),
    );
    expect(duplicate).toMatchObject({
      kind: "settled",
      obsolete: false,
      focusedPaneId: expectedPaneId,
      snapshot: { version: 2 },
    });
    expect(memory.current().version).toBe(2);
    expect(nodeFiles(memory.current().value.spaces[0]!.tabs[0]!.root)).toEqual([filePath]);

    // 3. Opening the SAME file path in a DIFFERENT tab creates a File pane in that tab.
    const id3 = crypto.randomUUID();
    const otherTab = await editLayout(
      memory.documents,
      parseEdit(2, {
        kind: "open-file-pane",
        id: id3,
        spaceId: "sp-a",
        tabId: "tb-2",
        paneId: "p-term-2",
        direction: "down",
        path: filePath,
      }),
    );
    expect(otherTab).toMatchObject({
      kind: "settled",
      obsolete: false,
      createdPaneId: layoutIds({ id: id3 }).paneId,
      snapshot: { version: 3 },
    });
    expect(nodeFiles(memory.current().value.spaces[0]!.tabs[1]!.root)).toEqual([filePath]);

    // 4. Undo / close the File pane cleanly via close-pane without disturbing t1 or unknown blocks.
    const undone = await editLayout(
      memory.documents,
      parseEdit(3, {
        kind: "close-pane",
        spaceId: "sp-a",
        tabId: "tb-1",
        paneId: expectedPaneId,
        disposition: "keep",
      }),
    );
    expect(undone).toMatchObject({
      kind: "settled",
      obsolete: false,
      snapshot: { version: 4 },
    });
    expect(nodeFiles(memory.current().value.spaces[0]!.tabs[0]!.root)).toEqual([]);
    expect(nodeTerminals(memory.current().value.spaces[0]!.tabs[0]!.root)).toEqual(["t1"]);
  });

  test("returns conflict on stale version or concurrent write, and obsolete when target pane is gone", async () => {
    const memory = memoryDocuments(seedLayout());
    const id = crypto.randomUUID();

    // Concurrent write before CAS fails with conflict and does not write.
    memory.beforeWrite.push((value) => value);
    const conflict = await editLayout(
      memory.documents,
      parseEdit(1, {
        kind: "open-file-pane",
        id,
        spaceId: "sp-a",
        tabId: "tb-1",
        paneId: "p-term-1",
        direction: "right",
        path: "/repos/sigo/README.md",
      }),
    );
    expect(conflict.kind).toBe("conflict");
    expect(conflict.snapshot.version).toBe(2);
    expect(nodeFiles(memory.current().value.spaces[0]!.tabs[0]!.root)).toEqual([]);

    // Obsolete target pane returns obsolete without bumping version.
    const obsolete = await editLayout(
      memory.documents,
      parseEdit(2, {
        kind: "open-file-pane",
        id: crypto.randomUUID(),
        spaceId: "sp-a",
        tabId: "tb-1",
        paneId: "p-gone",
        direction: "right",
        path: "/repos/sigo/README.md",
      }),
    );
    expect(obsolete).toMatchObject({
      kind: "settled",
      obsolete: true,
      snapshot: { version: 2 },
    });
    expect(memory.current().version).toBe(2);
  });

  test("closing a File pane through Companion API never calls core.kill or core.label", async () => {
    const filePaneId = "p-file-1";
    const document: LayoutSnapshot = {
      spaces: [
        {
          id: "sp-a",
          name: "sigo",
          folder: "/repos/sigo",
          tabs: [
            {
              id: "tb-a",
              name: "Main",
              root: {
                id: "row-a",
                type: "row",
                children: [
                  { id: "p-term-1", type: "block", content: { terminal: "t1" } },
                  {
                    id: filePaneId,
                    type: "block",
                    content: { file: { path: "/repos/sigo/README.md" } },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    expect(
      closingTerminals(document, {
        kind: "close-pane",
        spaceId: "sp-a",
        tabId: "tb-a",
        paneId: filePaneId,
      }),
    ).toEqual([]);
    expect(
      closingTerminals(document, {
        kind: "close-tab",
        spaceId: "sp-a",
        tabId: "tb-a",
      }),
    ).toEqual(["t1"]);

    const layout = memoryDocuments(document);
    const kills: string[] = [];
    const labels: { address: string; labels: Record<string, string> }[] = [];
    const fake = {
      coreId: "core-1",
      name: "core",
      directory: { cores: [] },
      documents: () => layout.documents,
      terminal: async () => undefined,
      run: async () => "t9",
      kill: async (address: string) => {
        kills.push(address);
      },
      label: async (address: string, value: Record<string, string>) => {
        labels.push({ address, labels: value });
      },
    } as unknown as CoreSession;
    const coreSessions = new CoreSessions([]);
    vi.spyOn(coreSessions, "find").mockResolvedValue(fake);

    const response = await handleWorkbenchApi(
      {
        method: "POST",
        path: "/api/layout/edit",
        json: async () => ({
          coreId: "core-1",
          version: 1,
          intent: {
            kind: "close-pane",
            spaceId: "sp-a",
            tabId: "tb-a",
            paneId: filePaneId,
            disposition: "end",
          },
        }),
      },
      {
        coreSessions,
        environmentId: "env-1",
        terminalControl: new TerminalControl(coreSessions, "env-1"),
        reruns: new TerminalReruns(coreSessions, "env-1"),
      },
      {
        controlScopeId: "scope",
        mayControl: () => true,
        holder: () => ({ kind: "computer" }),
        active: () => true,
        authorize: () => undefined,
        watch: () => () => {},
      },
    );

    expect(response.status).toBe(200);
    const receipt = layoutReceiptSchema.parse(await response.json());
    expect(receipt.obsolete).toBe(false);
    expect(receipt.snapshot.version).toBe(2);
    expect(kills).toEqual([]);
    expect(labels).toEqual([]);
    expect(nodeTerminals(layout.current().value.spaces[0]!.tabs[0]!.root)).toEqual(["t1"]);
    expect(nodeFiles(layout.current().value.spaces[0]!.tabs[0]!.root)).toEqual([]);
  });
});
