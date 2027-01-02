import { TASK_SYNC_COLLECTIONS, tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASKS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  type TaskRow,
} from "@sigo/tasks/contract";
import { openWorkspaceSyncSession } from "@sigo/workspaces/headless";
import { describe, expect, it } from "vitest";

import {
  buildTaskShareUrl,
  buildWorkspaceResourceShareUrl,
  formatTaskDetailDate,
  formatTaskDetailRelativeTime,
  parseInlineMarkdown,
  parseMarkdownBlocks,
  waitForConfirmedTaskNumber,
} from "./task-detail-helpers.ts";

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);

function makeTask(
  overrides: Partial<TaskRow> & { readonly id: string; readonly title: string },
): TaskRow {
  return {
    number: 41,
    identifier: "PAY-41",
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
    createdBy: "acc-mei",
    createdAt: NOW - 86_400_000,
    updatedAt: NOW - 540_000,
    deletedAt: null,
    deletedBy: null,
    ...overrides,
  };
}

describe("task-detail-helpers", () => {
  it("resolves immediately when Task already has a confirmed number, and waits until pending number confirms", async () => {
    const pendingTask = makeTask({
      id: "task-pending",
      number: null,
      identifier: null,
      title: "Offline created task",
    });
    const confirmedTask = makeTask({
      id: "task-confirmed",
      number: 41,
      identifier: "PAY-41",
      title: "Confirmed task",
    });

    const session = openWorkspaceSyncSession({
      workspaceId: "ws-pay",
      serviceOrigin: "https://api.sigo.sh",
      getToken: () => "tok",
      collections: TASK_SYNC_COLLECTIONS,
      indexedDB: null,
      broadcastChannel: null,
      autoReconnect: false,
      connectWebSocket: () => new Promise(() => undefined),
      storage: {
        loadInitialState: async () => ({
          seq: 1,
          workspaceKey: "PAY",
          role: "owner",
          collections: {
            [TASK_STATUSES_COLLECTION]: DEFAULT_TASK_STATUSES,
            [TASKS_COLLECTION]: [confirmedTask, pendingTask],
          },
        }),
        saveSnapshot: async () => undefined,
        saveDelta: async () => undefined,
        clear: async () => undefined,
      },
    });
    await session.localReady;

    try {
      const immediate = await waitForConfirmedTaskNumber(session, "task-confirmed");
      expect(immediate).toEqual({
        number: 41,
        identifier: "PAY-41",
        workspaceKey: "PAY",
      });

      let settled = false;
      const pendingPromise = waitForConfirmedTaskNumber(session, "task-pending").then((result) => {
        settled = true;
        return result;
      });

      await Promise.resolve();
      expect(settled).toBe(false);

      // Simulate server backfilling confirmed number into local collection.
      session.getCollection(tasksCollectionDescriptor).applyOptimisticUpsert("mut-confirm", {
        ...pendingTask,
        number: 42,
        identifier: "PAY-42",
      });

      const resolved = await pendingPromise;
      expect(settled).toBe(true);
      expect(resolved).toEqual({
        number: 42,
        identifier: "PAY-42",
        workspaceKey: "PAY",
      });
    } finally {
      session.close();
    }
  });

  it("rejects waiting for pending number if aborted or deleted", async () => {
    const pendingTask = makeTask({
      id: "task-pending-abort",
      number: null,
      identifier: null,
      title: "Will abort",
    });
    const session = openWorkspaceSyncSession({
      workspaceId: "ws-pay",
      serviceOrigin: "https://api.sigo.sh",
      getToken: () => "tok",
      collections: TASK_SYNC_COLLECTIONS,
      indexedDB: null,
      broadcastChannel: null,
      autoReconnect: false,
      connectWebSocket: () => new Promise(() => undefined),
      storage: {
        loadInitialState: async () => ({
          seq: 1,
          workspaceKey: "PAY",
          role: "owner",
          collections: {
            [TASK_STATUSES_COLLECTION]: DEFAULT_TASK_STATUSES,
            [TASKS_COLLECTION]: [pendingTask],
          },
        }),
        saveSnapshot: async () => undefined,
        saveDelta: async () => undefined,
        clear: async () => undefined,
      },
    });
    await session.localReady;

    try {
      const controller = new AbortController();
      const promise = waitForConfirmedTaskNumber(session, "task-pending-abort", controller.signal);
      controller.abort();
      await expect(promise).rejects.toThrow(/abort/i);
    } finally {
      session.close();
    }
  });

  it("builds canonical Task share URLs preserving service query param", () => {
    expect(
      buildTaskShareUrl(
        "http://127.0.0.1:4173/ws-old/tasks/OLD-41?service=http%3A%2F%2F127.0.0.1%3A8787&workspaceSettings=general",
        "ws-pay",
        "PAY-41",
      ),
    ).toBe("http://127.0.0.1:4173/ws-pay/tasks/PAY-41?service=http%3A%2F%2F127.0.0.1%3A8787");
  });

  it("names the Service of a self-hosted site on its own origin", () => {
    expect(
      buildTaskShareUrl(
        "https://sigo.example/ws-pay/tasks?service=https%3A%2F%2Fsigo.example",
        "ws-pay",
        "PAY-41",
      ),
    ).toBe("https://sigo.example/ws-pay/tasks/PAY-41?service=https%3A%2F%2Fsigo.example");
  });

  it("shares a Document reply from Desktop and clears it when sharing a Task", () => {
    const link = buildWorkspaceResourceShareUrl(
      "sigo-app://web/",
      "ws-pay",
      { kind: "document", id: "checkout" },
      { serviceOrigin: "https://api.sigo.sh", documentComment: "first.reply" },
    );
    expect(link).toBe("https://sigo.sh/ws-pay/documents/checkout?comment=first.reply");
    expect(buildTaskShareUrl(link, "ws-pay", "PAY-41")).toBe("https://sigo.sh/ws-pay/tasks/PAY-41");
  });

  it("links to one comment, and drops the comment of the address it starts from", () => {
    const from = "https://sigo.sh/ws-pay/tasks/PAY-9?comment=old";
    expect(buildTaskShareUrl(from, "ws-pay", "PAY-41", { commentId: "c-7" })).toBe(
      "https://sigo.sh/ws-pay/tasks/PAY-41?comment=c-7",
    );
    expect(buildTaskShareUrl(from, "ws-pay", "PAY-41")).toBe("https://sigo.sh/ws-pay/tasks/PAY-41");
    expect(
      buildTaskShareUrl("sigo-app://web/", "ws-pay", "PAY-41", {
        commentId: "c-7",
        serviceOrigin: "https://api.sigo.sh",
      }),
    ).toBe("https://sigo.sh/ws-pay/tasks/PAY-41?comment=c-7");
  });

  it("parses markdown paragraphs, checklists, headings, lists, blockquotes, code blocks, and safe inline links", () => {
    const markdown = [
      "## Summary",
      "",
      "The pay button fails in **Safari 17** with `click` listener.",
      "",
      "- [x] Safari 17: pay window opens within 300 ms",
      "- [ ] VoiceOver reads the button label",
      "",
      "- Bullet one",
      "- Bullet two",
      "",
      "> Quote callout",
      "",
      "```ts",
      "const ok = true;",
      "```",
    ].join("\n");

    const blocks = parseMarkdownBlocks(markdown);
    expect(blocks).toEqual([
      { kind: "heading", level: 2, text: "Summary" },
      { kind: "paragraph", text: "The pay button fails in **Safari 17** with `click` listener." },
      {
        kind: "checklist",
        items: [
          { checked: true, text: "Safari 17: pay window opens within 300 ms" },
          { checked: false, text: "VoiceOver reads the button label" },
        ],
      },
      { kind: "unordered-list", items: ["Bullet one", "Bullet two"] },
      { kind: "blockquote", text: "Quote callout" },
      { kind: "code", language: "ts", code: "const ok = true;" },
    ]);

    expect(
      parseInlineMarkdown(
        "See [docs](https://sigo.sh/docs), [bad](javascript:alert(1)), **bold**, *italic*, and `code`.",
      ),
    ).toEqual([
      { kind: "text", text: "See " },
      { kind: "link", label: "docs", href: "https://sigo.sh/docs" },
      { kind: "text", text: ", bad, " },
      { kind: "strong", text: "bold" },
      { kind: "text", text: ", " },
      { kind: "em", text: "italic" },
      { kind: "text", text: ", and " },
      { kind: "code", text: "code" },
      { kind: "text", text: "." },
    ]);
  });

  it("formats detail dates and relative timestamps", () => {
    expect(formatTaskDetailDate(Date.UTC(2026, 11, 4, 15, 0, 0))).toBe("Dec 4");
    expect(formatTaskDetailRelativeTime(NOW - 10_000, NOW)).toBe("Just now");
    expect(formatTaskDetailRelativeTime(NOW - 9 * 60_000, NOW)).toBe("9m ago");
    expect(formatTaskDetailRelativeTime(NOW - 2 * 3_600_000, NOW)).toBe("2h ago");
    expect(formatTaskDetailRelativeTime(NOW - 86_400_000, NOW)).toBe("1d ago");
  });
});
