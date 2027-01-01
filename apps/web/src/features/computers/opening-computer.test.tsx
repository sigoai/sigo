import { accountQueryKeys } from "@sigo/accounts/headless";
import { createTestQueryClient } from "@sigo/state/testing";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { createAppRouter } from "../../router.tsx";
import { deviceKeyEnvironments } from "../environment/device-key.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { resetEnvironmentProjectionStores } from "../environment/environment-projection.ts";
import { environmentFeed } from "../environment/testing/environment-feed.ts";
import { webSnapshotEnvironments } from "../security/offline-snapshot-db.ts";
import * as storage from "../security/offline-snapshot.ts";

vi.mock("../environment/device-key.ts", async (original) => ({
  ...(await original<typeof import("../environment/device-key.ts")>()),
  deviceKeyEnvironments: vi.fn(),
}));

vi.mock("../security/offline-snapshot-db.ts", async (original) => ({
  ...(await original<typeof import("../security/offline-snapshot-db.ts")>()),
  webSnapshotEnvironments: vi.fn(),
}));

afterEach(() => {
  resetEnvironmentProjectionStores();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openSavedComputer(settings = "") {
  const service = new URL("https://relay.example.com");
  const id = "1b9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
  const name = "Attic";
  const now = Date.now();
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  localStorage.setItem(`sigo-account:${service.origin}`, "token");
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([id]);
  vi.mocked(webSnapshotEnvironments).mockResolvedValue([id]);
  const core = { state: "connected", generation: 1, freshness: "fresh", lastSyncedAt: now };
  const snapshot = {
    kind: "snapshot",
    revision: 1,
    generation: 1,
    reason: "initial",
    localCore: core,
    machines: [],
    directory: { environmentId: id, name, freshness: "fresh", coreStatus: core, cores: [] },
  };
  vi.spyOn(storage, "webOfflineSnapshot").mockImplementation((_lease, topic) =>
    topic === "environment"
      ? { read: async () => ({ value: snapshot, savedAt: now }), save: vi.fn() }
      : undefined,
  );
  const client = resolveEnvironmentSession({ service, environmentId: id })!.client;
  vi.spyOn(client, "backgroundChannel").mockRejectedValue(new Error("unreachable"));
  const feed = environmentFeed(() => Promise.reject(new Error("unreachable")));
  vi.spyOn(client, "topic").mockImplementation(feed.topic);
  const enroll = vi.spyOn(client, "retainRoute");

  const queryClient = createTestQueryClient();
  queryClient.setQueryData(accountQueryKeys.session(service.origin), {
    user: { id: "u1", name: "Ada", email: "ada@example.com" },
    session: { expiresAt: new Date("2030-01-01T00:00:00Z") },
  });
  queryClient.setQueryData(accountQueryKeys.environments(service.origin), {
    quota: 3,
    environments: [
      {
        id,
        name,
        online: true,
        latencyMs: null,
        linkedAt: new Date(now),
        lastSeenAt: new Date(now),
      },
    ],
  });
  const history = createMemoryHistory({
    initialEntries: [`/?service=${encodeURIComponent(service.origin)}${settings}`],
  });
  const router = createAppRouter({ queryClient }, history);
  render(<RouterProvider router={router} />, { container: document });

  return { router, id, enroll };
}

test("a trusted computer that stops answering opens its saved overview even while listed online", async () => {
  const { router, id, enroll } = await openSavedComputer();
  expect(await screen.findByRole("region", { name: "Computer overview" })).toBeVisible();
  expect(await screen.findByText(/last saw it/)).toBeVisible();
  expect(router.state.location.pathname).toBe(`/computers/${id}`);
  expect(enroll).not.toHaveBeenCalled();
});

test("Devices stays open when the browser opens a trusted computer", async () => {
  const { router, id, enroll } = await openSavedComputer("&settings=devices");
  await waitFor(() => expect(router.state.location.pathname).toBe(`/computers/${id}`));
  expect(router.state.location.search.settings).toBe("devices");
  expect(await screen.findByRole("heading", { name: "Devices" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
  expect(await screen.findByRole("region", { name: "Computer overview" })).toBeVisible();
  expect(enroll).not.toHaveBeenCalled();
});
