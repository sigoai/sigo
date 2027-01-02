import { openCollabDocument } from "@sigo/collab/client";
import { COLLAB_MAX_STATE_BYTES, formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import type { TaskRow } from "@sigo/tasks/contract";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { TaskCollabDescriptionEditor } from "./task-collab-description-editor.tsx";
import { filterSlashBlockItems } from "./task-slash-menu.tsx";

const SAMPLE_TASK: TaskRow = {
  id: "task-pay-41",
  number: 41,
  identifier: "PAY-41",
  title: "Fix Safari pay click",
  statusId: "status_in_review",
  priority: "high",
  assignee: { kind: "member", accountId: "acc-mei" },
  dueDate: "2026-12-12",
  descriptionMarkdown:
    "The pay button does not respond in Safari.\n\n- [ ] Reproduce in Safari 17\n- [x] Verify Chrome",
  descriptionSource: "markdown",
  projectId: null,
  outcomeId: null,
  parentTaskId: null,
  subTaskOrderKey: null,
  manualOrderKey: "aV",
  labelIds: [],
  createdBy: "acc-mei",
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
  deletedAt: null,
  deletedBy: null,
};

describe("TaskCollabDescriptionEditor", () => {
  afterEach(() => {
    cleanup();
  });

  it("exposes all 14 M1 block items in slash menu and filters by name, description, shortcut, and keywords", () => {
    expect(filterSlashBlockItems("").map((i) => i.id)).toEqual([
      "paragraph",
      "heading-1",
      "heading-2",
      "heading-3",
      "bullet-list",
      "ordered-list",
      "todo",
      "toggle",
      "quote",
      "callout",
      "code",
      "divider",
      "image",
      "table",
    ]);
    expect(filterSlashBlockItems("check").map((i) => i.id)).toEqual(["todo"]);
    expect(filterSlashBlockItems("bullet").map((i) => i.id)).toEqual(["bullet-list"]);
    expect(filterSlashBlockItems("num").map((i) => i.id)).toEqual(["ordered-list"]);
    expect(filterSlashBlockItems("toggle").map((i) => i.id)).toEqual(["toggle"]);
    expect(filterSlashBlockItems("callout").map((i) => i.id)).toEqual(["callout"]);
    expect(filterSlashBlockItems("table").map((i) => i.id)).toEqual(["table"]);
    expect(filterSlashBlockItems("img", { includeImage: false })).toEqual([]);
  });

  it("renders interactive checklist checkboxes from Yjs and toggles - [ ] / - [x] in markdown", async () => {
    const session = openCollabDocument({
      workspaceId: "ws-pay",
      roomId: formatTaskDescriptionRoomId(SAMPLE_TASK.id),
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "token",
      online: false,
      persistence: false,
      user: { name: "Leen", color: "var(--label-violet)" },
    });
    await session.localReady;
    session.setMarkdown("Overview line\n\n- [ ] Safari check\n- [x] Chrome check");

    render(
      <TaskCollabDescriptionEditor
        workspaceId="ws-pay"
        serviceOrigin="https://api.sigo.test"
        task={SAMPLE_TASK}
        isClosedTask={false}
        isOffline={false}
        readOnly={false}
        getToken={async () => "token"}
        currentUser={{ accountId: "acc-leen", name: "Leen" }}
        sessionOverride={session}
      />,
    );

    const checkboxes = await screen.findAllByRole("checkbox");
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]).not.toBeChecked();
    expect(checkboxes[1]).toBeChecked();

    fireEvent.click(checkboxes[0]!);
    await waitFor(() => {
      expect(session.getMarkdown()).toContain("- [x] Safari check");
      expect(session.getMarkdown()).toContain("- [x] Chrome check");
    });

    await session.destroy();
  });

  it("shows read-only markdown with offline notice for an unprefetched closed Task while offline", async () => {
    const closedTask: TaskRow = {
      ...SAMPLE_TASK,
      id: "task-closed-1",
      statusId: "status_accepted",
    };

    render(
      <TaskCollabDescriptionEditor
        workspaceId="ws-pay"
        serviceOrigin="https://api.sigo.test"
        task={closedTask}
        isClosedTask
        isOffline
        readOnly={false}
        getToken={async () => "token"}
        currentUser={{ accountId: "acc-leen", name: "Leen" }}
      />,
    );

    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(
      "Offline · Open this closed Task online once before editing its description offline.",
    );
    expect(screen.getByText("The pay button does not respond in Safari.")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
  });

  it("renders uploading placeholder card and size-limit warning when exceeding 512 KB", async () => {
    const session = openCollabDocument({
      workspaceId: "ws-pay",
      roomId: formatTaskDescriptionRoomId("task-cap-1"),
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "token",
      online: false,
      persistence: false,
      user: { name: "Leen", color: "var(--label-violet)" },
    });
    await session.localReady;

    render(
      <TaskCollabDescriptionEditor
        workspaceId="ws-pay"
        serviceOrigin="https://api.sigo.test"
        task={{ ...SAMPLE_TASK, id: "task-cap-1" }}
        isClosedTask={false}
        isOffline={false}
        readOnly={false}
        getToken={async () => "token"}
        currentUser={{ accountId: "acc-leen", name: "Leen" }}
        sessionOverride={session}
        initialUploads={[{ id: "u1", filename: "safari-17-trace.png", percent: 64 }]}
      />,
    );

    const uploadingFigure = await screen.findByRole("figure", {
      name: "safari-17-trace.png, uploading, 64 percent",
    });
    expect(uploadingFigure).toHaveAttribute("aria-busy", "true");
    expect(uploadingFigure).toHaveTextContent("Uploading 64%");

    // Simulate a paste exceeding 512 KB -> warning alert shown immediately without silent drop.
    const textbox = screen.getByRole("textbox", { name: "Description" });
    const hugeText = "a".repeat(COLLAB_MAX_STATE_BYTES + 128);
    fireEvent.paste(textbox, {
      clipboardData: {
        files: [],
        items: [],
        getData: (type: string) => (type === "text/plain" ? hugeText : ""),
      },
    });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("512 KB");

    await session.destroy();
  });
});
