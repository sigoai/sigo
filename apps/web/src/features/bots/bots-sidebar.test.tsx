import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { WorkbenchFooter } from "../workbench/workbench-chrome.tsx";
import { WorkbenchContext, type Workbench } from "../workbench/workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "../workbench/workbench-stores.tsx";
import { BotsSidebarContent } from "./bots-sidebar.tsx";

function renderInWorkbench(
  ui: React.ReactNode,
  {
    signedIn = false,
    desktop = {},
  }: { signedIn?: boolean; desktop?: Partial<DesktopWorkbench> } = {},
) {
  const queryClient = createTestQueryClient();
  const host = {
    titleBar: "native" as const,
    onAccountChange: () => () => undefined,
    account: async () =>
      signedIn
        ? {
            kind: "signed_in" as const,
            account: { name: "Ada Lovelace", email: "ada@example.com" },
            server: "api.sigo.sh",
            official: true,
            link: "linked" as const,
          }
        : {
            kind: "signed_out" as const,
            server: "api.sigo.sh",
            official: true,
            providers: ["github", "google"],
          },
    ...desktop,
  } as unknown as DesktopWorkbench;

  const workbench: Workbench = {
    client: { target: { via: "local", environmentId: "env-1" } } as unknown as EnvironmentClient,
    host: true,
    environmentId: "env-1",
    local: true,
    localEnvironmentId: "env-1",
    service: new URL("https://api.sigo.sh"),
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
    context: { host },
  });

  const stores = createWorkbenchStores();
  render(
    <WorkbenchStoresProvider stores={stores}>
      <RouterProvider router={router} />
    </WorkbenchStoresProvider>,
  );
  return { router };
}

describe("signed-out sidebar entries (DeskShell bots=signedOut)", () => {
  test("signed-out BotsSidebarContent renders no Bots and one Sign in to create Bots link to Settings -> Account", async () => {
    const { router } = renderInWorkbench(
      <BotsSidebarContent
        bots={[]}
        selectedBotId={undefined}
        signedOut
        onNewBot={() => undefined}
      />,
    );

    const link = await screen.findByRole("link", { name: "Sign in to create Bots" });
    expect(link).toBeVisible();
    expect(screen.queryByText("New Bot")).toBeNull();
    fireEvent.click(link);
    expect(router.state.location.search).toEqual({ settings: "account" });
  });

  test("local-only BotsSidebarContent keeps New Bot button calling onNewBot", async () => {
    const onNewBot = vi.fn();
    renderInWorkbench(
      <BotsSidebarContent bots={[]} selectedBotId={undefined} onNewBot={onNewBot} />,
    );

    const button = await screen.findByRole("button", { name: "New Bot" });
    fireEvent.click(button);
    expect(onNewBot).toHaveBeenCalledTimes(1);
  });

  test("signed-out WorkbenchFooter routes Add phone and Account and devices to Settings -> Account with no Workspaces entry", async () => {
    const { router } = renderInWorkbench(<WorkbenchFooter noticeCount={0} addPhone />);

    const addPhone = await screen.findByRole("link", { name: "Add phone" });
    expect(addPhone).toBeVisible();
    expect(screen.queryByRole("link", { name: "Workspaces" })).toBeNull();
    fireEvent.click(addPhone);
    expect(router.state.location.search).toEqual({ settings: "account" });

    const accountLink = screen.getByRole("link", { name: "Account and devices" });
    expect(accountLink).toBeVisible();
  });

  test("signed-in WorkbenchFooter shows Labs Workspaces and utilities with no account info, badging pending notices on Settings", async () => {
    const { router } = renderInWorkbench(<WorkbenchFooter noticeCount={2} addPhone />, {
      signedIn: true,
    });

    const workspacesLink = await screen.findByRole("link", { name: "Workspaces" });
    expect(workspacesLink).toBeVisible();
    expect(screen.getByRole("group", { name: "Labs" })).toContainElement(workspacesLink);
    expect(screen.getByRole("button", { name: "Add phone" })).toBeVisible();

    expect(screen.queryByText("Ada Lovelace")).toBeNull();
    expect(screen.queryByRole("link", { name: /Account and devices/ })).toBeNull();
    expect(document.querySelector('[data-slot="account-plan-badge"]')).toBeNull();

    const settingsLink = screen.getByRole("link", { name: "Settings, 2 pending device notices" });
    expect(settingsLink).toBeVisible();
    expect(settingsLink.querySelector('[data-slot="notice-dot"]')).not.toBeNull();
    fireEvent.click(settingsLink);
    expect(router.state.location.search).toEqual({ settings: "general" });
  });

  test.each([true, false])(
    "a degraded module of this computer puts a dot on Settings (signed in: %s)",
    async (signedIn) => {
      const hello = {
        protocolVersion: 1,
        appVersion: "1.2.3",
        features: [],
        degraded: [{ module: "bots_store", code: 4, message: "Damaged", recoveryAction: "" }],
      };
      renderInWorkbench(<WorkbenchFooter noticeCount={0} addPhone />, {
        signedIn,
        desktop: {
          onDaemonStateChange: () => () => undefined,
          daemon: {
            state: async () => ({ status: "connected", generation: 1, hello }),
            diagnostics: async () => ({ degraded: hello.degraded }),
          } as unknown as NonNullable<DesktopWorkbench["daemon"]>,
        },
      });

      const settings = await screen.findByRole("link", {
        name: "Settings, this computer needs attention",
      });
      expect(settings.querySelector('[data-slot="notice-dot"]')).not.toBeNull();
    },
  );
});
