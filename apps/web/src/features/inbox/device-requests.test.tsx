import type { PendingApproval } from "@sigo/access/contract";
import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { createSigoQueryClient } from "@sigo/state/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { DeviceRequest } from "./device-requests.tsx";

const request: PendingApproval = {
  deviceId: "a".repeat(64),
  name: "iPad Air",
  kind: "tablet",
  code: "K7QM-2XFD",
  expiresAt: 600_000,
};

/** What the computer says that this device asks now. */
const listed = {
  currentDeviceId: "b".repeat(64),
  policy: "approve",
  approvals: [
    { deviceId: request.deviceId, code: request.code, expiresAtMs: request.expiresAt, state: 1 },
  ],
};

function show(answer: (call: FakeRpcCall) => object, asks: object = listed) {
  const calls: FakeRpcCall[] = [];
  const connectedRpc = createFakeRpcClient((call) => {
    if (call.method === "ListDevices") return asks;
    calls.push(call);
    return answer(call);
  });
  const client = {
    target: { service: new URL("https://sigo.example"), environmentId: "mac", via: "relay" },
    connectedRpc,
  } as unknown as EnvironmentClient;
  const queries = createSigoQueryClient();
  const page = (props: Partial<Parameters<typeof DeviceRequest>[0]> = {}) => (
    <QueryClientProvider client={queries}>
      <ul>
        <DeviceRequest
          request={request}
          computer="Mac"
          client={client}
          gone={false}
          above=""
          now={0}
          {...props}
        />
      </ul>
    </QueryClientProvider>
  );
  const { rerender } = render(page());
  return { calls, update: (props: Parameters<typeof page>[0]) => rerender(page(props)) };
}

afterEach(() => void vi.restoreAllMocks());

test("an approval names the code that was compared, and its outcome stays", async () => {
  const { calls, update } = show(() => ({}));
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Approved"));
  expect(calls).toMatchObject([
    { method: "ApproveDevice", input: { code: "K7QM-2XFD", expiresAtMs: 600_000 } },
  ]);
  update({ gone: true, now: 700_000 });
  expect(screen.getByRole("status")).toHaveTextContent("iPad AirApproved");
});

test("a device that shows another code by now is not approved, also by a computer that ignores the code", async () => {
  const [asked] = listed.approvals;
  const { calls } = show(() => ({}), {
    ...listed,
    approvals: [{ ...asked, code: "ZZZZ-9999" }],
  });
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("the device now shows another code");
  expect(calls).toHaveLength(0);
});

test("a failed approval keeps its reason, also after the request has gone", async () => {
  const { update } = show(() => {
    throw new DaemonRpcError(StatusCode.NOT_FOUND, "unknown_request", "Not found.");
  });
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("the device now shows another code");
  update({ gone: true });
  expect(screen.getByRole("alert")).toHaveTextContent("Not approved");
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
});

test("an expired request says so in its place", () => {
  const { update } = show(() => ({}));
  update({ now: 600_000 });
  expect(screen.getByRole("status")).toHaveTextContent("Expired");
});

test("a button that has just moved takes no press", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
  const { calls, update } = show(() => ({}));
  update({ above: "another" });
  clock.mockReturnValue(1_500);
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await Promise.resolve();
  expect(calls).toHaveLength(0);
  clock.mockReturnValue(1_600);
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(calls).toHaveLength(1));
});
