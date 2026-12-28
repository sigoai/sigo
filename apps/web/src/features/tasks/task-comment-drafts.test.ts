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

  const id = expect.any(String) as string;
  expect(drafts.getState()).toEqual({
    "task:pay-41": { id, taskId: "pay-41", text: "On the Task" },
    "thread:a": { id, taskId: "pay-41", text: "To thread a, longer" },
    "thread:b": { id, taskId: "pay-41", text: "To thread b" },
    "comment:a": { id, taskId: "pay-41", text: "A better wording" },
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
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  const drafts = taskCommentDrafts(scope);
  drafts.write("task:pay-41", "pay-41", "Not saved");
  expect(taskCommentDrafts(scope).getState()["task:pay-41"]?.text).toBe("Not saved");
});

const returned = (mutationId: string, text: string) => ({
  mutationId,
  target: "task:pay-41" as const,
  taskId: "pay-41",
  text,
  problem: "Not posted.",
});
const textOf = (drafts: ReturnType<typeof taskCommentDrafts>) =>
  drafts.getState()["task:pay-41"]?.text;

it("puts refused texts in the order they were written, before what was typed since", () => {
  const drafts = taskCommentDrafts(scope);
  drafts.write("task:pay-41", "pay-41", "Typed since");
  expect(drafts.giveBack(returned("m-1", "First"))).toBe(true);
  expect(drafts.giveBack(returned("m-2", "Second"))).toBe(true);
  expect(textOf(drafts)).toBe("First\n\nSecond\n\nTyped since");
  expect(drafts.getState()["task:pay-41"]?.returned?.problem).toBe("Not posted.");

  drafts.write("task:pay-41", "pay-41", "First\n\nSecond\n\nTyped since, and more");
  drafts.giveBack(returned("m-3", "Third"));
  expect(textOf(drafts)).toBe("First\n\nSecond\n\nThird\n\nTyped since, and more");

  // Nobody can tell the parts apart once the start was edited.
  drafts.write("task:pay-41", "pay-41", "One text now");
  drafts.giveBack(returned("m-4", "Fourth"));
  expect(textOf(drafts)).toBe("Fourth\n\nOne text now");
});

it("gives a text back once, also after a restart", async () => {
  taskCommentDrafts(scope).giveBack(returned("m-1", "Only once"));
  const reopened = (await afterRestart())(scope);
  expect(reopened.giveBack(returned("m-1", "Only once"))).toBe(true);
  expect(textOf(reopened)).toBe("Only once");
});

it("forgets why a text came back once it is posted or emptied", () => {
  const drafts = taskCommentDrafts(scope);
  drafts.giveBack(returned("m-1", "Refused"));
  drafts.write("task:pay-41", "pay-41", "");
  drafts.write("task:pay-41", "pay-41", "New");
  expect(drafts.getState()["task:pay-41"]).toEqual({
    id: expect.any(String) as string,
    taskId: "pay-41",
    text: "New",
  });
});

it("does not claim to have kept a text that only this page has", () => {
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  const drafts = taskCommentDrafts(scope);
  expect(drafts.giveBack(returned("m-1", "Refused"))).toBe(false);
  expect(textOf(drafts)).toBe("Refused");
});

it("keeps a text that left its field until the outbox has it, also after a restart", async () => {
  const drafts = taskCommentDrafts(scope);
  drafts.write("task:pay-41", "pay-41", "Posted ");
  const name = drafts.getState()["task:pay-41"]?.id;
  const comment = drafts.send("task:pay-41", "pay-41", "Posted");
  // The draft knew before what the comment is called, so that a late copy of it can be told.
  expect(comment).toEqual({ id: name, target: "task:pay-41", taskId: "pay-41", text: "Posted" });
  expect(textOf(drafts)).toBeUndefined();
  drafts.write("task:pay-41", "pay-41", "Next");
  expect(drafts.getState()["task:pay-41"]?.id).not.toBe(name);

  const reopened = (await afterRestart())(scope);
  expect(reopened.sending()).toEqual([comment]);
  expect(textOf(reopened)).toBe("Next");
  reopened.write("task:pay-41", "pay-41", "");
  expect(reopened.sending()).toEqual([comment]);
  reopened.sent(comment.id);
  expect(reopened.sending()).toEqual([]);
  expect(localStorage.length).toBe(0);
});

it("has a text in one place when it comes back before the outbox had it", () => {
  const drafts = taskCommentDrafts(scope);
  const { id } = drafts.send("task:pay-41", "pay-41", "Refused");
  drafts.giveBack(returned(id, "Refused"));
  expect(textOf(drafts)).toBe("Refused");
  expect(drafts.sending()).toEqual([]);
});

it("puts a refused text back with its files, and they stay the last lines", () => {
  const drafts = taskCommentDrafts(scope);
  const line = (id: string) => `[${id}.zip](/v1/workspaces/ws/attachments/${id}-of-comment "1 KB")`;
  drafts.write("task:pay-41", "pay-41", `Typed since\n\n${line("new")}`);
  drafts.giveBack({
    mutationId: "refused",
    target: "task:pay-41",
    taskId: "pay-41",
    text: `Refused\n\n${line("old")}`,
    problem: "Not posted.",
  });
  drafts.giveBack({
    mutationId: "refused-later",
    target: "task:pay-41",
    taskId: "pay-41",
    text: line("later"),
    problem: "Not posted.",
  });
  expect(drafts.getState()["task:pay-41"]?.text).toBe(
    ["Refused", "Typed since", line("new"), line("old"), line("later")].join("\n\n"),
  );
});

it("stops what is still uploading when the person signs out", () => {
  const drafts = taskCommentDrafts(scope);
  const onDone = vi.fn();
  drafts.uploads.start(
    "task:pay-41",
    new File(["x"], "a.zip"),
    () => new Promise(() => {}),
    onDone,
  );
  expect(taskCommentDrafts(scope).uploads.getState()).toHaveLength(1);
  clearAllTaskCommentDrafts(serviceOrigin);
  expect(drafts.uploads.getState()).toEqual([]);
});
