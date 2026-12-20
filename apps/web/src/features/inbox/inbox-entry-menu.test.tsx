import { createTestQueryClient } from "@sigo/state/testing";
import type { InboxEntry, InboxMark } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { WorkbenchContext, type Workbench } from "../workbench/workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench/workbench-stores.tsx";
import type { MarkEntry } from "./inbox-entry-menu.tsx";
import { GroupList } from "./inbox-sidebar-rows.tsx";

// Decision 0160: right-click on an Inbox row and its ⋯ button open the same menu; the read row says the opposite of the
// row's state, and Mute is a plain row with the note "Push only".

function entry(mark: Partial<InboxMark> = {}, group: InboxEntry["group"] = "attention") {
  return {
    reference: { environmentId: "env-1", coreId: "core-1", terminalId: "t-1" },
    createdAt: 1000,
    group,
    state: group === "attention" ? "needs_you" : "working",
    title: "Fix the login redirect",
    agent: "claude",
    kind: "turn",
    message: null,
    progress: null,
    since: 1500,
    turn: 2,
    parent: null,
    cwd: "/work/sigo",
    request: null,
    mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false, ...mark },
  } as unknown as InboxEntry;
}

function renderRow(value: InboxEntry, onMark: MarkEntry) {
  const workbench: Workbench = {
    client: { target: { via: "local", environmentId: "env-1" } } as unknown as EnvironmentClient,
    host: false,
    environmentId: "env-1",
    local: true,
    localEnvironmentId: "env-1",
    service: undefined,
    relayAccount: undefined,
  };
  const queryClient = createTestQueryClient();
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext.Provider value={workbench}>
          <GroupList
            section={{ group: value.group, rows: [{ entry: value, helpers: [] }] }}
            open
            onToggle={() => undefined}
            current={undefined}
            now={2000}
            onMark={onMark}
            onOpen={() => undefined}
            spaceNames={new Map()}
          />
        </WorkbenchContext.Provider>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/computers/env-1"] }),
  });
  render(
    <WorkbenchStoresProvider stores={createWorkbenchStores()}>
      <RouterProvider router={router} />
    </WorkbenchStoresProvider>,
  );
}

function items(menu: HTMLElement) {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

describe("Inbox row menu", () => {
  test("right-click and the ⋯ button open the same items", async () => {
    const user = userEvent.setup();
    const value = entry();
    renderRow(value, () => undefined);
    const row = await screen.findByRole("link", { name: /Fix the login redirect/ });

    fireEvent.contextMenu(row);
    const context = await screen.findByRole("menu", { name: "Fix the login redirect" });
    const fromContext = items(context);
    expect(fromContext).toEqual(["Mark as read", "Remind in 1 hour", "MutePush only"]);
    // The row keeps the hover fill while its menu is open.
    expect(row.parentElement).toHaveAttribute("data-state", "open");
    await user.keyboard("{Escape}");

    await user.click(
      screen.getByRole("button", { name: "More actions for Fix the login redirect" }),
    );
    // The dropdown is named by its ⋯ button.
    const dropdown = await screen.findByRole("menu", {
      name: "More actions for Fix the login redirect",
    });
    expect(items(dropdown)).toEqual(fromContext);
  });

  test("Mute is not a danger row, and the read row says the opposite of the row's state", async () => {
    const onMark = vi.fn<MarkEntry>();
    const value = entry({ read: true });
    renderRow(value, onMark);
    fireEvent.contextMenu(await screen.findByRole("link", { name: /Fix the login redirect/ }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: /^Mute/ })).not.toHaveAttribute(
      "data-variant",
      "destructive",
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Mark as unread" }));
    expect(onMark).toHaveBeenCalledWith(value, "unread");
  });

  test("a muted row offers Unmute, and no Pin until pinned rows are drawn", async () => {
    const onMark = vi.fn<MarkEntry>();
    const value = entry({ muted: true, pinned: true });
    renderRow(value, onMark);
    fireEvent.contextMenu(await screen.findByRole("link", { name: /Fix the login redirect/ }));
    const menu = await screen.findByRole("menu");
    expect(items(menu)).toEqual(["Mark as read", "Remind in 1 hour", "Unmute"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Unmute" }));
    expect(onMark).toHaveBeenCalledWith(value, "unmute");
  });

  test("Remind in 1 hour stays for a row that isn't waiting on you, with the reason", async () => {
    renderRow(entry({}, "active"), () => undefined);
    fireEvent.contextMenu(await screen.findByRole("link", { name: /Fix the login redirect/ }));
    const remind = within(await screen.findByRole("menu")).getByRole("menuitem", {
      name: /Remind in 1 hour/,
    });
    expect(remind).toHaveAttribute("data-disabled");
    expect(remind).toHaveTextContent("Needs you only");
  });
});
