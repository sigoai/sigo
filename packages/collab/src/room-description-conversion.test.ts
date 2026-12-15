import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { initProseMirrorDoc } from "@tiptap/y-tiptap";
import { expect, it } from "vitest";
import * as Y from "yjs";

import {
  changeDescriptionConversion,
  resumeDescriptionConversionUndo,
  type DescriptionConversionRoomHost,
} from "./room-description-conversion.ts";
import { COLLAB_XML_FRAGMENT_NAME, getCollabProseMirrorSchema } from "./schema.ts";
import { CollabRoomStorage } from "./server.ts";
import { readTaskDescriptionSelection } from "./task-description-selection.ts";

it("keeps an inverse prepared across restart when the WorkspaceStore reply is lost", async () => {
  const sql = openNodeSqliteStore(":memory:");
  const room = new Y.Doc();
  const reopened = new Y.Doc();
  try {
    const storage = new CollabRoomStorage(sql);
    storage.seedOnceFromMarkdown(room, "Turn me into a Task", 1);
    const root = initProseMirrorDoc(
      room.getXmlFragment(COLLAB_XML_FRAGMENT_NAME),
      getCollabProseMirrorSchema(),
    ).doc;
    const selection = readTaskDescriptionSelection(root, 1, root.content.size - 1, room);
    let undone = false;
    let commits = 0;
    const host: DescriptionConversionRoomHost = {
      storage,
      document: room,
      admit: async () => ({ allowed: true, role: "member", seedMarkdown: null }),
      reserveReplacement: async () => "allowed",
      readBatch: async () => ({
        source: { taskId: "parent", entries: selection.map(({ source }) => source) },
        actorId: "member",
        tasks: [{ id: "child", title: "Turn me into a Task" }],
        undone,
        tasksLive: true,
      }),
      undoBatch: async () => {
        commits += 1;
        undone = true;
        throw new Error("WorkspaceStore committed but its reply was lost");
      },
      maxStateBytes: () => 524_288,
      now: () => 2,
      isPurged: () => false,
      scheduleRecovery: async () => {},
      scheduleSnapshot: async () => {},
    };
    const request = { operationId: "operation", action: "replace" } as const;
    await expect(changeDescriptionConversion(host, "member", request)).resolves.toEqual({
      kind: "replaced",
      canUndo: true,
    });
    await expect(changeDescriptionConversion(host, "member", request)).resolves.toEqual({
      kind: "replaced",
      canUndo: true,
    });
    await expect(
      changeDescriptionConversion(host, "member", { ...request, action: "undo" }),
    ).rejects.toThrow("reply was lost");
    expect(storage.descriptionConversions.preparedUndoId()).toBe(request.operationId);

    const afterRestart = new CollabRoomStorage(sql);
    afterRestart.loadIntoDoc(reopened);
    await resumeDescriptionConversionUndo({ ...host, storage: afterRestart, document: reopened });
    await resumeDescriptionConversionUndo({ ...host, storage: afterRestart, document: reopened });
    expect(afterRestart.descriptionConversions.preparedUndoId()).toBeNull();
    expect(afterRestart.descriptionConversions.read(request.operationId)).toEqual({
      kind: "undone",
    });
    expect(reopened.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).toString()).toContain(
      "Turn me into a Task",
    );
    expect(commits).toBe(1);
  } finally {
    room.destroy();
    reopened.destroy();
    sql.close();
  }
});

it("preserves the source if a created Task is deleted while resuming replacement", async () => {
  const sql = openNodeSqliteStore(":memory:");
  const room = new Y.Doc();
  try {
    const storage = new CollabRoomStorage(sql);
    storage.seedOnceFromMarkdown(room, "Keep the original description", 1);
    const fragment = room.getXmlFragment(COLLAB_XML_FRAGMENT_NAME);
    const original = fragment.toString();
    const root = initProseMirrorDoc(fragment, getCollabProseMirrorSchema()).doc;
    const selection = readTaskDescriptionSelection(root, 1, root.content.size - 1, room);
    let tasksLive = true;
    const host: DescriptionConversionRoomHost = {
      storage,
      document: room,
      admit: async () => ({ allowed: true, role: "member", seedMarkdown: null }),
      reserveReplacement: async () => {
        tasksLive = false;
        return "source_conflict";
      },
      readBatch: async () => ({
        source: { taskId: "parent", entries: selection.map(({ source }) => source) },
        actorId: "member",
        tasks: [{ id: "child", title: "Keep the original description" }],
        undone: false,
        tasksLive,
      }),
      undoBatch: async () => {
        throw new Error("Unexpected undo");
      },
      maxStateBytes: () => 524_288,
      now: () => 2,
      isPurged: () => false,
      scheduleRecovery: async () => {},
      scheduleSnapshot: async () => {},
    };
    await expect(
      changeDescriptionConversion(host, "member", {
        operationId: "operation",
        action: "replace",
      }),
    ).resolves.toEqual({ kind: "source_conflict", canUndo: false });
    expect(fragment.toString()).toBe(original);
  } finally {
    room.destroy();
    sql.close();
  }
});
