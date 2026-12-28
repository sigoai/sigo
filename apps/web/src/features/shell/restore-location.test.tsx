import type { ChannelState } from "@sigo/relay/channel-client";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { deviceKeyEnvironments } from "../environment/device-key.ts";
import { resolveEnvironmentSession } from "../environment/environment-context.ts";
import { recordLastLocation } from "./last-location.ts";
import {
  computer,
  MAC,
  noBotToOpen,
  place,
  renderAt,
  SERVICE,
  sidebar,
} from "./testing/shell-page.tsx";

vi.mock("../environment/device-key.ts", async (original) => ({
  ...(await original<typeof import("../environment/device-key.ts")>()),
  deviceKeyEnvironments: vi.fn(async () => []),
}));

vi.mock("../security/offline-snapshot-db.ts", async (original) => ({
  ...(await original<typeof import("../security/offline-snapshot-db.ts")>()),
  webSnapshotEnvironments: vi.fn(async () => [MAC]),
}));

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("offline"))),
  );
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([]);
});

/** Holds the Mac, as far as the page tells, and says what the computer answers. */
function holdMac() {
  const { client } = resolveEnvironmentSession({ service: new URL(SERVICE), environmentId: MAC })!;
  const listeners = new Set<(state: ChannelState) => void>();
  const channel = {
    followStatus(listener: (state: ChannelState) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as Awaited<ReturnType<typeof client.channel>>;
  vi.spyOn(client, "channel").mockResolvedValue(channel);
  return {
    asks: vi.spyOn(client, "retainRoute" as never),
    holds: vi.spyOn(client, "retainCalls" as never),
    async answer(state: ChannelState) {
      await waitFor(() => expect(listeners.size).toBeGreaterThan(0));
      act(() => {
        for (const listener of listeners) listener(state);
      });
    },
  };
}

function leftOnMac() {
  vi.mocked(deviceKeyEnvironments).mockResolvedValue([MAC]);
  recordLastLocation(
    { origin: SERVICE, accountId: "u1" },
    { kind: "computer", environmentId: MAC },
  );
}

test("returning to a computer that took back its trust asks it for nothing and leads to Bots", async () => {
  leftOnMac();
  const mac = holdMac();
  const router = renderAt("/");
  await waitFor(() => expect(mac.holds).toHaveBeenCalled());
  expect(router.state.location.pathname).toBe(`/computers/${MAC}`);
  await mac.answer({ status: "pending-approval" });
  expect(await noBotToOpen()).toBeVisible();
  expect(router.state.location.pathname).toBe("/");
  expect(mac.asks).not.toHaveBeenCalled();

  // Opening it is the person's own request.
  fireEvent.click(await place("Terminals"));
  fireEvent.click(await within(await sidebar()).findByRole("link", { name: "Studio" }));
  await waitFor(() => expect(mac.asks).toHaveBeenCalled());
});

test("a computer that lets this browser in after a return is the one in front", async () => {
  leftOnMac();
  const mac = holdMac();
  const router = renderAt("/");
  await waitFor(() => expect(mac.holds).toHaveBeenCalled());
  expect(mac.asks).not.toHaveBeenCalled();
  await mac.answer({ status: "live" });
  await waitFor(() => expect(mac.asks).toHaveBeenCalled());
  expect(router.state.location.pathname).toBe(`/computers/${MAC}`);
});

test("a new page returns to My computers", async () => {
  recordLastLocation({ origin: SERVICE, accountId: "u1" }, { kind: "computers" });
  const router = renderAt("/");
  await waitFor(() => expect(router.state.location.pathname).toBe("/computers"));
  expect(await screen.findByRole("heading", { name: "My computers" })).toBeVisible();
});

test("an account without a computer learns how to add one, and the computer shows up by itself", async () => {
  localStorage.setItem(`sigo-account:${SERVICE}`, "token");
  renderAt("/", []);
  expect(await noBotToOpen()).toBeVisible();
  expect(screen.getByText(/sign in there as Ada\. It shows up here by itself\./)).toBeVisible();
  expect(screen.getByRole("link", { name: "Download for Mac" })).toHaveAttribute(
    "href",
    "https://github.com/sigoai/sigo/releases/latest",
  );
  vi.mocked(fetch).mockImplementation(async (input) => {
    if (!new Request(input).url.includes("/v1/account/environments"))
      throw new TypeError("offline");
    const studio = { ...computer(MAC, "Studio"), publicKey: "A".repeat(87), generation: undefined };
    return Response.json({ quota: 3, environments: [studio] });
  });
  expect(
    await screen.findByRole("link", { name: "Open Studio" }, { timeout: 8_000 }),
  ).toBeVisible();
}, 15_000);

test("the menu of a computer leads to My computers", async () => {
  const router = renderAt(`/computers/${MAC}`);
  const row = await within(await sidebar()).findByRole("link", { name: "Studio" });
  fireEvent.contextMenu(row);
  fireEvent.click(await screen.findByRole("menuitem", { name: "My computers" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/computers"));
});
