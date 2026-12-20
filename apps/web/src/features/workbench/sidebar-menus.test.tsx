import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, test, vi } from "vitest";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { ComputerSpace } from "./computer-spaces.ts";
import type { Computer } from "./computers.ts";
import { ComputerSpacesHeader } from "./sidebar-computer-header.tsx";
import type { SpaceMenuActions } from "./sidebar-space-menu.tsx";
import { SpaceRow } from "./sidebar-space-row.tsx";
import { WorkbenchContext, type Workbench } from "./workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

// Decision 0160: each sidebar level opens its own right-click menu; rows that can't be used stay with a note, and a
// footer under the Space menu says what the row leaves out.

function renderInWorkbench(ui: ReactNode) {
  const queryClient = createTestQueryClient();
  const workbench: Workbench = {
    client: { target: { via: "local", environmentId: "env-1" } } as unknown as EnvironmentClient,
    host: false,
    environmentId: "env-1",
    local: true,
    localEnvironmentId: "env-1",
    service: undefined,
    relayAccount: undefined,
  };
  const rootRoute = createRootRouteWithContext<{ host?: DesktopWorkbench }>()({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <WorkbenchContext.Provider value={workbench}>{ui}</WorkbenchContext.Provider>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/computers/env-1"] }),
    context: {},
  });
  render(
    <WorkbenchStoresProvider stores={createWorkbenchStores()}>
      <RouterProvider router={router} />
    </WorkbenchStoresProvider>,
  );
  return router;
}

const thisComputer: Computer = {
  environmentId: "env-1",
  name: "MacBook Pro",
  local: true,
  current: true,
  status: "online",
  approvalCode: undefined,
  directory: undefined,
};

const vps: Computer = { ...thisComputer, environmentId: "env-2", name: "vps-tokyo", local: false };

function header(overrides: Partial<Parameters<typeof ComputerSpacesHeader>[0]> = {}) {
  return (
    <ComputerSpacesHeader
      computer={thisComputer}
      status="online"
      cloudStatusLabel={undefined}
      cloudDotStatus="idle"
      entrySpace={undefined}
      targetReachable
      createPending={false}
      coresReady
      open
      onToggle={() => undefined}
      onOpenWorktrees={() => undefined}
      onAddSpace={() => undefined}
      {...overrides}
    />
  );
}

async function openComputerMenu(name: RegExp) {
  fireEvent.contextMenu(await screen.findByRole("button", { name }));
  return screen.findByRole("menu");
}

