import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createAppRouter } from "../../router.tsx";
import { startShortcuts } from "../keyboard/shortcuts.ts";
import { recordLastLocation, type LastLocation } from "../shell/last-location.ts";

// The browser shell as https://sigo.sh shows it while the workbench is closed there. That it connects
// to no computer is proven in tooling/tests/web-workbench-closed.spec.ts.

vi.mock("../account/page-location.ts", async (original) => ({
  ...(await original<typeof import("../account/page-location.ts")>()),
  pageOriginOr: () => "https://sigo.sh",
}));
vi.mock("../environment/device-key.ts", async (original) => ({
  ...(await original<typeof import("../environment/device-key.ts")>()),
  // This browser was approved before, so only the closed workbench keeps it from connecting.
  deviceKeyEnvironments: vi.fn(async () => [MAC]),
}));

const SERVICE = "https://relay.example.com";
const MAC = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const ADA: AccountSession = {
  user: { id: "u1", name: "Ada", email: "ada@example.com" },
  session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
};
const CLOSED = "The workbench does not open in the browser yet";

function renderAt(path: string) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountQueryKeys.session(SERVICE), ADA);
  queryClient.setQueryData(accountQueryKeys.environments(SERVICE), {
    quota: 3,
    environments: [
      {
        id: MAC,
        name: "Studio",
        online: true,
        latencyMs: null,
        generation: 1,
        linkedAt: new Date("2026-12-01T00:00:00Z"),
        lastSeenAt: new Date("2026-12-24T00:00:00Z"),
      },
    ],
  });
  const separator = path.includes("?") ? "&" : "?";
  const history = createMemoryHistory({
    initialEntries: [`${path}${separator}service=${encodeURIComponent(SERVICE)}`],
  });
  const router = createAppRouter({ queryClient }, history);
  render(<RouterProvider router={router} />);
  return router;
}

let stop: () => void;
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("offline"))),
  );
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/150.0.0.0",
  );
  stop = startShortcuts(undefined);
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test.each([
  ["terminal", `/computers/${MAC}/terminals/c1/t1`, `/computers/${MAC}/terminals/c1/t1`],
  ["Space", `/computers/${MAC}?core=c1&space=s1`, `/computers/${MAC}?core=c1&space=s1`],
])("the address of a %s shows the closed page", async (_, path, place) => {
  const router = renderAt(path);
  expect(await screen.findByRole("heading", { name: CLOSED })).toBeVisible();
  expect(screen.getByRole("link", { name: "Open in Sigo Desktop" })).toHaveAttribute(
    "href",
    `sigo://workbench${place}`,
  );
  expect(screen.getByRole("link", { name: "Back to My computers" })).toBeVisible();
  expect(router.state.location.pathname).toBe(path.split("?")[0]);
});

test("the computer itself shows the closed page, or the reason it cannot be opened", async () => {
  renderAt(`/computers/${MAC}`);
  expect(await screen.findByRole("complementary", { name: "Sidebar" })).toBeVisible();
  await waitFor(() =>
    expect(document.querySelector('[data-slot="computer-surface"]')).not.toBeNull(),
  );
  expect(screen.queryByRole("list", { name: "Terminals" })).toBeNull();
});

test("home names no way into the workbench", async () => {
  renderAt("/");
  const aside = await screen.findByRole("complementary", { name: "Sidebar" });
  expect(await screen.findByRole("heading", { name: "My computers" })).toBeVisible();
  expect(screen.getByText(/Open terminals from the Sigo Desktop or Mobile app/)).toBeVisible();
  expect(within(aside).queryByText("Spaces")).toBeNull();
  expect(within(aside).queryByText("Studio")).toBeNull();
  expect(within(aside).getByText("All caught up")).toBeVisible();

  fireEvent.keyDown(document.body, { key: "k", code: "KeyK", metaKey: true });
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  const search = within(palette).getByRole("combobox");
  expect(search).toHaveAttribute(
    "placeholder",
    "Search Workspaces, Tasks, Explainers, or Commands…",
  );
  expect(within(palette).queryByRole("option", { name: /Studio/ })).toBeNull();
  for (const term of ["terminal", "split", "tab", "Space", "changes"]) {
    fireEvent.change(search, { target: { value: term } });
    await waitFor(() => expect(search).toHaveValue(term));
    expect(
      within(palette)
        .queryAllByRole("option")
        .map((option) => option.textContent)
        .filter((text) => /terminal|split|\btab\b|\bSpaces?\b|changes/i.test(text ?? "")),
    ).toEqual([]);
  }
});

test.each<LastLocation>([
  { kind: "computer", environmentId: MAC },
  { kind: "terminal", environmentId: MAC, coreId: "c1", terminalId: "t1" },
])("a new page does not return to a $kind", async (location) => {
  recordLastLocation({ origin: SERVICE, accountId: "u1" }, location);
  const router = renderAt("/");
  expect(await screen.findByRole("heading", { name: "My computers" })).toBeVisible();
  expect(router.state.location.pathname).toBe("/");
});
