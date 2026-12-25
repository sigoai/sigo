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
import { BotsSidebarContent } from "./bots-sidebar.tsx";

function renderInEnvironment(ui: React.ReactNode) {
  const queryClient = createTestQueryClient();

  const session: EnvironmentSession = {
    client: { target: { via: "local", environmentId: "env-1" } } as unknown as EnvironmentClient,
    host: true,
    environmentId: "env-1",
    local: true,
    localEnvironmentId: "env-1",
    service: new URL("https://api.sigo.sh"),
    relayAccount: undefined,
  };

  const rootRoute = createRootRouteWithContext<Record<string, never>>()({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <EnvironmentContext.Provider value={session}>{ui}</EnvironmentContext.Provider>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: {},
  });

  render(<RouterProvider router={router} />);
  return { router };
}

describe("signed-out sidebar entries (DeskShell bots=signedOut)", () => {
  test("signed-out BotsSidebarContent renders no Bots and one Sign in to create Bots link to Settings -> Account", async () => {
    const { router } = renderInEnvironment(
      <BotsSidebarContent
        bots={[]}
        status="ready"
        onRetry={() => undefined}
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
      <BotsSidebarContent
        bots={[]}
        status="ready"
        onRetry={() => undefined}
        selectedBotId={undefined}
        onNewBot={onNewBot}
      />,
    );

    const button = await screen.findByRole("button", { name: "New Bot" });
    fireEvent.click(button);
    expect(onNewBot).toHaveBeenCalledTimes(1);
  });
});
