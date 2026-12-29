import { createTestQueryClient } from "@sigo/state/testing";
import { NO_INBOX_MARK, type InboxEntry } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { AccountInboxContext, type AccountInbox } from "../../inbox/account-inbox.ts";
import { accountInboxView } from "../../inbox/inbox-view.ts";
import { Agents } from "./agents.tsx";

const at = (terminalId: string) => ({ environmentId: "mac", coreId: "core", terminalId });

function entry(terminalId: string, group: InboxEntry["group"], state: InboxEntry["state"]) {
  return {
    reference: at(terminalId),
    createdAt: 1,
    group,
    state,
    title: terminalId,
    agent: "claude",
    kind: null,
    message: null,
    progress: null,
    since: 10,
    turn: 1,
    parent: null,
    cwd: "/code/app",
    request: null,
    mark: NO_INBOX_MARK,
  } satisfies InboxEntry;
}

/** The list with these agents. The terminal in front is `front`. */
async function show(entries: InboxEntry[], front: string) {
  const inboxes = [
    {
      computer: { id: "mac", name: "Mac", online: true },
      inbox: { entries, fallback: null },
      connected: true,
      refused: undefined,
    },
  ];
  const inbox: AccountInbox = {
    inboxes,
    view: accountInboxView(inboxes, new Set(["mac"]), 20),
    devices: [],
    clientFor: () => {
      throw new Error("Nothing is asked here.");
    },
    waiting: [],
    now: 20,
    mark: () => undefined,
    decide: (approval) => Promise.resolve(approval),
  };
  const routeTree = createRootRoute({
    component: () => (
      <QueryClientProvider client={createTestQueryClient()}>
        <AccountInboxContext value={inbox}>
          <Agents
            service={new URL("https://sigo.example")}
            readable={[]}
            current={at(front)}
            onOpenApproval={() => undefined}
          />
        </AccountInboxContext>
      </QueryClientProvider>
    ),
  });
  const history = createMemoryHistory({ initialEntries: ["/"] });
  render(<RouterProvider router={createRouter({ routeTree, history })} />);
  await screen.findAllByText("Needs you");
}

const groups = () =>
  [...document.querySelectorAll('[data-slot="inbox-group"]')].map((group) =>
    group.getAttribute("aria-label"),
  );

test("Done stands above Working and shows only while an agent is in it (decision 0231)", async () => {
  await show([entry("t1", "active", "in_progress"), entry("t2", "done", "done")], "t1");
  expect(groups()).toEqual(["Needs you", "Done", "Working", "Idle"]);
  document.body.replaceChildren();
  await show([entry("t1", "active", "in_progress")], "t1");
  expect(groups()).toEqual(["Needs you", "Working", "Idle"]);
});

test("Idle stays folded for the agent in front, and only a person opens it (decision 0231)", async () => {
  await show([entry("t1", "idle", "idle")], "t1");
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Idle/ }));
  expect(screen.getByRole("link", { name: /t1/ })).toHaveAttribute("aria-current", "page");
});

test("the row of an agent has its menu at a right click (decision 0230)", async () => {
  await show([entry("t1", "active", "in_progress")], "t1");
  fireEvent.contextMenu(screen.getByRole("link", { name: /t1/ }));
  expect(await screen.findByRole("menuitem", { name: "Pin" })).toBeVisible();
});
