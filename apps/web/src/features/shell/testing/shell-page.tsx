import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import type { EnvironmentOrigin } from "@sigo/relay/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";

import { createAppRouter } from "../../../router.tsx";

// The browser workbench of an account with two computers, none of which can be reached.

export const SERVICE = "https://relay.example.com";
export const MAC = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
export const VPS = "1b9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
export const ADA: AccountSession = {
  user: { id: "u1", name: "Ada", email: "ada@example.com" },
  session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
};

export function computer(id: string, name: string, online = true, origin?: EnvironmentOrigin) {
  return {
    id,
    name,
    online,
    latencyMs: null,
    generation: 1,
    linkedAt: new Date("2026-12-01T00:00:00Z"),
    lastSeenAt: new Date("2026-12-24T00:00:00Z"),
    origin,
  };
}

export function renderAt(
  path: string,
  environments = [computer(MAC, "Studio"), computer(VPS, "Attic")],
  listLoaded = true,
) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountQueryKeys.session(SERVICE), ADA);
  if (listLoaded)
    queryClient.setQueryData(accountQueryKeys.environments(SERVICE), { quota: 3, environments });
  const separator = path.includes("?") ? "&" : "?";
  const history = createMemoryHistory({
    initialEntries: [`${path}${separator}service=${encodeURIComponent(SERVICE)}`],
  });
  const router = createAppRouter({ queryClient }, history);
  render(<RouterProvider router={router} />);
  return router;
}

export const sidebar = () => screen.findByRole("complementary", { name: "Sidebar" });

export const place = async (name: string | RegExp) =>
  within(await screen.findByRole("navigation", { name: "Main" })).getByRole("link", { name });

/** The page of Bots where there is no Bot to open yet. */
export const noBotToOpen = () =>
  screen.findByRole("heading", { name: "Your Bots work on your computer" });
