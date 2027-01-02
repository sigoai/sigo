import "fake-indexeddb/auto";
import { createTestQueryClient } from "@sigo/state/testing";
import { tasksCollectionDescriptor } from "@sigo/tasks/client";
import {
  DEFAULT_TASK_STATUSES,
  TASK_STATUSES_COLLECTION,
  TASKS_COLLECTION,
} from "@sigo/tasks/contract";
import { updateProjectOptimistically } from "@sigo/workspaces/client";
import {
  createWorkspaceProject,
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  PROJECT_OUTCOMES_COLLECTION,
  projectLinkReference,
  type ProjectOutcome,
  type ProjectEvent,
  type UpdateProjectInput,
} from "@sigo/workspaces/contract";
import {
  createIndexedDbWorkspaceStorage,
  openWorkspaceSyncSession,
} from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, cleanup, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { expect, it, vi, afterEach } from "vitest";

import { MEMBERS, NOW, WORKSPACE, makeTask } from "../../tasks/task-list-test-fixture.tsx";
import { WORKSPACE_SYNC_COLLECTIONS } from "../../tasks/workspace-sync-collections.ts";
import { WorkspaceTasksSyncProvider } from "../../tasks/workspace-tasks-sync-context.tsx";
import { WorkspaceProjectContent } from "./workspace-project-content.tsx";

const navigate =
  vi.fn<(options: { search: (previous: Record<string, unknown>) => unknown }) => void>();
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
  Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));

const project = createWorkspaceProject({ id: crypto.randomUUID(), name: "First" }, "acc-zio", NOW);
const other = createWorkspaceProject({ id: crypto.randomUUID(), name: "Second" }, "acc-zio", NOW);
function outcome(sentence: string, met = false): ProjectOutcome {
  return {
    id: crypto.randomUUID(),
    projectId: project.id,
    sentence,
    orderKey: sentence,
    note: null,
    metAt: met ? NOW : null,
    metBy: met ? "acc-zio" : null,
    deletedAt: null,
  };
}
const a = outcome("A", true);
const b = outcome("B");
function task(title: string, outcomeId: string | null, number: number) {
  return makeTask({
    id: crypto.randomUUID(),
    title,
    projectId: project.id,
    outcomeId,
    number,
    identifier: "PAY-" + number,
  });
}
const first = task("First Task", a.id, 1);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
let session: ReturnType<typeof openWorkspaceSyncSession>;
afterEach(() => {
  cleanup();
  session?.close();
  navigate.mockClear();
});
async function page(
  tasks = [first],
  outcomes = [a, b],
  indexedDB?: IDBFactory,
  events: ProjectEvent[] = [],
  role: "owner" | "member" = "owner",
) {
  const user = userEvent.setup();
  const accountId = role === "member" ? "acc-mei" : "acc-zio";
  const options = { workspaceId: WORKSPACE.id, serviceOrigin: "https://api.sigo.sh", accountId };
  const snapshot = {
    seq: 1,
    workspaceKey: WORKSPACE.key,
    role,
    collections: {
      [TASK_STATUSES_COLLECTION]: DEFAULT_TASK_STATUSES,
      [TASKS_COLLECTION]: tasks,
      [PROJECTS_COLLECTION]: [{ ...project, leadAccountId: accountId }, other],
      [PROJECT_EVENTS_COLLECTION]: events,
      [PROJECT_OUTCOMES_COLLECTION]: outcomes,
    },
  };
  if (indexedDB) {
    await createIndexedDbWorkspaceStorage({ ...options, indexedDB }).saveSnapshot(snapshot);
  }
  session = openWorkspaceSyncSession({
    ...options,
    getToken: () => "test-token",
    collections: WORKSPACE_SYNC_COLLECTIONS,
    indexedDB: indexedDB ?? null,
    broadcastChannel: null,
    autoReconnect: false,
    connectWebSocket: () => new Promise(() => undefined),
    ...(!indexedDB && {
      storage: {
        loadInitialState: async () => snapshot,
        saveSnapshot: async () => undefined,
        saveDelta: async () => undefined,
        clear: async () => undefined,
      },
      outbox: { enqueue: () => new Promise(() => undefined), pendingCount: () => 0 },
    }),
  });
  await session.localReady;
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <WorkspaceTasksSyncProvider
        workspace={{ ...WORKSPACE, role }}
        members={MEMBERS}
        currentAccountId={accountId}
        sessionOverride={session}
      >
        <WorkspaceProjectContent
          reference={projectLinkReference(project)}
          newOpen={false}
          closeNew={() => {}}
          openNew={() => {}}
        />
      </WorkspaceTasksSyncProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "First" });
  return user;
}

