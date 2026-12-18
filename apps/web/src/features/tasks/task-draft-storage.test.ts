import { DEFAULT_TASK_STATUSES, findTaskStatusByRole } from "@sigo/tasks/contract";
import { afterEach, describe, expect, it } from "vitest";

import {
  addPendingNewTaskCollabId,
  clearAllNewTaskDrafts,
  clearAllPendingNewTaskCollabIds,
  clearNewTaskDraft,
  clearPendingNewTaskCollabIds,
  hasNewTaskDraftContent,
  NEW_TASK_DRAFT_STORAGE_PREFIX,
  readNewTaskDraft,
  readPendingNewTaskCollabIds,
  removePendingNewTaskCollabId,
  writeNewTaskDraft,
} from "./task-draft-storage.ts";
import { selectOpenTaskRoomsForPrefetch } from "./workspace-tasks-sync-context.tsx";

const defaultStatusId = findTaskStatusByRole(DEFAULT_TASK_STATUSES, "new_task")?.id ?? "";

describe("task-draft-storage", () => {
  const originA = "https://api.sigo.sh";
  const originB = "https://self.example.com";

  afterEach(() => {
    localStorage.clear();
  });

  it("persists and restores a New Task draft per Service origin and Workspace", () => {
    writeNewTaskDraft(originA, "ws-1", {
      title: "Fix Safari pay click",
      description: "- [ ] Opens within 300 ms",
      statusId: "status_in_progress",
      priority: "high",
      ownerId: "acc-mei",
      dueDate: "2026-12-12",
    });

    expect(readNewTaskDraft(originA, "ws-1")).toEqual({
      title: "Fix Safari pay click",
      description: "- [ ] Opens within 300 ms",
      statusId: "status_in_progress",
      priority: "high",
      ownerId: "acc-mei",
      dueDate: "2026-12-12",
    });
    expect(readNewTaskDraft(originA, "ws-2")).toBeNull();
    expect(readNewTaskDraft(originB, "ws-1")).toBeNull();
  });

  it("clears a single Workspace draft on Discard or submit", () => {
    writeNewTaskDraft(originA, "ws-1", {
      title: "Draft one",
      description: "",
      statusId: defaultStatusId,
      priority: "none",
      ownerId: null,
      dueDate: null,
    });
    writeNewTaskDraft(originA, "ws-2", {
      title: "Draft two",
      description: "",
      statusId: defaultStatusId,
      priority: "none",
      ownerId: null,
      dueDate: null,
    });

    clearNewTaskDraft(originA, "ws-1");
    expect(readNewTaskDraft(originA, "ws-1")).toBeNull();
    expect(readNewTaskDraft(originA, "ws-2")?.title).toBe("Draft two");
  });

  it("erases all drafts for one Service origin without touching another Service origin", () => {
    writeNewTaskDraft(originA, "ws-1", {
      title: "A1",
      description: "",
      statusId: defaultStatusId,
      priority: "none",
      ownerId: null,
      dueDate: null,
    });
    writeNewTaskDraft(originA, "ws-2", {
      title: "A2",
      description: "",
      statusId: defaultStatusId,
      priority: "none",
      ownerId: null,
      dueDate: null,
    });
    writeNewTaskDraft(originB, "ws-1", {
      title: "B1",
      description: "",
      statusId: defaultStatusId,
      priority: "none",
      ownerId: null,
      dueDate: null,
    });

    clearAllNewTaskDrafts(originA);
    expect(readNewTaskDraft(originA, "ws-1")).toBeNull();
    expect(readNewTaskDraft(originA, "ws-2")).toBeNull();
    expect(readNewTaskDraft(originB, "ws-1")?.title).toBe("B1");
  });

  it("rejects malformed or invalid stored drafts safely", () => {
    localStorage.setItem(
      `${NEW_TASK_DRAFT_STORAGE_PREFIX}${encodeURIComponent(originA)}:${encodeURIComponent("ws-corrupt")}`,
      "{not-json",
    );
    expect(readNewTaskDraft(originA, "ws-corrupt")).toBeNull();

    localStorage.setItem(
      `${NEW_TASK_DRAFT_STORAGE_PREFIX}${encodeURIComponent(originA)}:${encodeURIComponent("ws-bad-prio")}`,
      JSON.stringify({
        title: "Bad",
        description: "",
        statusId: defaultStatusId,
        priority: "invalid",
        ownerId: null,
        dueDate: null,
      }),
    );
    expect(readNewTaskDraft(originA, "ws-bad-prio")).toBeNull();
  });

  it("detects whether a draft holds non-default user content", () => {
    expect(
      hasNewTaskDraftContent({
        title: "   ",
        description: "  ",
        statusId: defaultStatusId,
        priority: "none",
        ownerId: null,
        dueDate: null,
      }),
    ).toBe(false);

    expect(
      hasNewTaskDraftContent({
        title: "Fix checkout",
        description: "",
        statusId: defaultStatusId,
        priority: "none",
        ownerId: null,
        dueDate: null,
      }),
    ).toBe(true);

    expect(
      hasNewTaskDraftContent({
        title: "",
        description: "",
        statusId: defaultStatusId,
        priority: "high",
        ownerId: null,
        dueDate: null,
      }),
    ).toBe(true);
  });

  it("persists pending offline New Task Yjs upload IDs across reloads and scopes/clears per service & workspace", () => {
    addPendingNewTaskCollabId(originA, "ws-1", "task-offline-1");
    addPendingNewTaskCollabId(originA, "ws-1", "task-offline-2");
    addPendingNewTaskCollabId(originA, "ws-1", "task-offline-1"); // deduplicated
    addPendingNewTaskCollabId(originA, "ws-2", "task-ws2-1");
    addPendingNewTaskCollabId(originB, "ws-1", "task-origin-b");

    expect(readPendingNewTaskCollabIds(originA, "ws-1")).toEqual([
      "task-offline-1",
      "task-offline-2",
    ]);
    expect(readPendingNewTaskCollabIds(originA, "ws-2")).toEqual(["task-ws2-1"]);
    expect(readPendingNewTaskCollabIds(originB, "ws-1")).toEqual(["task-origin-b"]);

    removePendingNewTaskCollabId(originA, "ws-1", "task-offline-1");
    expect(readPendingNewTaskCollabIds(originA, "ws-1")).toEqual(["task-offline-2"]);

    clearPendingNewTaskCollabIds(originA, "ws-1");
    expect(readPendingNewTaskCollabIds(originA, "ws-1")).toEqual([]);
    expect(readPendingNewTaskCollabIds(originA, "ws-2")).toEqual(["task-ws2-1"]);

    clearAllPendingNewTaskCollabIds(originA);
    expect(readPendingNewTaskCollabIds(originA, "ws-2")).toEqual([]);
    expect(readPendingNewTaskCollabIds(originB, "ws-1")).toEqual(["task-origin-b"]);
  });

  it("selects a bounded batch of most-recently-updated open Tasks for prefetch even when > 40 open Tasks exist", () => {
    const openTasks = Array.from({ length: 120 }, (_, i) => ({
      id: `task-${String(i + 1)}`,
      updatedAt: 1_000 + i,
    }));

    const handled = new Set<string>();
    const firstBatch = selectOpenTaskRoomsForPrefetch(openTasks, handled, 20);
    expect(firstBatch).toHaveLength(20);
    expect(firstBatch[0]).toBe("task-description:task-120");
    expect(firstBatch[19]).toBe("task-description:task-101");

    // Subsequent batch skips already-handled rooms and continues cleanly.
    for (const roomId of firstBatch) handled.add(roomId);
    const secondBatch = selectOpenTaskRoomsForPrefetch(openTasks, handled, 20);
    expect(secondBatch).toHaveLength(20);
    expect(secondBatch[0]).toBe("task-description:task-100");
    expect(secondBatch[19]).toBe("task-description:task-81");
  });
});
