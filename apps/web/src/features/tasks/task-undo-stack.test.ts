import type { TaskRow } from "@sigo/tasks/contract";
import { describe, expect, it } from "vitest";

import {
  createTaskUndoStack,
  isEditableShortcutTarget,
  type TaskUndoEntry,
} from "./task-undo-stack.ts";

function makeTask(overrides: Partial<TaskRow> = {}): TaskRow {
  return {
    id: "task-1",
    number: 41,
    identifier: "PAY-41",
    title: "Fix Safari pay click",
    statusId: "status_planned",
    priority: "medium",
    ownerId: null,
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: null,
    parentTaskId: null,
    sortKey: null,
    createdBy: "acc-1",
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

describe("task-undo-stack", () => {
  it("pushes and pops entries in LIFO order", () => {
    const stack = createTaskUndoStack();
    const first: TaskUndoEntry = {
      kind: "update",
      taskId: "task-1",
      label: "PAY-41 moved to In progress",
      revertPatch: { id: "task-1", statusId: "status_planned" },
    };
    const second: TaskUndoEntry = {
      kind: "delete",
      taskId: "task-1",
      label: "PAY-41 deleted",
      deletedTask: makeTask(),
    };

    stack.push(first);
    stack.push(second);
    expect(stack.size()).toBe(2);
    expect(stack.peek()).toEqual(second);
    expect(stack.pop()).toEqual(second);
    expect(stack.pop()).toEqual(first);
    expect(stack.pop()).toBeUndefined();
  });

  it("caps stack depth at maxSize by dropping oldest entries", () => {
    const stack = createTaskUndoStack(2);
    stack.push({
      kind: "update",
      taskId: "t1",
      label: "One",
      revertPatch: { id: "t1", priority: "none" },
    });
    stack.push({
      kind: "update",
      taskId: "t2",
      label: "Two",
      revertPatch: { id: "t2", priority: "low" },
    });
    stack.push({
      kind: "update",
      taskId: "t3",
      label: "Three",
      revertPatch: { id: "t3", priority: "high" },
    });

    expect(stack.size()).toBe(2);
    expect(stack.pop()?.label).toBe("Three");
    expect(stack.pop()?.label).toBe("Two");
    expect(stack.pop()).toBeUndefined();
  });

  it("treats text inputs, textareas, selects, contenteditable, and role=textbox as editable targets", () => {
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const select = document.createElement("select");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const editableChild = document.createElement("span");
    editable.appendChild(editableChild);
    const textbox = document.createElement("div");
    textbox.setAttribute("role", "textbox");
    const button = document.createElement("button");
    const link = document.createElement("a");

    expect(isEditableShortcutTarget(input)).toBe(true);
    expect(isEditableShortcutTarget(textarea)).toBe(true);
    expect(isEditableShortcutTarget(select)).toBe(true);
    expect(isEditableShortcutTarget(editable)).toBe(true);
    expect(isEditableShortcutTarget(editableChild)).toBe(true);
    expect(isEditableShortcutTarget(textbox)).toBe(true);
    expect(isEditableShortcutTarget(button)).toBe(false);
    expect(isEditableShortcutTarget(link)).toBe(false);
    expect(isEditableShortcutTarget(null)).toBe(false);
  });
});