async function pauseProject(role: "owner" | "member" = "owner") {
  const user = await page([first], [a], new IDBFactory(), [], role);
  await user.click(button("Project actions"));
  await user.click(screen.getByRole("menuitem", { name: "Pause Project" }));
  await screen.findByRole("heading", { name: "Project paused" });
  await expect.poll(() => session.getPendingCount()).toBe(1);
  return user;
}

function applyProjectChange(patch: Omit<UpdateProjectInput, "id">) {
  act(() => {
    const change = updateProjectOptimistically(session, { id: project.id, ...patch });
    void change?.confirmed.catch(() => undefined);
  });
}

it("keeps the later finish and explains why the pause cannot be undone", async () => {
  const user = await pauseProject();
  applyProjectChange({ status: "completed" });
  await screen.findByRole("heading", { name: "Project finished" });
  await expect.poll(() => session.getPendingCount()).toBe(2);
  await user.click(button(/Undo/));
  expect(screen.getByRole("heading", { name: "Project finished" })).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Project status changed");
  expect(session.getPendingCount()).toBe(2);
});

it("does not queue a pause reversal after the lead changes", async () => {
  const user = await pauseProject("member");
  applyProjectChange({ leadAccountId: "acc-zio" });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Continue" })).toBeNull());
  await expect.poll(() => session.getPendingCount()).toBe(2);
  await user.click(button(/Undo/));
  expect(screen.getByRole("heading", { name: "Project paused" })).toBeVisible();
  expect(screen.getByRole("status")).toHaveTextContent("Project lead or a Workspace Owner");
  expect(session.getPendingCount()).toBe(2);
});

it("queues a regular pause reversal offline after a separate goal edit", async () => {
  const user = await pauseProject();
  applyProjectChange({ summary: "Keep receipts" });
  await screen.findByText("Keep receipts");
  await user.click(button(/Undo/));
  await screen.findByRole("button", { name: "Finish Project" });
  await expect.poll(() => session.getPendingCount()).toBe(3);
  expect(screen.getByText("Keep receipts")).toBeVisible();
});

async function openEvidence(user: ReturnType<typeof userEvent.setup>, kind: string) {
  await user.click(button("Outcome actions: A"));
  await user.click(screen.getByRole("menuitem", { name: "Add evidence..." }));
  await user.selectOptions(screen.getByLabelText("Evidence type"), kind);
}

it("shows both repository orders when adding a repository changes the default", async () => {
  const user = await page([first], [a, b], undefined, [
    {
      id: crypto.randomUUID(),
      projectId: project.id,
      kind: "repositories",
      actorAccountId: "acc-zio",
      actorName: "Zio",
      fromValue: JSON.stringify(["github.com/acme/pay", "github.com/acme/ledger"]),
      toValue: JSON.stringify([
        "github.com/acme/ledger",
        "github.com/acme/pay",
        "github.com/acme/receipts",
      ]),
      createdAt: NOW,
    },
  ]);
  await user.click(button("Project actions"));
  await user.click(screen.getByRole("menuitem", { name: "Activity" }));
  const activity = await screen.findByRole("complementary", { name: "Activity" });
  expect(within(activity).getByRole("listitem")).toHaveTextContent(
    "from github.com/acme/pay (default), github.com/acme/ledger to github.com/acme/ledger (default), github.com/acme/pay, github.com/acme/receipts",
  );
});

it("shows recorded lead names, role changes and positions after the roster changes", async () => {
  const previous = { ...a, orderKey: "a" };
  const next = { ...a, orderKey: "b" };
  const event = {
    projectId: project.id,
    actorAccountId: "acc-zio",
    actorName: "Zio",
    createdAt: NOW,
  };
  const user = await page([first], [a, b], undefined, [
    {
      ...event,
      id: crypto.randomUUID(),
      kind: "lead",
      fromValue: "gone",
      toValue: "acc-mei",
      details: { kind: "lead", fromName: "Leen", toName: "Mei" },
    },
    {
      ...event,
      actorAccountId: null,
      actorName: null,
      id: crypto.randomUUID(),
      kind: "lead",
      fromValue: "acc-mei",
      toValue: null,
      details: { kind: "lead", fromName: "Mei", toName: null, reason: "demoted" },
    },
    {
      ...event,
      id: crypto.randomUUID(),
      kind: "outcome_moved",
      fromValue: JSON.stringify(previous),
      toValue: JSON.stringify(next),
      details: { kind: "move", from: 1, to: 2 },
    },
    {
      ...event,
      id: crypto.randomUUID(),
      kind: "outcome_moved",
      fromValue: JSON.stringify(next),
      toValue: JSON.stringify(previous),
    },
  ]);
  await user.click(button("Project actions"));
  await user.click(screen.getByRole("menuitem", { name: "Activity" }));
  const activity = await screen.findByRole("complementary", { name: "Activity" });
  expect(activity).toHaveTextContent("Changed the lead from Leen to Mei");
  expect(activity).toHaveTextContent("Cleared the lead when Mei became a Guest");
  expect(activity).toHaveTextContent("Moved the outcome A from position 1 to 2");
  expect(within(activity).getByText("Moved the outcome A")).toBeVisible();
});

