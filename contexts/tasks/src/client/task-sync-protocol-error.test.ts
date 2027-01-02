import {
  openWorkspaceSyncSession,
  type OpenWorkspaceSyncSessionOptions,
  type WorkspaceSyncWebSocket,
} from "@sigo/workspaces/client";
import { WORKSPACE_SYNC_CONTRACT_VERSION } from "@sigo/workspaces/contract";
import { expect, it, vi } from "vitest";
import { z } from "zod";

import { taskRowSchema, TASKS_COLLECTION, type TaskRow } from "../contract.ts";
import { tasksCollectionDescriptor } from "./task-collections.ts";

/** Answers the oRPC `sync` request with `events`, as a Service speaking another contract would. */
function syncSocket(events: readonly object[]): WorkspaceSyncWebSocket {
  const socket = new EventTarget();
  let readyState = 1;
  return Object.assign(socket, {
    get readyState() {
      return readyState;
    },
    send(data: unknown) {
      const { i } = z.object({ i: z.string() }).parse(JSON.parse(String(data)));
      const reply = (body: unknown) =>
        socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(body) }));
      queueMicrotask(() => {
        reply({ i, p: { s: 200, h: { "content-type": "text/event-stream" } } });
        for (const event of events) {
          const json = { ...event, recoveryGeneration: 1 };
          reply({ i, t: 3, p: { e: "message", d: { json } } });
        }
      });
    },
    close() {
      readyState = 3;
      socket.dispatchEvent(new CloseEvent("close"));
    },
  });
}

const row = (number: number): TaskRow => ({
  id: `task-${String(number)}`,
  number,
  identifier: `PAY-${String(number)}`,
  title: `Task ${String(number)}`,
  statusId: "status_planned",
  priority: "none",
  assignee: null,
  dueDate: null,
  descriptionMarkdown: "",
  descriptionSource: "client",
  projectId: null,
  outcomeId: null,
  parentTaskId: null,
  subTaskOrderKey: null,
  manualOrderKey: "aV",
  labelIds: [],
  createdBy: "acc-1",
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
  deletedBy: null,
});

const snapshot = (items: readonly unknown[]) => [
  { type: "snapshot_start", seq: 1, workspaceKey: "PAY", role: "owner", totalCount: items.length },
  { type: "snapshot_chunk", collection: TASKS_COLLECTION, items },
  { type: "snapshot_end", seq: 1 },
  { type: "caught_up", seq: 1, workspaceKey: "PAY", role: "owner" },
];

function open(
  items: readonly unknown[],
  onProtocolError?: OpenWorkspaceSyncSessionOptions["onProtocolError"],
) {
  return openWorkspaceSyncSession({
    workspaceId: "ws-1",
    serviceOrigin: "https://api.test",
    getToken: () => "token",
    collections: [tasksCollectionDescriptor],
    indexedDB: null,
    broadcastChannel: null,
    autoReconnect: false,
    fetch: async () => Response.json({ version: 1, phase: "open", recoveryGeneration: 1 }),
    connectWebSocket: async () => syncSocket(snapshot(items)),
    onProtocolError,
  });
}

it("reports a Task row that still uses sortKey instead of showing an empty list", async () => {
  // The row that Desktop 0.1.24 and the Service disagreed about (ADR-0089).
  const { subTaskOrderKey, manualOrderKey: _missing, ...legacy } = row(1);
  const report = vi.fn();
  const session = open([{ ...legacy, sortKey: subTaskOrderKey }], report);
  try {
    await expect(session.ready).rejects.toThrow("Invalid synced data in tasks");
    expect(session.getStatus()).toBe("error");
    expect(report).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        source: "service",
        collection: "tasks",
        entityId: "task-1",
        path: "subTaskOrderKey",
        contractVersion: WORKSPACE_SYNC_CONTRACT_VERSION,
      }),
    );
  } finally {
    session.close();
  }
});

it("loads 10,000 valid Tasks through the fast path without a schema parse per row", async () => {
  const rows = Array.from({ length: 10_000 }, (_, index) => row(index + 1));
  const parse = vi.spyOn(taskRowSchema, "safeParse");
  const session = open(rows);
  try {
    await session.ready;
    expect(session.getStatus()).toBe("synced");
    expect(session.getCollection(tasksCollectionDescriptor).list()).toEqual(rows);
    expect(parse).not.toHaveBeenCalled();
  } finally {
    parse.mockRestore();
    session.close();
  }
});
