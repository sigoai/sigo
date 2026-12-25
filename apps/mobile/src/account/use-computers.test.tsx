import { accountQueryKeys } from "@sigo/accounts/headless";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { afterEach, expect, it, vi } from "vitest";

import { useAccountComputerCount, useComputers } from "./use-computers.ts";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("./account-api.ts", () => ({
  AccountSessionExpired: class extends Error {},
  accountApi: () => ({ readEnvironments: () => new Promise(() => undefined) }),
}));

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