it("returns focus to Project actions when Escape restores About", async () => {
  const user = await page();
  const trigger = button("Project actions");
  await user.click(trigger);
  await user.click(screen.getByRole("menuitem", { name: "Activity" }));
  const activity = await screen.findByRole("complementary", { name: "Activity" });
  await waitFor(() => expect(activity).toHaveFocus());
  await user.keyboard("{Escape}");
  expect(screen.getByRole("complementary", { name: "About this Project" })).toBeVisible();
  expect(trigger).toHaveFocus();
});

it("keeps the short PR label while distinguishing link targets and removal controls", async () => {
  const base = "https://github.com/acme/pay/pull/412";
  const suffixes = ["", "#issuecomment-1", "#issuecomment-2", "?diff=split#files"];
  const events: ProjectEvent[] = suffixes.map((suffix) => ({
    id: crypto.randomUUID(),
    projectId: project.id,
    kind: "evidence_added",
    actorAccountId: "acc-zio",
    actorName: "Zio",
    fromValue: null,
    toValue: JSON.stringify({
      id: crypto.randomUUID(),
      projectId: project.id,
      outcomeId: a.id,
      kind: "link",
      url: base + suffix,
      createdAt: NOW,
      createdBy: "acc-zio",
    }),
    createdAt: NOW,
  }));
  const user = await page([first], [a, b], undefined, events);
  for (const suffix of suffixes) {
    const url = base + suffix;
    await openEvidence(user, "link");
    await user.type(screen.getByLabelText("Link"), url);
    await user.click(button("Add evidence"));
    const label = "acme/pay · PR 412" + suffix;
    expect(screen.getByRole("link", { name: label })).toHaveAttribute("href", url);
    expect(button("Remove evidence: " + label)).toBeInTheDocument();
  }
  await user.click(button("Project actions"));
  await user.click(screen.getByRole("menuitem", { name: "Activity" }));
  const activity = screen.getByRole("complementary", { name: "Activity" });
  for (const suffix of suffixes.slice(1)) expect(activity).toHaveTextContent(suffix);
});

