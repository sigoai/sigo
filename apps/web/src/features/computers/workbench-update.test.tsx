import { DaemonRpcError, StatusCode, UpdateStage } from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useWorkbenchUpdate, WorkbenchNeedsUpdate } from "./workbench-update.tsx";

const ACCEPTED = { protocolVersion: 10, appVersion: "1.0.0", features: [] };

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
  const { result } = renderHook(() => useWorkbenchUpdate(client, connected), { wrapper });
  return { calls, result };
}

vi.mock("@tanstack/react-router", () => ({ Link: "a" }));

beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => void vi.useRealTimers());

test("a computer on an older protocol needs an update until it has one", async () => {
  let updated = false;
  const { calls, result } = ask(() => {
    if (updated) return ACCEPTED;
    throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, "update_daemon", "");
  });
  await waitFor(() => expect(result.current).toMatchObject({ canUpdate: false }));
  expect(calls[0]).toMatchObject({ method: "Hello", input: { protocolVersions: [10] } });
  updated = true;
  await vi.advanceTimersByTimeAsync(10_000);
  await waitFor(() => expect(result.current).toBeUndefined());
  const asked = calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(calls).toHaveLength(asked);
});

test("a lost connection or a computer that is not open says nothing about the version", async () => {
  const lost = ask(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "");
  });
  await waitFor(() => expect(lost.calls.length).toBeGreaterThan(0));
  expect(lost.result.current).toBeUndefined();
  expect(ask(() => ACCEPTED, false).calls).toHaveLength(0);
});

test("the page updates the computer when it can, and names the next step when that fails", async () => {
  const serverStream = vi.fn(async function* () {
    yield { stage: UpdateStage.DOWNLOADING };
    yield { stage: UpdateStage.FAILED };
  });
  const client = { rpc: { serverStream } } as unknown as EnvironmentClient;
  const { rerender } = render(<WorkbenchNeedsUpdate client={client} computer="mac" canUpdate />);
  fireEvent.click(screen.getByRole("button", { name: "Update now" }));
  await screen.findByRole("heading", { name: "Sigo on mac did not update" });
  expect(serverStream).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
  rerender(<WorkbenchNeedsUpdate client={client} computer="mac" canUpdate={false} />);
  expect(screen.queryByRole("button")).toBeNull();
});
