import "fake-indexeddb/auto";
import { createTestQueryClient } from "@sigo/state/testing";
import { SyncMutationNotQueuedError } from "@sigo/sync-client";
import { DEFAULT_TASK_STATUSES, TASK_STATUSES_COLLECTION } from "@sigo/tasks/contract";
import { openWorkspaceSyncSession, projectsCollectionDescriptor } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, act } from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { useEffect, useState } from "react";
import { expect, it, vi } from "vitest";

import { MEMBERS, WORKSPACE } from "../../tasks/task-list-test-fixture.tsx";
import { WORKSPACE_SYNC_COLLECTIONS } from "../../tasks/workspace-sync-collections.ts";
import { WorkspaceTasksSyncProvider } from "../../tasks/workspace-tasks-sync-context.tsx";
import {
  WorkspaceProjectContent,
  WorkspaceNewProjectButton,
} from "./workspace-project-content.tsx";

const navigation = vi.hoisted(() => vi.fn<(id: string | undefined) => void>());
vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useNavigate:
    () =>
    ({ search }: { search: (previous: Record<string, unknown>) => Record<string, string> }) =>
      navigation(search({}).project),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

function View() {
  const [newOpen, setOpen] = useState(false);
  const [reference, setReference] = useState<string>();
  useEffect(() => {
    navigation.mockImplementation(setReference);
    return () => {
      navigation.mockReset();
    };
  }, []);
  const openNew = () => setOpen(true);
  return (
    <>
      {!newOpen && !reference && <WorkspaceNewProjectButton onClick={openNew} />}
      <WorkspaceProjectContent
        newOpen={newOpen}
        reference={reference}
        closeNew={() => setOpen(false)}
        openNew={openNew}
      />
    </>
  );
}

async function setup(indexedDB?: IDBFactory) {
  const enqueue = vi.fn(() => new Promise<never>(() => undefined));
  const session = openWorkspaceSyncSession({
    workspaceId: WORKSPACE.id,
    serviceOrigin: "https://api.sigo.sh",
    getToken: () => "test-token",
    collections: WORKSPACE_SYNC_COLLECTIONS,
    indexedDB: indexedDB ?? null,
    broadcastChannel: null,
    autoReconnect: false,
    connectWebSocket: () => new Promise(() => undefined),
    ...(!indexedDB && {
      storage: {
        loadInitialState: async () => ({
          seq: 1,
          workspaceKey: WORKSPACE.key,
          role: "owner",
          collections: { [TASK_STATUSES_COLLECTION]: DEFAULT_TASK_STATUSES },
        }),
        saveSnapshot: async () => undefined,
        saveDelta: async () => undefined,
        clear: async () => undefined,
      },
      outbox: { enqueue, pendingCount: () => 0 },
    }),
  });
  await session.localReady;
  const view = render(
    <QueryClientProvider client={createTestQueryClient()}>
      <WorkspaceTasksSyncProvider
        workspace={WORKSPACE}
        members={MEMBERS}
        sessionOverride={session}
        initialFirstLoad={false}
      >
        <View />
      </WorkspaceTasksSyncProvider>
    </QueryClientProvider>,
  );
  const open = () => {
    fireEvent.click(screen.getByRole("button", { name: "New Project" }));
    const goal = screen.getByRole("textbox", { name: "What should be true when it is done?" });
    expect(goal).toHaveFocus();
    return goal;
  };
  const projects = session.getCollection(projectsCollectionDescriptor);
  return {
    enqueue,
    open,
    projects,
    session,
    close: () => {
      view.unmount();
      session.close();
    },
  };
}

function write(goal: HTMLElement, value: string) {
  fireEvent.change(goal, { target: { value } });
  fireEvent.keyDown(goal, { key: "Enter" });
}

