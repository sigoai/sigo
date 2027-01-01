import type { BotSummary, CreateBotRequest } from "@sigo/bots/contract";
import { codingPlanTarget } from "@sigo/model-access/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useAccountBots, type AccountBotsSnapshot } from "./use-account-bots.ts";

const NOVA = { id: "bot_nova00000001", name: "Nova", status: "active" } as BotSummary;

const readPresence = vi.fn();
const { updateModelSlots, alertModelNotSwitched } = vi.hoisted(() => ({
  updateModelSlots: vi.fn(async () => undefined),
  alertModelNotSwitched: vi.fn(),
}));
const nova = (environmentId: string) => ({
  queuedCount: 0,
  quotaExhausted: false,
  plaintext: { environmentId, environmentName: "Studio", bots: [NOVA] },
});

vi.mock("expo-crypto", () => ({ randomUUID: () => "11111111-1111-4111-8111-111111111111" }));
vi.mock("@sigo/bots/headless", async (load) => ({
  ...(await load<object>()),
  createBotOnEnvironment: async () => ({ bot: NOVA }),
}));
vi.mock("@sigo/model-access/client", () => ({ updateModelSlots }));
vi.mock("./alert-model-not-switched.ts", () => ({ alertModelNotSwitched }));
vi.mock("../account/account-api.ts", () => ({}));
vi.mock("../account/kept-account.ts", () => ({ keepAccount: vi.fn() }));
vi.mock("./cloud-snapshots.ts", () => ({
  mobileCloudOptions: async () => ({
    serviceOrigin: "https://bots.example.test",
    bearerToken: "token",
  }),
}));
vi.mock("./mobile-bot-target.ts", () => ({
  mobileBotTarget: (_service: URL, environmentId: string) => ({
    environmentKey: environmentId,
    environmentId,
    snapshots: {
      readPresence: () => readPresence(environmentId),
    },
  }),
}));

const service = new URL("https://bots.example.test");
const computers = [
  { id: "studio", name: "Studio", online: true },
  { id: "travel", name: "Travel", online: false },
];
const retryComputers = vi.fn();
let snapshot: AccountBotsSnapshot | undefined;

function Probe({
  failed,
  listed,
}: {
  readonly failed: boolean;
  readonly listed: typeof computers;
}) {
  const bots = useAccountBots(
    service,
    { computers: failed ? undefined : listed, failed, retry: retryComputers },
    true,
  );
  useEffect(() => {
    snapshot = bots;
  });
  return null;
}

function renderProbe(failed = false, listed = computers.slice(0, 1)) {
  const root = createRoot();
  act(() =>
    root.render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Probe failed={failed} listed={listed} />
      </QueryClientProvider>,
    ),
  );
  return () => act(() => root.unmount());
}

const settle = (check: () => void) =>
  act(async () => {
    await vi.waitFor(check);
  });

beforeEach(() => {
  snapshot = undefined;
  readPresence.mockImplementation(async (environmentId: string) => nova(environmentId));
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["has not answered", () => new Promise<Response>(() => undefined)],
  ["fails", async () => Response.json({ error: "internal_error" }, { status: 500 })],
  ["cannot be reached", () => Promise.reject(new TypeError("Network request failed"))],
])("lists the Bots while the cloud usage %s", async (_name, usage) => {
  vi.stubGlobal("fetch", vi.fn(usage));
  const unmount = renderProbe();
  await settle(() => expect(snapshot?.entries.map(({ bot }) => bot.name)).toEqual(["Nova"]));
  expect(snapshot?.status).toBe("ready");
  unmount();
});

it("takes the name and state of a computer from the account, not from the saved Bots or the open connection", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => undefined)),
  );
  readPresence.mockImplementation(async (environmentId: string) => ({
    ...nova(environmentId),
    plaintext: { environmentId, environmentName: "This computer", bots: [NOVA] },
  }));
  // Neither computer is the one in use, so both show their saved Bots.
  const unmount = renderProbe(false, computers);
  await settle(() => expect(snapshot?.entries).toHaveLength(2));
  expect(
    snapshot?.entries.map(({ environmentName, online }) => ({ environmentName, online })),
  ).toEqual([
    { environmentName: "Studio", online: true },
    { environmentName: "Travel", online: false },
  ]);
  unmount();
});

it("tells Bots that could not be read from Bots that are not there, and reads them again", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => undefined)),
  );
  readPresence.mockRejectedValue(new Error("500"));
  const unmount = renderProbe();
  expect(snapshot?.status).toBe("loading");
  await settle(() => expect(snapshot?.status).toBe("failed"));

  readPresence.mockResolvedValue({ queuedCount: 0, quotaExhausted: false, plaintext: null });
  act(() => snapshot?.retry());
  await settle(() => expect(snapshot?.status).toBe("locked"));

  readPresence.mockResolvedValue(null);
  act(() => snapshot?.retry());
  await settle(() => expect(snapshot?.status).toBe("ready"));
  expect(snapshot?.entries).toEqual([]);
  unmount();
});

it("fails when the computers could not be loaded, and loads those again", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => undefined)),
  );
  const unmount = renderProbe(true);
  expect(snapshot?.status).toBe("failed");
  snapshot?.retry();
  expect(retryComputers).toHaveBeenCalledOnce();
  unmount();
});

it("gives a new Bot the chosen model, and keeps the Bot when that did not arrive", async () => {
  const unmount = renderProbe();
  const request = { name: "Nova" } as CreateBotRequest;
  const brain = codingPlanTarget("codex");
  await snapshot?.createBotOnEnvironment("studio", request);
  expect(updateModelSlots).not.toHaveBeenCalled();
  await snapshot?.createBotOnEnvironment("studio", request, brain);
  expect(updateModelSlots).toHaveBeenCalledExactlyOnceWith(undefined, { botId: NOVA.id, brain });
  expect(alertModelNotSwitched).not.toHaveBeenCalled();
  updateModelSlots.mockRejectedValueOnce(new Error("Offline"));
  expect(await snapshot?.createBotOnEnvironment("studio", request, brain)).toBe(NOVA);
  expect(alertModelNotSwitched).toHaveBeenCalledOnce();
  unmount();
});
