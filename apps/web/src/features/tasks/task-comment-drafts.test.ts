import { afterEach, expect, it, vi } from "vitest";

import { clearAllTaskCommentDrafts, taskCommentDrafts } from "./task-comment-drafts.ts";

const serviceOrigin = "https://api.example";
const scope = { serviceOrigin, workspaceId: "ws", accountId: "leen" };

afterEach(() => {
  vi.restoreAllMocks();
  clearAllTaskCommentDrafts(serviceOrigin);
});

/** The drafts as another start of Sigo on this device reads them. */
async function afterRestart(): Promise<typeof taskCommentDrafts> {
  vi.resetModules();
  return (await import("./task-comment-drafts.ts")).taskCommentDrafts;
}

it("keeps a text for the Task, for each thread and for each edit", () => {
  const drafts = taskCommentDrafts(scope);
  drafts.write("task:pay-41", "pay-41", "On the Task");
  drafts.write("thread:a", "pay-41", "To thread a");
  drafts.write("thread:b", "pay-41", "To thread b");
  drafts.write("comment:a", "pay-41", "A better wording");
  drafts.write("thread:a", "pay-41", "To thread a, longer");

  expect(drafts.getState()).toEqual({
    "task:pay-41": { taskId: "pay-41", text: "On the Task" },
    "thread:a": { taskId: "pay-41", text: "To thread a, longer" },
    "thread:b": { taskId: "pay-41", text: "To thread b" },
    "comment:a": { taskId: "pay-41", text: "A better wording" },
  });
});

it("has the text after a restart, for the same person and Workspace only", async () => {
  taskCommentDrafts(scope).write("task:pay-41", "pay-41", "Half a thought");
  const reopened = await afterRestart();
  expect(reopened(scope).getState()["task:pay-41"]?.text).toBe("Half a thought");
  expect(reopened({ ...scope, accountId: "mei" }).getState()).toEqual({});
  expect(reopened({ ...scope, workspaceId: "other" }).getState()).toEqual({});
});

it("leaves nothing on the device once every field is empty", () => {
  const drafts = taskCommentDrafts(scope);
  drafts.write("task:pay-41", "pay-41", "Posted");
  drafts.write("thread:a", "pay-41", "Still here");
  drafts.write("task:pay-41", "pay-41", "");
  expect(Object.keys(drafts.getState())).toEqual(["thread:a"]);
  drafts.write("thread:a", "pay-41", "");
  expect(localStorage.length).toBe(0);
});

it("follows what another tab writes", () => {
  const drafts = taskCommentDrafts(scope);
  drafts.write("task:pay-41", "pay-41", "Here");
  const key = localStorage.key(0)!;
  const heard = vi.fn();
  drafts.subscribe(heard);
  localStorage.setItem(key, localStorage.getItem(key)!.replace("Here", "There"));
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(heard).toHaveBeenCalledOnce();
  expect(drafts.getState()["task:pay-41"]?.text).toBe("There");
});

it("holds the text in the page when the device cannot keep it", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  const drafts = taskCommentDrafts(scope);
  drafts.write("task:pay-41", "pay-41", "Not saved");
  expect(taskCommentDrafts(scope).getState()["task:pay-41"]?.text).toBe("Not saved");
});
