import { accountQueryKeys } from "@sigo/accounts/headless";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { afterEach, expect, it, vi } from "vitest";

import { useAccountComputerCount, useComputers } from "./use-computers.ts";

const read = vi.hoisted(() => vi.fn((): Promise<unknown> => new Promise(() => undefined)));
const keep = vi.hoisted(() => vi.fn());
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("./account-api.ts", () => ({
  AccountSessionExpired: class extends Error {},
  accountApi: () => ({ readEnvironments: read }),
}));
vi.mock("./kept-account.ts", () => ({ keepAccount: keep }));

const service = new URL("https://computers.example.test");
const hostKey = "h".repeat(43);
const computer = (
  id: string,
  origin: AccountEnvironments["environments"][number]["origin"],
): AccountEnvironments["environments"][number] => ({
  id,
  name: "MacBook Pro (main)",
  publicKey: "p".repeat(87),
  linkedAt: new Date(0),
  online: true,
  latencyMs: null,
  lastSeenAt: null,
  generation: "11111111-1111-4111-8111-111111111111",
  origin,
  channelKeyCertificate: undefined,
});

let shown: string[] | undefined;
let count: number | undefined;
function Probe() {
  const { computers } = useComputers(service, () => undefined);
  const linked = useAccountComputerCount(service);
  useEffect(() => {
    shown = computers?.environments.map(({ id }) => id);
    count = linked;
  }, [computers, linked]);
  return null;
}

function render() {
  const client = createTestQueryClient();
  client.setQueryData<AccountEnvironments>(accountQueryKeys.environments(service.origin), {
    quota: 10,
    environments: [
      computer("installed", { kind: "installed", hostKey }),
      computer("worktree", { kind: "development", hostKey, label: "MacBook Pro (main)" }),
    ],
  });
  const root = createRoot();
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    ),
  );
  act(() => root.unmount());
}

afterEach(() => vi.stubGlobal("__DEV__", true));

it("leaves development Environments out of a release build, but counts them for account deletion", () => {
  vi.stubGlobal("__DEV__", false);
  render();
  expect(shown).toEqual(["installed"]);
  expect(count).toBe(2);
});

it("shows every computer in a development build", () => {
  render();
  expect(shown).toEqual(["installed", "worktree"]);
});

function follow() {
  const seen: { list?: ReturnType<typeof useComputers> } = {};
  function List() {
    const list = useComputers(service, () => undefined);
    useEffect(() => {
      seen.list = list;
    });
    return null;
  }
  const root = createRoot();
  const client = createTestQueryClient();
  const node = (
    <QueryClientProvider client={client}>
      <List />
    </QueryClientProvider>
  );
  return { seen, root, node };
}

it("says that the list could not be read while the phone has no connection", async () => {
  onlineManager.setOnline(false);
  const { seen, root, node } = follow();
  try {
    await act(async () => root.render(node));
    expect(seen.list?.failed).toBe(true);
  } finally {
    onlineManager.setOnline(true);
    act(() => root.unmount());
  }
});

it("keeps each list that the Service sends for a start without it", async () => {
  const sent = { quota: 10, environments: [computer("installed", { kind: "installed", hostKey })] };
  read.mockResolvedValueOnce(sent);
  const { root, node } = follow();
  await act(async () => root.render(node));
  await vi.waitFor(() => expect(keep).toHaveBeenCalledWith(service.origin, sent));
  act(() => root.unmount());
});
