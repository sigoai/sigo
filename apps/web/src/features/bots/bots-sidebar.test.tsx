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

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { EnvironmentContext, type EnvironmentSession } from "../environment/environment-context.ts";
import type { DesktopWorkbench } from "../host/host-bridge.ts";
import { BotsSidebarContent } from "./bots-sidebar.tsx";

function renderInEnvironment(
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

  const session: EnvironmentSession = {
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
        <EnvironmentContext.Provider value={session}>{ui}</EnvironmentContext.Provider>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/computers/env-1"] }),
    context: { host },
  });

  render(<RouterProvider router={router} />);
  return { router };
}

describe("signed-out sidebar entries (DeskShell bots=signedOut)", () => {
  test("signed-out BotsSidebarContent renders no Bots and one Sign in to create Bots link to Settings -> Account", async () => {
    const { router } = renderInEnvironment(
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
    renderInEnvironment(
      <BotsSidebarContent bots={[]} selectedBotId={undefined} onNewBot={onNewBot} />,
    );

    const button = await screen.findByRole("button", { name: "New Bot" });
    fireEvent.click(button);
    expect(onNewBot).toHaveBeenCalledTimes(1);
  });
});