it("checks blank and invalid goals, IME, duplicate submissions, focus and editing", async () => {
  const { enqueue, open, projects, close } = await setup();
  try {
    const goal = open();
    for (const invalid of [" \t\n", "交付\n验收", "a".repeat(301)]) {
      write(goal, invalid);
      expect(screen.getByRole("alert")).toBeVisible();
      expect(goal).toHaveFocus();
      expect(enqueue).not.toHaveBeenCalled();
    }
    const value = "商户能用手机收款。客户能退款。";
    fireEvent.change(goal, { target: { value } });
    fireEvent.keyDown(goal, { key: "Enter", isComposing: true });
    fireEvent.keyDown(goal, { key: "Enter", keyCode: 229 });
    expect(enqueue).not.toHaveBeenCalled();
    const form = goal.closest("form");
    if (!form) throw new Error("Expected a form");
    await act(async () => {
      fireEvent.keyDown(goal, { key: "Enter" });
      fireEvent.submit(form);
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    const name = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Project name" });
    expect(name).toHaveFocus();
    expect(name.selectionStart).toBe(0);
    expect(name.selectionEnd).toBe(name.value.length);
    const project = projects.list()[0];
    if (!project) throw new Error("Expected a Project");
    expect(project).toMatchObject({
      summary: value,
      name: "商户能用手机收款",
      icon: "card",
      leadAccountId: "acc-zio",
      status: "planned",
    });
    write(name, "手机收款");
    expect(projects.get(project.id)?.name).toBe("手机收款");
    fireEvent.click(screen.getByRole("button", { name: "Add outcome" }));
    write(screen.getByRole("textbox", { name: "Outcome" }), "商家收到款项");
    expect(screen.getByText("商家收到款项")).toBeVisible();
  } finally {
    close();
  }
});

it("handles complex text, click submission, Escape and changes", async () => {
  const { enqueue, open, projects, close } = await setup();
  try {
    const before = open();
    fireEvent.keyDown(before, { key: "Escape", isComposing: true });
    expect(before).toHaveFocus();
    fireEvent.keyDown(before, { key: "Escape" });
    expect(screen.getByRole("button", { name: "New Project" })).toHaveFocus();
    const goal = open();
    const prefix = "界".repeat(119);
    const value = prefix + "🧾e\u0301" + "中文".repeat(88) + "a";
    expect(value.length).toBe(300);
    fireEvent.change(goal, { target: { value } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create Project" })));
    expect(projects.list()[0]).toMatchObject({ name: prefix, icon: "flag", summary: value });
    expect(enqueue).toHaveBeenCalledTimes(1);
    const name = screen.getByRole("textbox", { name: "Project name" });
    expect(name).toHaveFocus();
    expect(name).toHaveValue(prefix);
    write(name, "  ");
    expect(projects.list()[0]?.name).toBe(prefix);
    write(name, "修复");
    expect(projects.list()[0]?.name).toBe("修复");
  } finally {
    close();
  }
});

it("limits the goal to two sentences on creation and editing", async () => {
  const { open, projects, close } = await setup();
  try {
    const goal = open();
    const value = "商户能收款。客户能退款。账单能导出。";
    write(goal, value);
    expect(projects.size).toBe(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Keep the goal to two sentences.");
    expect(goal).toHaveFocus();
    await act(async () => write(goal, "Pay on mobile."));
    fireEvent.click(screen.getByRole("button", { name: "Edit Goal: Pay on mobile." }));
    const edit = screen.getByRole("textbox", { name: "Goal" });
    write(edit, value);
    expect(screen.getByText("Keep the goal to two sentences.")).toBeVisible();
    expect(projects.list()).toMatchObject([{ summary: "Pay on mobile." }]);
    expect(edit).toHaveValue(value);
  } finally {
    close();
  }
});

it("recovers the goal if local outbox storage fails", async () => {
  const { enqueue, open, projects, close } = await setup();
  try {
    const goal = open();
    const value = "商户能收款。";
    enqueue.mockRejectedValueOnce(new SyncMutationNotQueuedError(new Error("storage unavailable")));
    await act(async () => {
      write(goal, value);
    });
    expect(projects.size).toBe(0);
    expect(goal).toHaveValue(value);
    expect(goal).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent("Try again");
    expect(screen.queryByText(/Created /)).toBeNull();
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
    expect(enqueue).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.keyDown(goal, { key: "Enter" }));
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(projects.list()).toMatchObject([{ summary: value }]);
    expect(screen.getByRole("textbox", { name: "Project name" })).toHaveFocus();
  } finally {
    close();
  }
});

it("identifies a disallowed format character", async () => {
  const { open, projects, close } = await setup();
  try {
    const goal = open();
    write(goal, "👨‍👩‍👧能注册");
    expect(projects.size).toBe(0);
    expect(goal).toHaveFocus();
    expect(screen.getByRole("alert")).toHaveTextContent("format characters");
  } finally {
    close();
  }
});

it("rejects goals made of invisible characters", async () => {
  const { open, projects, close } = await setup();
  try {
    const goal = open();
    for (const value of ["\uFE0F", "\u034F \uFE0F"]) {
      write(goal, value);
      expect(projects.size).toBe(0);
      expect(goal).toHaveFocus();
      expect(screen.getByRole("alert")).toHaveTextContent("visible characters");
    }
  } finally {
    close();
  }
});

it("waits for the IndexedDB outbox before opening a Project and retries the same goal after a failed write", async () => {
  const { open, projects, session, close } = await setup(new IDBFactory());
  const put = vi.spyOn(IDBObjectStore.prototype, "put");
  try {
    put.mockImplementationOnce(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    const goal = open();
    const value = "Pay on mobile.";
    write(goal, value);
    expect(goal).toBeVisible();
    expect(screen.queryByText(/Created /)).toBeNull();
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    expect(projects.size).toBe(0);
    expect(goal).toHaveValue(value);
    expect(goal).toHaveFocus();
    fireEvent.keyDown(goal, { key: "Enter" });
    expect(await screen.findByRole("textbox", { name: "Project name" })).toHaveFocus();
    expect(projects.list()).toMatchObject([{ summary: value }]);
    await expect.poll(() => session.getPendingCount()).toBe(1);
  } finally {
    put.mockRestore();
    close();
  }
});
