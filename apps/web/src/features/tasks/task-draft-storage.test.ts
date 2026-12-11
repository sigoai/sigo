import { DEFAULT_NEW_TASK_STATUS_ID } from "@sigo/tasks/contract";
import { afterEach, describe, expect, it } from "vitest";

import {
  clearAllNewTaskDrafts,
  clearNewTaskDraft,
  hasNewTaskDraftContent,
  NEW_TASK_DRAFT_STORAGE_PREFIX,
  readNewTaskDraft,
  writeNewTaskDraft,
} from "./task-draft-storage.ts";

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
      statusId: DEFAULT_NEW_TASK_STATUS_ID,
      priority: "none",
      ownerId: null,
      dueDate: null,
    });
    writeNewTaskDraft(originA, "ws-2", {
      title: "Draft two",
      description: "",
      statusId: DEFAULT_NEW_TASK_STATUS_ID,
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
      statusId: DEFAULT_NEW_TASK_STATUS_ID,
      priority: "none",
      ownerId: null,
      dueDate: null,
    });
    writeNewTaskDraft(originA, "ws-2", {
      title: "A2",
      description: "",
      statusId: DEFAULT_NEW_TASK_STATUS_ID,
      priority: "none",
      ownerId: null,
      dueDate: null,
    });
    writeNewTaskDraft(originB, "ws-1", {
      title: "B1",
      description: "",
      statusId: DEFAULT_NEW_TASK_STATUS_ID,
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
        statusId: DEFAULT_NEW_TASK_STATUS_ID,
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
        statusId: DEFAULT_NEW_TASK_STATUS_ID,
        priority: "none",
        ownerId: null,
        dueDate: null,
      }),
    ).toBe(false);

    expect(
      hasNewTaskDraftContent({
        title: "Fix checkout",
        description: "",
        statusId: DEFAULT_NEW_TASK_STATUS_ID,
        priority: "none",
        ownerId: null,
        dueDate: null,
      }),
    ).toBe(true);

    expect(
      hasNewTaskDraftContent({
        title: "",
        description: "",
        statusId: DEFAULT_NEW_TASK_STATUS_ID,
        priority: "high",
        ownerId: null,
        dueDate: null,
      }),
    ).toBe(true);
  });
});
