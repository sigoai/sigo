import { createTestQueryClient } from "@sigo/state/testing";
import { taskDeliveriesCollectionDescriptor } from "@sigo/tasks/client";
import type { TaskDeliveryRow, TaskRow } from "@sigo/tasks/contract";
import type { WorkspaceRole } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { clearAllTaskCommentDrafts } from "./task-comment-drafts.ts";
import { TaskDetailView } from "./task-detail-view.tsx";
import {
  createSeededSession,
  makeTask,
  MEMBERS,
  NOW,
  WORKSPACE,
} from "./task-list-test-fixture.tsx";
import { WorkspaceTasksSyncProvider } from "./workspace-tasks-sync-context.tsx";

const open: WorkspaceSyncSession[] = [];
afterEach(() => {
  cleanup();
  for (const session of open.splice(0)) session.close();
  clearAllTaskCommentDrafts("https://api.sigo.sh");
});

function makeDelivery(overrides: Partial<TaskDeliveryRow> = {}): TaskDeliveryRow {
  return {
    id: "work-1",
    taskId: "t-1",
    revision: 1,
    environmentName: "MacBook Pro",
    agentName: "Codex",
    deliveredBy: "acc-zio",
    deliveredByName: "Zio",
    deliveredAt: NOW - 18 * 60_000,
    summary: "The button listens to **pointerup**.",
    findings: [
      { item: "Opens fast", finding: "met", note: "" },
      { item: "VoiceOver reads the price", finding: "not_verified", note: "No device." },
    ],
    checks: [],
    pullRequest: null,
    files: [],
    source: { kind: "no_repository" },
    decision: null,
    ...overrides,
  };
}

async function openTask(
  deliveries: readonly TaskDeliveryRow[],
  {
    role = "owner",
    offline = false,
    others = [],
    ...fields
  }: Partial<TaskRow> & { role?: WorkspaceRole; offline?: boolean; others?: TaskRow[] } = {},
) {
  const task = makeTask({
    id: "t-1",
    title: "Fix Safari pay click",
    number: 41,
    identifier: "PAY-41",
    statusId: "status_in_review",
    assignee: { kind: "member", accountId: "acc-zio" },
    descriptionMarkdown: "- [ ] Opens fast\n- [ ] VoiceOver reads the price",
    ...fields,
  });
  const { session, emitRejection } = await createSeededSession({
    tasks: [task, ...others],
    deliveries,
    role,
  });
  open.push(session);
  const mutate = vi.spyOn(session, "mutate");
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <WorkspaceTasksSyncProvider
        workspace={{ ...WORKSPACE, role }}
        members={MEMBERS}
        currentAccountId="acc-zio"
        sessionOverride={session}
        initialOffline={offline}
      >
        <TaskDetailView
          task={task}
          onOpenTask={onOpenTask}
          onCloseTask={vi.fn()}
          now={NOW}
          eventsOverride={[]}
        />
      </WorkspaceTasksSyncProvider>
    </QueryClientProvider>,
  );
  return { session, mutate, emitRejection };
}

const onOpenTask = vi.fn();
const card = (name: string | RegExp) => screen.findByRole("region", { name });
const sent = (mutate: { mock: { calls: unknown[][] } }) =>
  mutate.mock.calls
    .map(([input]) => input)
    .filter((input) => JSON.stringify(input).includes("decideDelivery"));