it("keeps a check editable after a failed offline write and queues one retry", async () => {
  const user = await page([first], [a, b], new IDBFactory());
  await openEvidence(user, "check");
  const command = screen.getByLabelText("Command");
  const summary = screen.getByLabelText("Result summary");
  await user.type(command, "pnpm test");
  await user.type(summary, "All passed");
  const put = vi.spyOn(IDBObjectStore.prototype, "put");
  try {
    put.mockImplementationOnce(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    await user.click(button("Add evidence"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again");
    expect(command).toHaveValue("pnpm test");
    expect(summary).toHaveValue("All passed");
    expect(summary).toBeEnabled();
    expect(session.getPendingCount()).toBe(0);
    expect(screen.queryByRole("list", { name: "Evidence" })).toBeNull();
    const form = command.closest("form");
    if (!form) throw new Error("Expected an evidence form.");
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await expect.poll(() => session.getPendingCount()).toBe(1);
    expect(screen.getByRole("list", { name: "Evidence" })).toHaveTextContent("All passed");
    expect(screen.getAllByRole("button", { name: "Remove evidence: pnpm test" })).toHaveLength(1);
  } finally {
    put.mockRestore();
  }
});

function failNextWrite() {
  const put = vi.spyOn(IDBObjectStore.prototype, "put");
  put.mockImplementationOnce(() => {
    throw new DOMException("Storage full", "QuotaExceededError");
  });
  return put;
}

it.each(["add", "edit", "task", "note"])(
  "keeps the %s draft on quota failure and queues one retry",
  async (kind) => {
    const user = await page([first], [a, b], new IDBFactory());
    if (kind === "add") await user.click(button("Add outcome"));
    else {
      await user.click(button("Outcome actions: A"));
      const name = kind === "edit" ? "Edit" : kind === "task" ? "Add Task" : "Not met yet";
      await user.click(screen.getByRole("menuitem", { name }));
    }
    const label = kind === "task" ? "Task title" : kind === "note" ? "What is missing?" : "Outcome";
    const field = await screen.findByRole("textbox", { name: label });
    const text = "验证退款结果";
    await user.clear(field);
    await user.type(field, text);
    const pending = kind === "note" ? 1 : 0;
    await expect.poll(() => session.getPendingCount()).toBe(pending);
    const put = failNextWrite();
    try {
      await user.keyboard("{Enter}");
      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Try again"));
      expect(field).toHaveValue(text);
      expect(field).toHaveFocus();
      expect(session.getPendingCount()).toBe(pending);
      fireEvent.keyDown(field, { key: "Enter" });
      fireEvent.keyDown(field, { key: "Enter" });
      await waitFor(() => expect(field).not.toBeInTheDocument());
      await expect.poll(() => session.getPendingCount()).toBe(pending + 1);
      expect(screen.getAllByText(text)).toHaveLength(1);
    } finally {
      put.mockRestore();
    }
  },
);

it("restores evidence after a failed removal and allows retry", async () => {
  const user = await page([first], [a, b], new IDBFactory());
  await openEvidence(user, "check");
  await user.type(screen.getByLabelText("Command"), "pnpm test");
  await user.type(screen.getByLabelText("Result summary"), "All passed");
  await user.click(button("Add evidence"));
  await expect.poll(() => session.getPendingCount()).toBe(1);
  const remove = "Remove evidence: pnpm test";
  const put = failNextWrite();
  try {
    await user.click(button(remove));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Try again"));
    expect(session.getPendingCount()).toBe(1);
    await user.click(button(remove));
    await expect.poll(() => session.getPendingCount()).toBe(2);
    expect(screen.queryByRole("list", { name: "Evidence" })).toBeNull();
  } finally {
    put.mockRestore();
  }
});

it("undoes a move to Not sorted yet after removing the original outcome offline", async () => {
  const child = { ...task("Child", a.id, 2), parentTaskId: first.id, subTaskOrderKey: "aV" };
  const unrelated = task("Other Task", b.id, 3);
  const user = await page([first, child, unrelated]);
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const placement = () => [first, child, unrelated].map(({ id }) => tasks.get(id)?.outcomeId);
  await user.click(button("Outcome actions: A"));
  await user.click(screen.getByRole("menuitem", { name: "Remove" }));
  expect(placement()).toEqual([null, null, b.id]);
  await user.click(button("Task actions: First Task"));
  screen.getByRole("menuitem", { name: "Move to..." }).focus();
  await user.keyboard("{ArrowRight}");
  expect(await screen.findByRole("menuitem", { name: "B" })).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(placement()).toEqual([b.id, b.id, b.id]);
  await user.click(button(/Undo/));
  expect(placement()).toEqual([null, null, b.id]);
  const unsorted = screen.getByRole("region", { name: "Not sorted yet" });
  expect(unsorted).toHaveTextContent("First Task");
  expect(unsorted).toHaveTextContent("Child");
});

it("keeps a single row in the tab order when waiting Tasks fold", async () => {
  const tasks = Array.from({ length: 6 }, (_, i) => task("Waiting " + i, a.id, i + 1));
  const user = await page(tasks);
  const group = screen.getByRole("group", { name: "Outcomes and Tasks" });
  const stops = () =>
    within(group)
      .getAllByRole("button")
      .filter((element) => element.tabIndex === 0);
  const outcome = button(/^A\s*Met$/);
  expect(stops()).toEqual([outcome, button("Add outcome")]);
  await user.click(button("6 more wait"));
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(button("Waiting 1")).toHaveFocus();
  await user.click(button("Hide waiting Tasks"));
  expect(stops()).toEqual([outcome, button("Add outcome")]);
  expect(outcome).toHaveFocus();
  await user.keyboard("{ArrowRight}{ArrowDown}");
  expect(button("Waiting 0")).toHaveFocus();
  await user.keyboard("{ArrowLeft}");
  expect(outcome).toHaveFocus();
  expect(screen.queryByRole("button", { name: "Waiting 0" })).toBeNull();
});

it.each([
  ["paused", "Project paused"],
  ["completed", "Project finished"],
  ["canceled", "Project canceled"],
] as const)("lets a Member explain a reopened outcome on a %s Project", async (status, heading) => {
  const user = await page([first], [a, b], new IDBFactory(), [], "member");
  applyProjectChange({ status, leadAccountId: "acc-zio" });
  await screen.findByRole("heading", { name: heading });
  await user.click(button("Outcome actions: A"));
  await user.click(screen.getByRole("menuitem", { name: "Not met yet" }));
  const section = screen.getByRole("region", { name: "A" });
  const field = await within(section).findByRole("textbox", { name: "What is missing?" });
  expect(field).toHaveFocus();
  expect(screen.getByRole("heading", { name: heading })).toBeVisible();
  await user.type(field, "Missing refund test{Enter}");
  await waitFor(() => expect(field).not.toBeInTheDocument());
  expect(section).toHaveTextContent("Missing refund test");
  await user.click(button(/Undo/));
  expect(button(/^A\s*Met$/)).toHaveFocus();
  expect(screen.getByRole("heading", { name: heading })).toBeVisible();
});

it("preserves a reopen draft when another outcome is reopened", async () => {
  const user = await page([first], [a, { ...b, metAt: NOW, metBy: "acc-zio" }]);
  await user.click(button("Outcome actions: A"));
  await user.click(screen.getByRole("menuitem", { name: "Not met yet" }));
  const field = await screen.findByRole("textbox", { name: "What is missing?" });
  expect(field).toHaveFocus();
  await user.type(field, "缺少退款测试");
  await user.click(button("Outcome actions: B"));
  await user.click(screen.getByRole("menuitem", { name: "Not met yet" }));
  await waitFor(() =>
    expect(screen.getByRole("textbox", { name: "What is missing?" })).toHaveValue(""),
  );
  await user.click(button(/Undo/));
  expect(button(/^B\s*Met$/)).toBeVisible();
  const restored = screen.getByRole("textbox", { name: "What is missing?" });
  expect(restored).toHaveValue("缺少退款测试");
  await user.click(button("Add note"));
  expect(screen.getByRole("region", { name: "A" })).toHaveTextContent("缺少退款测试");
});
it("follows a task to its new Project when using its breadcrumb", async () => {
  const user = await page();
  await user.click(button("First Task"));
  await user.click(button("Project: First"));
  await user.click(screen.getByRole("menuitemradio", { name: "Second" }));
  const crumb = within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("button", {
    name: "Second",
  });
  await user.click(crumb);
  expect(navigate.mock.lastCall?.[0].search({})).toMatchObject({
    project: projectLinkReference(other),
  });
});
it.each(['a"b', a.id])("opens the Task row and returns focus for ID %s", async (id) => {
  const user = await page([{ ...first, id }]);
  const taskRow = button("First Task");
  const outcomeRow = button(/^A\s*Met$/);
  outcomeRow.focus();
  await user.keyboard("{ArrowDown}");
  expect(taskRow).toHaveFocus();
  expect(taskRow.tabIndex).toBe(0);
  expect(outcomeRow.tabIndex).toBe(-1);
  for (const open of [() => user.keyboard("{Enter}"), () => user.click(taskRow)]) {
    await open();
    const panel = await screen.findByRole("complementary", { name: "Task" });
    expect(panel).toHaveTextContent("First Task");
    await user.keyboard("{Escape}");
    expect(taskRow).toHaveFocus();
  }
});

it("restores the row after opening Task from its menu", async () => {
  const user = await page();
  button("First Task").focus();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await waitFor(() => expect(screen.getByRole("complementary", { name: "Task" })).toHaveFocus());
  await user.keyboard("{Escape}");
  expect(button("First Task")).toHaveFocus();
});
it("restores the row after a note is saved and the reopen action is undone", async () => {
  const user = await page();
  await user.click(button("Outcome actions: A"));
  await user.click(screen.getByRole("menuitem", { name: "Not met yet" }));
  const field = await screen.findByRole("textbox", { name: "What is missing?" });
  await user.type(field, "缺少退款测试{Enter}");
  expect(screen.getByText("缺少退款测试")).toBeVisible();
  await user.click(button(/Undo/));
  expect(button(/^A\s*Met$/)).toHaveFocus();
});

it("keeps a decision editable when the offline outbox is full and queues only one retry", async () => {
  const user = await page([first], [a, b], new IDBFactory());
  await user.click(button("About"));
  await user.click(button("Add a decision"));
  const field = screen.getByRole("textbox", { name: "What was decided?" });
  const text = "每笔退款单独结算";
  await user.type(field, text);
  const put = vi.spyOn(IDBObjectStore.prototype, "put");
  try {
    put.mockImplementationOnce(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("status")).toHaveTextContent("Try again");
    expect(field).toHaveValue(text);
    expect(field).toHaveFocus();
    expect(session.getPendingCount()).toBe(0);
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(field).not.toBeInTheDocument());
    await expect.poll(() => session.getPendingCount()).toBe(1);
    expect(button("Decision actions: " + text)).toBeVisible();
    expect(button("Add a decision")).toHaveFocus();
  } finally {
    put.mockRestore();
  }
});
