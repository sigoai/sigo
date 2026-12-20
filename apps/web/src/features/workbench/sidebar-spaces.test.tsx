import { createTestQueryClient } from "@sigo/state/testing";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { describe, expect, test, vi } from "vitest";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { ComputerSpace } from "./computer-spaces.ts";
import type { Computer } from "./computers.ts";
import { ComputerSpacesHeader } from "./sidebar-computer-header.tsx";
import { SpaceRow } from "./sidebar-space-row.tsx";
import { ComputerSpaces } from "./sidebar-spaces.tsx";
import { WorkbenchContext, type Workbench } from "./workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

// Decision 0157: computers are collapsible parent rows with hover-only actions; Space rows carry a folder, truncate, and
// move the behind-remote count into the tooltip and the Space menu's footer (decision 0160).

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
}

const computer: Computer = {
  environmentId: "env-1",
  name: "MacBook Pro with a very long computer name",
  local: true,
  current: true,
  status: "online",
  approvalCode: undefined,
  directory: undefined,
};

function header(overrides: Partial<Parameters<typeof ComputerSpacesHeader>[0]> = {}) {
  return (
    <ComputerSpacesHeader
      computer={computer}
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

function space(overrides: Partial<ComputerSpace> = {}): ComputerSpace {
  return {
    coreId: "core-1",
    spaceId: "space-1",
    name: "acme-app",
    nested: false,
    ...overrides,
  } as ComputerSpace;
}

function row(value: ComputerSpace) {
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
      }}
      onRename={() => undefined}
      onOpen={() => undefined}
    />
  );
}

describe("computer parent row", () => {
  test("the whole row toggles its Spaces and the chevron turns when collapsed", () => {
    const onToggle = vi.fn();
    const { rerender } = render(header({ onToggle }), {
      wrapper: ({ children }) => (
        <WorkbenchStoresProvider stores={createWorkbenchStores()}>
          {children}
        </WorkbenchStoresProvider>
      ),
    });
    const toggle = screen.getByRole("button", { name: /^MacBook Pro/ });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    // The name truncates and the tooltip keeps it whole.
    expect(toggle).toHaveAttribute("title", computer.name);
    expect(screen.getByText(computer.name)).toHaveClass("truncate");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);

    expect(toggle.querySelector(":scope > svg")).not.toHaveClass("-rotate-90");
    rerender(header({ open: false }));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle.querySelector(":scope > svg")).toHaveClass("-rotate-90");
  });

  test("worktree entry and New Space show only on hover or keyboard focus", () => {
    render(header(), {
      wrapper: ({ children }) => (
        <WorkbenchStoresProvider stores={createWorkbenchStores()}>
          {children}
        </WorkbenchStoresProvider>
      ),
    });
    const actions = document.querySelector('[data-slot="computer-actions"]');
    // Transparent at rest; hover and keyboard focus show them left of the chevron without moving it; a touch screen
    // keeps them in the row.
    expect(actions).toHaveClass(
      "absolute",
      "right-5.5",
      "opacity-0",
      "group-hover/computer:opacity-100",
      "group-focus-within/computer:opacity-100",
      "pointer-coarse:static",
      "pointer-coarse:opacity-100",
    );
    expect(actions).not.toHaveClass("group-hover/computer:static");
    // Both stay focusable buttons outside the disclosure button.
    const toggle = screen.getByRole("button", { name: /^MacBook Pro/ });
    for (const name of ["New Space on this computer", "Open or create worktree"]) {
      const button = screen.getByRole("button", { name });
      expect(actions).toContainElement(button);
      expect(toggle).not.toContainElement(button);
    }
    expect(document.querySelector('[data-slot="computer-row"]')).toHaveClass("group/computer");
  });

  test("an offline computer says so before the chevron and has no actions", () => {
    const remote = { ...computer, local: false, status: "offline" as const };
    render(header({ status: "offline", computer: remote }), {
      wrapper: ({ children }) => (
        <WorkbenchStoresProvider stores={createWorkbenchStores()}>
          {children}
        </WorkbenchStoresProvider>
      ),
    });
    const toggle = screen.getByRole("button", { name: /Offline/ });
    const offline = toggle.querySelector('[data-slot="computer-offline"]');
    expect(offline).toHaveTextContent("Offline");
    expect(offline?.nextElementSibling?.tagName.toLowerCase()).toBe("svg");
    expect(document.querySelector('[data-slot="computer-actions"]')).toBeNull();
  });

  test("collapsing a computer hides its Spaces area and expanding brings it back", async () => {
    const directory = {
      environmentId: "env-1",
      cores: [],
    } as unknown as TerminalDirectory;
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <ComputerSpaces
          computer={{ ...computer, directory }}
          selected={undefined}
          open={open}
          onToggle={() => setOpen((value) => !value)}
        />
      );
    }
    renderInWorkbench(<Harness />);
    const toggle = await screen.findByRole("button", { name: /^MacBook Pro/ });
    expect(screen.getByText("No Spaces yet")).toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("No Spaces yet")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText("No Spaces yet")).toBeVisible();
  });
});

describe("Space row", () => {
  test("draws a folder, truncates the name and gives the full name, branch and behind count to the tooltip", async () => {
    renderInWorkbench(
      row(
        space({
          repository: { branch: "develop", behind: 3 } as ComputerSpace["repository"],
        }),
      ),
    );
    const link = await screen.findByRole("button", { name: /acme-app/ });
    expect(link).toHaveAttribute("title", "acme-app · develop · 3 commits behind remote");
    expect(screen.getByText("acme-app")).toHaveClass("truncate");
    expect(link.querySelector('[data-slot="space-branch"]')).toHaveTextContent("develop");
    expect(link.querySelector('[data-slot="space-behind"]')).toBeNull();
    expect(link.querySelector('[data-slot="initial-tile"]')).toBeNull();
    expect(link.querySelector("svg.lucide-folder")).not.toBeNull();
  });

  test("leaves out the default branch with no gap; the Space menu footer names it with the behind count", async () => {
    renderInWorkbench(
      row(space({ repository: { branch: "main", behind: 1 } as ComputerSpace["repository"] })),
    );
    const link = await screen.findByRole("button", { name: /acme-app/ });
    expect(link).toHaveAttribute("title", "acme-app · 1 commit behind remote");
    expect(link.querySelector('[data-slot="space-branch"]')).toBeNull();
    fireEvent.contextMenu(link);
    expect(await screen.findByText("main · 1 commit behind remote")).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  });

  test("a Space without a branch or behind count shows just its name in the tooltip", async () => {
    renderInWorkbench(row(space()));
    const link = await screen.findByRole("button", { name: /acme-app/ });
    expect(link).toHaveAttribute("title", "acme-app");
  });
});
