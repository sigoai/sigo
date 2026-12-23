import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";

import { BOT_ROUTE } from "../bots/bot-links.ts";
import { serveCreateBot } from "../bots/testing/create-bot-rpc.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { EnvironmentContext, type EnvironmentSession } from "../environment/environment-context.ts";
import { BrowserShell } from "./browser-shell.tsx";

test("creating a Bot from the sidebar closes New Bot and opens the Bot's page", async () => {
  const session: EnvironmentSession = {
    client: {
      target: { via: "local", environmentId: "env-local" },
      rpc: await serveCreateBot(),
    } as unknown as EnvironmentClient,
    host: false,
    environmentId: "env-local",
    local: false,
    localEnvironmentId: undefined,
    service: undefined,
    relayAccount: undefined,
  };
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={createTestQueryClient()}>
        <EnvironmentContext value={session}>
          <BrowserShell>
            <Outlet />
          </BrowserShell>
        </EnvironmentContext>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: "/" }),
      createRoute({ getParentRoute: () => rootRoute, path: BOT_ROUTE }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router as never} />);

  fireEvent.click((await screen.findAllByRole("button", { name: "New Bot" }))[0]!);
  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), {
    target: { value: "Nova" },
  });
  fireEvent.click(screen.getByRole("button", { name: /^Create/ }));

  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/computers/env-local/bots/bot_created00001"),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
