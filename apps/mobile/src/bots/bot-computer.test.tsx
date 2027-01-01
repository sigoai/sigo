import { accountQueryKeys } from "@sigo/accounts/headless";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot } from "test-renderer";
import { expect, it, vi } from "vitest";

const pending = () => new Promise<never>(() => undefined);
vi.mock("../account/kept-account.ts", () => ({ keepAccount: vi.fn() }));
vi.mock("../account/account-api.ts", () => ({
  AccountSessionExpired: class extends Error {},
  accountApi: () => ({ readEnvironments: pending }),
}));
vi.mock("./cloud-snapshots.ts", () => ({ mobileCloudOptions: pending }));

const { botComputerOnline, useBotComputer } = await import("./bot-computer.ts");

const service = new URL("https://bots.example.test");
const mac = { id: "mac", online: true };
const usage = (state: string, exhausted = false) =>
  ({ exhausted, environments: [{ environmentId: "mac", state }] }) as unknown as CloudUsageSummary;

it("follows the account's list while a Bot is open", async () => {
  const client = createTestQueryClient();
  const directory = (online: boolean) =>
    act(async () => {
      client.setQueryData(accountQueryKeys.environments(service.origin), {
        environments: [
          { id: "first", name: "First", online: true },
          { id: "mac", name: "MacBook", online },
        ],
      });
      // Query tells its observers in a later task.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  let computer: ReturnType<typeof useBotComputer> | undefined;
  function Probe() {
    const value = useBotComputer(service, "mac");
    useEffect(() => {
      computer = value;
    });
    return null;
  }
  const root = createRoot();
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    ),
  );
  // A notification can open a Bot before the list is there; the chat connects anyway.
  expect(computer?.online).toBe(true);
  await directory(false);
  expect(computer).toEqual({ name: "MacBook", online: false });
  await directory(true);
  expect(computer).toEqual({ name: "MacBook", online: true });
  act(() => root.unmount());
});

it("does not wake a cloud computer that is stopped or out of time", () => {
  expect(botComputerOnline(mac, undefined)).toBe(true);
  expect(botComputerOnline(mac, usage("running"))).toBe(true);
  expect(botComputerOnline(mac, usage("stopped"))).toBe(false);
  expect(botComputerOnline(mac, usage("running", true))).toBe(false);
  expect(botComputerOnline({ ...mac, online: false }, usage("running"))).toBe(false);
});
