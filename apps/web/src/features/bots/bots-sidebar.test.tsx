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

describe("the first Bot of a computer (DeskBotNew state=first)", () => {
  const firstBot = {
    environmentId: "env-1",
    bot: { name: "Nova", avatar: { seed: 5, tone: 5 } },
    selected: false,
  } as const;

  test("takes the place of New Bot and opens its page", async () => {
    const { router } = renderInEnvironment(
      <BotsSidebarContent
        bots={[]}
        firstBot={firstBot}
        status="ready"
        onRetry={() => undefined}
        selectedBotId={undefined}
        onNewBot={() => undefined}
      />,
    );
    const row = await screen.findByRole("link", { name: "Nova", description: "Nothing to do" });
    expect(screen.queryByText("New Bot")).toBeNull();
    fireEvent.click(row);
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/computers/env-1/bots"));
  });
});

describe("Bots of a computer that is online but cannot serve them (DeskShell bots=unavailable, needsFix)", () => {
  test.each([
    ["failing", []],
    ["needsFix", ["Run sigo doctor on Mac mini to fix it."]],
    ["needsUpdate", ["Update Sigo on Mac mini to use them."]],
  ] as const)("%s says what to do from a browser and tries again", async (problem, notes) => {
    const retry = vi.fn();
    renderInEnvironment(
      <BotsSidebarContent
        bots={[]}
        status="ready"
        onRetry={() => undefined}
        unavailable={[{ environmentId: "env-1", computerName: "Mac mini", problem, retry }]}
        selectedBotId={undefined}
        onNewBot={() => undefined}
      />,
    );

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Bots unavailable");
    expect([...status.querySelectorAll("p")].map((note) => note.textContent)).toEqual(notes);
    expect(document.body.textContent).not.toMatch(/degraded/i);
    // An empty list would claim that there are no Bots yet.
    expect(screen.queryByText("New Bot")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  test("another computer that did not answer still says so, with its own next step", async () => {
    const retryUnavailable = vi.fn();
    const onRetry = vi.fn();
    renderInEnvironment(
      <BotsSidebarContent
        bots={[]}
        status="failed"
        onRetry={onRetry}
        unavailable={[
          {
            environmentId: "env-1",
            computerName: "Mac mini",
            problem: "failing",
            retry: retryUnavailable,
          },
        ]}
        selectedBotId={undefined}
        onNewBot={() => undefined}
      />,
    );

    const [unavailable, failed] = await screen.findAllByRole("status");
    expect(unavailable).toHaveTextContent("Bots unavailable");
    expect(failed).toHaveTextContent("Could not load your Bots");
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[1]!);
    expect(onRetry).toHaveBeenCalledOnce();
    expect(retryUnavailable).not.toHaveBeenCalled();
  });
});