it("shows what the agent says apart from what Sigo recorded", async () => {
  await openTask([
    makeDelivery({
      pullRequest: "https://github.com/acme/checkout/pull/10812",
      checks: [{ name: "ci-ok", result: "failed", url: "https://ci.example/1" }],
      source: {
        kind: "recorded",
        branch: "fix/pay",
        commit: "3f9c2ab".padEnd(40, "0"),
        uncommitted: true,
        files: [{ path: "src/pay.ts", kind: "added", added: 3 }],
        totalFiles: 2,
        added: 3,
        removed: 1,
      },
    }),
  ]);
  const result = await screen.findByRole("region", { name: /^Result/ });
  // The description has the verdicts, in the order that the person wrote.
  expect(within(result).queryByRole("list", { name: "Checklist" })).toBeNull();
  const answered = within(screen.getByRole("list", { name: "Checklist" })).getAllByRole("listitem");
  expect(answered.map((item) => item.textContent)).toEqual([
    "Met: Opens fast",
    "VoiceOver reads the priceNot verifiedNo device.",
  ]);
  expect(screen.getByText("Checked by Codex in r1. 1 of 2 met")).toBeVisible();
  expect(within(result).getByRole("heading", { name: "What Codex says" })).toBeVisible();
  expect(within(result).getByRole("link", { name: "Open ci-ok" })).toHaveAttribute(
    "href",
    "https://ci.example/1",
  );
  expect(within(result).getByRole("link", { name: /Pull request/ })).toHaveTextContent(
    "acme/checkout#10812",
  );
  expect(result).toHaveTextContent("Branch fix/pay at 3f9c2ab, and changes that are not committed");
  await userEvent.click(within(result).getByRole("button", { name: /2 changed files/ }));
  expect(result).toHaveTextContent("src/pay.ts");
  expect(result).toHaveTextContent("And 1 more. The changes themselves stay on MacBook Pro.");
});

it("accepts the revision that was read, from the keyboard of the card", async () => {
  const { mutate } = await openTask([makeDelivery()]);
  const review = await card("r1 waits for your review");
  expect(review).toHaveTextContent("1 not verified");
  expect(review).toHaveFocus();
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  expect(sent(mutate)).toMatchObject([
    { payload: { taskId: "t-1", revision: 1, decision: "accepted" } },
  ]);
  await waitFor(() => expect(review).not.toBeInTheDocument());
  expect(screen.getByRole("region", { name: /^Result/ })).toHaveTextContent("r1, accepted by you");
});

it("keeps what was written until it is sent, and says when it waits for a connection", async () => {
  const { mutate } = await openTask([makeDelivery()], { offline: true });
  await userEvent.click(await screen.findByRole("button", { name: /^Request changes/ }));
  const field = screen.getByRole("textbox", { name: "What should change in r1?" });
  expect(field).toHaveFocus();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  await userEvent.type(field, "Keep the word Pay");
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(await card("r1 waits for your review")).toHaveFocus();
  await userEvent.click(screen.getByRole("button", { name: /^Request changes/ }));
  expect(screen.getByRole("textbox", { name: "What should change in r1?" })).toHaveValue(
    "Keep the word Pay",
  );
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  expect(sent(mutate)).toMatchObject([
    { payload: { revision: 1, decision: "changes_requested", feedback: "Keep the word Pay" } },
  ]);
  const asked = await card("You asked for changes");
  expect(asked).toHaveTextContent("It is sent when you are online.");
  expect(within(asked).queryByRole("button")).toBeNull();
});

it("gives a refused request back to the field with the reason", async () => {
  const { emitRejection } = await openTask([makeDelivery({ id: "work-2", revision: 2 })]);
  await card("r2 waits for your review");
  act(() =>
    emitRejection({
      mutationId: "m-1",
      type: "tasks.decideDelivery",
      payload: { taskId: "t-1", revision: 1, decision: "changes_requested", feedback: "Too slow" },
      code: "CONFLICT",
      reason: "r2 came in after r1. Look at it first.",
    }),
  );
  const field = await screen.findByRole("textbox", { name: "What should change in r2?" });
  expect(field).toHaveValue("Too slow");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Not sent. r2 came in after r1. Look at it first.",
  );
});

it.each([
  [
    { assignee: { kind: "member", accountId: "acc-mei" } },
    "r1 waits for Mei\u2019s review",
    ["Review it myself"],
  ],
  [
    { assignee: { kind: "member", accountId: "acc-mei" }, role: "guest" },
    "r1 waits for Mei\u2019s review",
    [],
  ],
  [{ assignee: null }, "Nobody is asked to review r1", ["Assign to me", "Assign to\u2026"]],
] as const)("asks nobody else to decide: %j", async (fields, title, buttons) => {
  await openTask([makeDelivery()], fields);
  const shown = await card(title);
  expect(
    within(shown)
      .queryAllByRole("button")
      .map((button) => button.textContent?.replace(/\u2318\u23ce|Ctrl \u23ce/, "")),
  ).toEqual(buttons);
});

