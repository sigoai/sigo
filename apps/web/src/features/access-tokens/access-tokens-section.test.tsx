import type { PersonalAccessTokenSummary } from "@sigo/accounts/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import type { AccessTokensApi } from "./access-tokens-api.ts";
import { TokensBody } from "./access-tokens-section.tsx";

// Settings -> Personal access tokens (decisions 0100, 0143): loading and error take the list's place, Retry reloads,
// deleting an expired token needs no confirmation, and Revoke confirms with a destructive "Revoke token".

const DAY = 86_400_000;

function token(id: string, name: string, expiresAt: number | null): PersonalAccessTokenSummary {
  return {
    id,
    name,
    displayPrefix: `sigo_pat_${id}`,
    createdAt: Date.now() - 10 * DAY,
    lastUsedAt: null,
    expiresAt,
  };
}

function renderBody(list: AccessTokensApi["list"]) {
  const api = {
    list: vi.fn(list),
    create: vi.fn<AccessTokensApi["create"]>(),
    revoke: vi.fn(async (_id: string) => undefined),
  };
  const queryClient = createTestQueryClient();
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <TokensBody tokens={{ origin: "https://api.sigo.sh", api }} />
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  return api;
}

describe("TokensBody", () => {
  test("draws the group's shape while the list loads", async () => {
    renderBody(() => new Promise(() => undefined));
    expect(await screen.findByRole("region", { name: "Loading tokens" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
  });

  test("a load error shows one row with Try again, which reloads the list", async () => {
    let fail = true;
    const api = renderBody(async () => {
      if (fail) throw new Error("offline");
      return [token("a1", "GitHub Actions deploy", Date.now() + 30 * DAY)];
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load Personal access tokens");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("list", { name: "Personal access tokens" })).toBeVisible();
    expect(screen.getByText("1 of 50 active")).toBeVisible();
    expect(api.list).toHaveBeenCalledTimes(2);
  });

  test("expired tokens leave the active list for their own group", async () => {
    renderBody(async () => [
      token("a1", "GitHub Actions deploy", null),
      token("b2", "old laptop CI", Date.now() - DAY),
    ]);
    const active = await screen.findByRole("list", { name: "Personal access tokens" });
    const expired = screen.getByRole("list", { name: "Expired tokens" });
    expect(active).toHaveTextContent("GitHub Actions deploy");
    expect(active).toHaveTextContent("Never used · Never expires");
    expect(active).not.toHaveTextContent("old laptop CI");
    expect(expired).toHaveTextContent("old laptop CI");
    expect(expired).toHaveTextContent(/^old laptop CIsigo_pat_b2…Expired /);
    expect(screen.getByRole("region", { name: "Expired" })).toContainElement(expired);
    // The creation date moved to the tooltip; the row has no expiry column.
    expect(screen.getAllByRole("listitem")[0]).toHaveAttribute(
      "title",
      expect.stringMatching(/^Created /),
    );
    expect(screen.getByRole("button", { name: "Revoke GitHub Actions deploy" })).toHaveAttribute(
      "aria-haspopup",
      "dialog",
    );
    expect(screen.getByRole("button", { name: "Delete old laptop CI" })).not.toHaveAttribute(
      "aria-haspopup",
    );
  });

  test("deleting an expired token does not confirm; revoking a working one does", async () => {
    const api = renderBody(async () => [
      token("a1", "GitHub Actions deploy", Date.now() + 30 * DAY),
      token("b2", "old laptop CI", Date.now() - DAY),
    ]);
    await userEvent.click(await screen.findByRole("button", { name: "Delete old laptop CI" }));
    expect(api.revoke).toHaveBeenCalledWith("b2");
    expect(screen.queryByRole("alertdialog")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Revoke GitHub Actions deploy" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Revoke GitHub Actions deploy?",
    });
    expect(api.revoke).toHaveBeenCalledTimes(1);
    const confirm = screen.getByRole("button", { name: "Revoke token" });
    expect(dialog).toContainElement(confirm);
    expect(confirm).toHaveAttribute("data-variant", "destructive");
    await userEvent.click(confirm);
    expect(api.revoke).toHaveBeenLastCalledWith("a1");
  });
});
