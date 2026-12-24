import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { expect, it } from "vitest";

import { decideDeviceApproval, listTrustedDevices } from "./device-access.ts";

it("lists trusted devices and pending approvals with absent fields as null", async () => {
  const rpc = createFakeRpcClient(() => ({
    currentDeviceId: "phone",
    policy: "approve",
    devices: [{ id: "phone", addedVia: "ticket", online: true, confirmed: true }],
    approvals: [{ deviceId: "tablet", code: "ABCD-1234", expiresAtMs: 9_000 }],
  }));
  await expect(listTrustedDevices(rpc)).resolves.toEqual({
    currentDeviceId: "phone",
    policy: "approve",
    devices: [
      {
        id: "phone",
        name: null,
        kind: null,
        addedVia: "ticket",
        addedAt: null,
        lastActiveAt: null,
        online: true,
        confirmed: true,
      },
    ],
    approvals: [
      { deviceId: "tablet", name: null, kind: null, code: "ABCD-1234", expiresAt: 9_000 },
    ],
  });
});

it("sends each approval decision to its own method", async () => {
  const calls: FakeRpcCall[] = [];
  const rpc = createFakeRpcClient((call) => {
    calls.push(call);
    return {};
  });
  const asked = { deviceId: "tablet", code: "ABCD-2345", expiresAt: 9_000 };
  await decideDeviceApproval(rpc, asked, "approve");
  await decideDeviceApproval(rpc, asked, "deny");
  expect(calls).toMatchObject([
    {
      method: "ApproveDevice",
      input: { deviceId: "tablet", code: "ABCD-2345", expiresAtMs: 9_000 },
    },
    { method: "DenyDevice", input: { deviceId: "tablet" } },
  ]);
});
