import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useWorkbenchNeedsUpdate } from "./workbench-update.tsx";

const ACCEPTED = { protocolVersion: 3, appVersion: "1.0.0", features: [] };

function ask(answer: () => object, connected = true) {
  const calls: FakeRpcCall[] = [];
  const client = {
    target: { service: new URL("https://sigo.example"), environmentId: "mac", via: "relay" },
    rpc: createFakeRpcClient((call) => {
      calls.push(call);
      return answer();
    }),
  } as unknown as EnvironmentClient;
  const queries = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queries}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useWorkbenchNeedsUpdate(client, connected), { wrapper });
  return { calls, result };
}

beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => void vi.useRealTimers());

test("a computer on an older protocol needs an update until it has one", async () => {
  let updated = false;
  const { calls, result } = ask(() => {
    if (updated) return ACCEPTED;
    throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, "update_daemon", "");
  });
  await waitFor(() => expect(result.current).toBe(true));
  expect(calls[0]).toMatchObject({ method: "Hello", input: { protocolVersions: [3] } });
  updated = true;
  await vi.advanceTimersByTimeAsync(10_000);
  await waitFor(() => expect(result.current).toBe(false));
  const asked = calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(calls).toHaveLength(asked);
});

test("a lost connection or a computer that is not open says nothing about the version", async () => {
  const lost = ask(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "");
  });
  await waitFor(() => expect(lost.calls.length).toBeGreaterThan(0));
  expect(lost.result.current).toBe(false);
  expect(ask(() => ACCEPTED, false).calls).toHaveLength(0);
});
