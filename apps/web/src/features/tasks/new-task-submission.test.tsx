import { persistLocalCollabMarkdown } from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import { createTaskInputSchema } from "@sigo/tasks/contract";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { deferred } from "../../testing/deferred.ts";
import { clearNewTaskDraft, readNewTaskDraft } from "./task-draft-storage.ts";
import { createSeededSession, MEMBERS, WORKSPACE } from "./task-list-test-fixture.tsx";
import { WorkspaceNewTaskButton, WorkspaceTaskCapture } from "./workspace-task-bar-controls.tsx";
import { WorkspaceTasksSyncProvider } from "./workspace-tasks-sync-context.tsx";

vi.mock("@sigo/collab/client", async (original) => ({
  ...(await original<typeof import("@sigo/collab/client")>()),
  persistLocalCollabMarkdown: vi.fn(),
}));

it("keeps the draft and prevents creation until the description is saved", async () => {
  const { session } = await createSeededSession({ tasks: [] });
  const origin = "https://api.sigo.sh";
  const mutate = vi.spyOn(session, "mutate");
  const save = deferred<boolean>();
  vi.mocked(persistLocalCollabMarkdown).mockReturnValueOnce(save.promise);
  const user = userEvent.setup();
  try {
    render(
      <WorkspaceTasksSyncProvider
        workspace={WORKSPACE}
        members={MEMBERS}
        currentAccountId="acc-zio"
        sessionOverride={session}
        initialFirstLoad
      >
        <WorkspaceNewTaskButton />
        <WorkspaceTaskCapture />
      </WorkspaceTasksSyncProvider>,
    );
    await user.click(screen.getByRole("button", { name: "New Task" }));
    await user.type(screen.getByRole("textbox", { name: "Title" }), "Preserve this");
    fireEvent.paste(screen.getByRole("textbox", { name: "Description" }), {
      clipboardData: {
        files: [],
        items: [],
        getData: (type: string) => (type === "text/plain" ? "Keep the original text" : ""),
      },
    });
    await waitFor(() =>
      expect(readNewTaskDraft(origin, WORKSPACE.id)?.description).toContain(
        "Keep the original text",
      ),
    );
    await user.click(screen.getByRole("button", { name: /Create Task/ }));
    expect(persistLocalCollabMarkdown).toHaveBeenCalledOnce();
    expect(readNewTaskDraft(origin, WORKSPACE.id)?.title).toBe("Preserve this");
    expect(mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Create Task/ })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Title" }), {
      key: "Enter",
      metaKey: true,
    });
    expect(persistLocalCollabMarkdown).toHaveBeenCalledOnce();
    save.resolve(false);
    await screen.findByRole("alert");
    await waitFor(() => expect(screen.getByRole("button", { name: /Create Task/ })).toBeEnabled());
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("Preserve this");
    expect(mutate).not.toHaveBeenCalled();
    vi.mocked(persistLocalCollabMarkdown).mockRejectedValueOnce(new Error("Storage full"));
    await user.click(screen.getByRole("button", { name: /Create Task/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Create Task/ })).toBeEnabled());
    expect(readNewTaskDraft(origin, WORKSPACE.id)?.description).toContain("Keep the original text");
    expect(mutate).not.toHaveBeenCalled();
    vi.mocked(persistLocalCollabMarkdown).mockResolvedValueOnce(true);
    await user.click(screen.getByRole("button", { name: /Create Task/ }));
    await waitFor(() => expect(readNewTaskDraft(origin, WORKSPACE.id)).toBeNull());
    expect(mutate).toHaveBeenCalledOnce();
    const [workspaceId, roomId] = vi.mocked(persistLocalCollabMarkdown).mock.calls.at(-1)!;
    expect(workspaceId).toBe(WORKSPACE.id);
    const created = createTaskInputSchema.parse(mutate.mock.calls[0]![0].payload);
    expect(created).toMatchObject({ title: "Preserve this" });
    expect(roomId).toBe(formatTaskDescriptionRoomId(created.id));
  } finally {
    save.resolve(false);
    clearNewTaskDraft(origin, WORKSPACE.id);
    session.close();
  }
});