function items(menu: HTMLElement) {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

describe("computer row menu", () => {
  test("this computer: its own actions, then Computer settings… opening Settings › General", async () => {
    const onAddSpace = vi.fn();
    const router = renderInWorkbench(header({ onAddSpace }));
    const menu = await openComputerMenu(/^MacBook Pro/);
    expect(menu).toHaveAccessibleName("MacBook Pro");
    expect(items(menu)).toEqual(["New Space", "Collapse", "Computer settings…"]);
    // Every row carries an icon.
    for (const item of within(menu).getAllByRole("menuitem"))
      expect(item.querySelector("svg")).not.toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Computer settings…" }));
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ settings: "general" }),
    );
  });

  test("another offline computer keeps New Space with the reason and offers My computers", async () => {
    renderInWorkbench(header({ computer: { ...vps, status: "offline" }, status: "offline" }));
    const menu = await openComputerMenu(/^vps-tokyo/);
    const newSpace = within(menu).getByRole("menuitem", { name: /New Space/ });
    expect(newSpace).toHaveAttribute("data-disabled");
    expect(newSpace).toHaveTextContent("New SpaceOffline");
    expect(within(menu).getByRole("menuitem", { name: "Show in My computers" })).toBeVisible();
    expect(within(menu).queryByRole("menuitem", { name: /Computer settings/ })).toBeNull();
  });

  test("New Space without a core says so", async () => {
    renderInWorkbench(header({ computer: vps, coresReady: false }));
    const menu = await openComputerMenu(/^vps-tokyo/);
    expect(within(menu).getByRole("menuitem", { name: /New Space/ })).toHaveTextContent("No core");
  });

  test("the filter row says the opposite of the current filter and sets it", async () => {
    const onChange = vi.fn();
    renderInWorkbench(header({ filter: { only: false, onChange } }));
    const menu = await openComputerMenu(/^MacBook Pro/);
    expect(within(menu).queryByRole("menuitem", { name: "Show all computers" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Show only this computer" }));
    expect(onChange).toHaveBeenLastCalledWith("env-1");
  });

  test("filtered to this computer, the row offers all computers again", async () => {
    const onChange = vi.fn();
    renderInWorkbench(header({ filter: { only: true, onChange } }));
    const menu = await openComputerMenu(/^MacBook Pro/);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Show all computers" }));
    expect(onChange).toHaveBeenLastCalledWith("all");
  });

  test("a collapsed computer reads Expand and toggles", async () => {
    const onToggle = vi.fn();
    renderInWorkbench(header({ open: false, onToggle }));
    const menu = await openComputerMenu(/^MacBook Pro/);
    expect(within(menu).queryByRole("menuitem", { name: "Collapse" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Expand" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test("the row keeps the hover fill while its menu is open", async () => {
    renderInWorkbench(header());
    await openComputerMenu(/^MacBook Pro/);
    const row = document.querySelector('[data-slot="computer-row"]');
    expect(row).toHaveAttribute("data-state", "open");
    expect(row?.querySelector(":scope > button")).toHaveClass(
      "group-data-[state=open]/computer:bg-fill-hover",
    );
  });
});

function space(overrides: Partial<ComputerSpace> = {}): ComputerSpace {
  return {
    coreId: "core-1",
    spaceId: "space-1",
    name: "sigo",
    nested: false,
    folder: "/work/sigo",
    ...overrides,
  } as ComputerSpace;
}

function repository(branch: string, behind?: number) {
  return { path: "/work/sigo", branch, behind } as ComputerSpace["repository"];
}

function row(value: ComputerSpace, menu: Partial<SpaceMenuActions> = {}) {
  return (
    <SpaceRow
      environmentId="env-1"
      local
      space={value}
      status={undefined}
      moreNested={false}
      offline={false}
      current={false}
      menu={{
        renameNote: undefined,
        worktreeNote: undefined,
        parentName: undefined,
        onWorktrees: () => undefined,
        ...menu,
      }}
      onRename={() => undefined}
      onOpen={() => undefined}
    />
  );
}

async function openSpaceMenu(name: RegExp) {
  fireEvent.contextMenu(await screen.findByRole("button", { name }));
  return screen.findByRole("menu");
}

function footer() {
  return document.querySelector('[data-slot="context-menu-footer"]');
}

describe("Space row menu", () => {
  test("folder actions, then worktrees, then the branch and behind count in the footer", async () => {
    renderInWorkbench(row(space({ repository: repository("develop", 3) })));
    const menu = await openSpaceMenu(/^sigo/);
    expect(menu).toHaveAccessibleName("sigo");
    expect(items(menu)).toEqual(["Rename", "Copy path", "New worktree…", "Open worktree…"]);
    expect(footer()).toHaveTextContent("develop · 3 commits behind remote");
  });

  test("the footer names the default branch the row leaves out, and says 1 commit", async () => {
    renderInWorkbench(row(space({ repository: repository("main", 1) })));
    await openSpaceMenu(/^sigo/);
    expect(footer()).toHaveTextContent(/^main · 1 commit behind remote$/);
  });

  test("an up-to-date Space still names its branch", async () => {
    renderInWorkbench(row(space({ repository: repository("main") })));
    await openSpaceMenu(/^sigo/);
    expect(footer()).toHaveTextContent(/^main$/);
  });

  test("no footer and no trailing separator outside a Git repository", async () => {
    renderInWorkbench(row(space()));
    const menu = await openSpaceMenu(/^sigo/);
    expect(footer()).toBeNull();
    expect(menu.lastElementChild).toHaveAttribute("role", "menuitem");
  });

  test("outside a Git repository the worktree rows stay, with the reason", async () => {
    renderInWorkbench(row(space(), { worktreeNote: "Not a Git repository" }));
    const menu = await openSpaceMenu(/^sigo/);
    for (const name of [/New worktree/, /Open worktree/]) {
      const item = within(menu).getByRole("menuitem", { name });
      expect(item).toHaveAttribute("data-disabled");
      expect(item).toHaveTextContent("Not a Git repository");
    }
  });

  test("New worktree… opens the dialog for this Space once the menu has closed", async () => {
    const onWorktrees = vi.fn();
    renderInWorkbench(row(space({ repository: repository("main") }), { onWorktrees }));
    const menu = await openSpaceMenu(/^sigo/);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "New worktree…" }));
    await waitFor(() => expect(onWorktrees).toHaveBeenCalledWith(true));
  });

  test("Copy path copies the checkout root", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    renderInWorkbench(row(space({ repository: repository("main"), folder: "/work/sigo/apps" })));
    const menu = await openSpaceMenu(/^sigo/);
    await user.click(within(menu).getByRole("menuitem", { name: "Copy path" }));
    expect(writeText).toHaveBeenCalledWith("/work/sigo");
  });

  test("a worktree row has the folder actions and names its Space and full branch", async () => {
    renderInWorkbench(
      row(
        space({
          name: "calm-light",
          nested: true,
          repository: repository("design/calm-light"),
        }),
        { parentName: "sigo" },
      ),
    );
    const menu = await openSpaceMenu(/design\/calm-light/);
    expect(items(menu)).toEqual(["Rename", "Copy path"]);
    expect(footer()).toHaveTextContent("Worktree of sigo on design/calm-light");
  });

  test("Rename says why it can't be used", async () => {
    renderInWorkbench(row(space(), { renameNote: "Offline" }));
    const menu = await openSpaceMenu(/^sigo/);
    const rename = within(menu).getByRole("menuitem", { name: /Rename/ });
    expect(rename).toHaveAttribute("data-disabled");
    expect(rename).toHaveTextContent("RenameOffline");
  });
});
