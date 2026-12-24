import type { AccountSession } from "@sigo/accounts/contract";
import { accountQueryKeys } from "@sigo/accounts/headless";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createAppRouter } from "../../router.tsx";
import { deviceKeyEnvironments } from "../environment/device-key.ts";
import { startShortcuts } from "../keyboard/shortcuts.ts";

vi.mock("../environment/device-key.ts", async (original) => ({
  ...(await original<typeof import("../environment/device-key.ts")>()),
  deviceKeyEnvironments: vi.fn(async () => []),
}));
vi.mock("../security/offline-snapshot-db.ts", async (original) => ({
  ...(await original<typeof import("../security/offline-snapshot-db.ts")>()),
  // This browser saw both computers. The key of the second one is gone, as after a revocation.
  webSnapshotEnvironments: vi.fn(async () => [MAC, VPS]),
}));

const SERVICE = "https://relay.example.com";
const MAC = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const VPS = "1b9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const ADA: AccountSession = {
  user: { id: "u1", name: "Ada", email: "ada@example.com" },
  session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
};
const computer = (id: string, name: string) => ({
  id,
  name,
  online: true,
  latencyMs: null,
  generation: 1,
  linkedAt: new Date("2026-12-01T00:00:00Z"),
  lastSeenAt: new Date("2026-12-24T00:00:00Z"),
});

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

test("the palette lists only the computers that trust this browser", async () => {
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([MAC]);
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountQueryKeys.session(SERVICE), ADA);
  queryClient.setQueryData(accountQueryKeys.environments(SERVICE), {
    quota: 3,
    environments: [computer(MAC, "Studio"), computer(VPS, "Attic")],
  });
  const history = createMemoryHistory({
    initialEntries: [`/?service=${encodeURIComponent(SERVICE)}`],
  });
  render(<RouterProvider router={createAppRouter({ queryClient }, history)} />);
  await screen.findByRole("complementary", { name: "Sidebar" });

  fireEvent.keyDown(document.body, { key: "k", code: "KeyK", metaKey: true });
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() =>
    expect(within(palette).getByRole("option", { name: /Studio/ })).toBeVisible(),
  );
  expect(within(palette).queryByRole("option", { name: /Attic/ })).toBeNull();

  expect(within(palette).getByRole("combobox")).toHaveFocus();
  await userEvent.setup().keyboard("attic");
  expect(within(palette).getByRole("combobox")).toHaveValue("attic");
  expect(await within(palette).findByText("No results found")).toBeVisible();
});