it("gives the command for the next agent, and is quiet while one works", async () => {
  const decision = {
    kind: "changes_requested",
    accountId: "acc-zio",
    name: "Zio",
    at: NOW,
    feedback: "Keep the word Pay.\nRead the price after it.",
  } as const;
  await openTask([makeDelivery({ decision })], { statusId: "status_changes_requested" });
  const asked = await card("You asked for changes");
  expect(within(asked).getByRole("button", { name: /Copy command/ })).toHaveAttribute(
    "title",
    "sigo task start PAY-41",
  );
  cleanup();
  await openTask([makeDelivery({ decision })], {
    work: {
      id: "work-2",
      environmentId: "mac",
      environmentName: "MacBook Pro",
      agentName: "Codex",
      startedAt: NOW,
    },
  });
  expect(await screen.findByText(/Keep the word Pay/)).toBeVisible();
  expect(screen.queryByRole("region", { name: "You asked for changes" })).toBeNull();
});

it("does not let a newer result take the place of the one that is looked at", async () => {
  const { session, mutate } = await openTask([makeDelivery()]);
  await card("r1 waits for your review");
  const newer = makeDelivery({ id: "work-2", revision: 2, summary: "Another way." });
  act(() =>
    session
      .getPartition("t-1")
      .getCollection(taskDeliveriesCollectionDescriptor)
      .applyOptimisticUpsert("m-2", newer),
  );
  const look = await card("r2 came in after r1.");
  expect(within(look).queryByRole("button", { name: /^Accept/ })).toBeNull();
  await userEvent.click(within(look).getByRole("button", { name: /^Show r2/ }));
  const review = await card("r2 waits for your review");
  await userEvent.click(within(review).getByRole("button", { name: /^Accept/ }));
  expect(sent(mutate)).toMatchObject([{ payload: { revision: 2, decision: "accepted" } }]);
});

const mine = { assignee: { kind: "member", accountId: "acc-zio" } } as const;
const openResult = (unmet: number) => ({
  ...mine,
  parentTaskId: "t-1",
  statusId: "status_in_review",
  delivery: { revision: 1, state: "open" as const, unmet },
});

it("accepts the results below with the Task, and names those that are not all met", async () => {
  const { mutate } = await openTask([makeDelivery()], {
    others: [
      makeTask({
        id: "a",
        title: "Payment window",
        number: 42,
        identifier: "PAY-42",
        ...openResult(0),
      }),
      makeTask({ id: "b", title: "Refunds", number: 43, identifier: "PAY-43", ...openResult(2) }),
      // Nothing was delivered here, so Accept leaves it as it is.
      makeTask({
        id: "c",
        title: "Receipts",
        number: 44,
        identifier: "PAY-44",
        ...mine,
        parentTaskId: "t-1",
      }),
    ],
  });
  const review = await card("r1 waits for your review");
  expect(review).toHaveTextContent(
    "Accept also settles 2 sub-tasks. Not everything is met and verified in PAY-43.",
  );
  await userEvent.click(within(review).getByRole("button", { name: /^Accept/ }));
  expect(sent(mutate)).toMatchObject([
    {
      payload: {
        taskId: "t-1",
        decision: "accepted",
        includes: [
          { taskId: "a", revision: 1 },
          { taskId: "b", revision: 1 },
        ],
      },
    },
  ]);
});

it("does not ask about a result that is reviewed with the Task above, and can send it back", async () => {
  const parent = makeTask({
    id: "up",
    title: "Safari checkout fixes",
    number: 40,
    identifier: "PAY-40",
    ...mine,
    work: {
      id: "round",
      environmentId: "mac",
      environmentName: "MacBook Pro",
      agentName: "Codex",
      startedAt: NOW,
    },
  });
  const { mutate } = await openTask([makeDelivery()], { parentTaskId: "up", others: [parent] });
  const review = await card("r1 is reviewed with PAY-40");
  expect(within(review).queryByRole("button", { name: /^Accept/ })).toBeNull();
  await userEvent.click(within(review).getByRole("button", { name: "Open PAY-40" }));
  expect(onOpenTask).toHaveBeenCalledWith("PAY-40");
  await userEvent.click(within(review).getByRole("button", { name: /^Request changes/ }));
  await userEvent.type(
    screen.getByRole("textbox", { name: "What should change in r1?" }),
    "Keep the word Pay",
  );
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  expect(sent(mutate)).toMatchObject([
    { payload: { taskId: "t-1", decision: "changes_requested" } },
  ]);
});
