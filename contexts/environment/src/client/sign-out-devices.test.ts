import { DaemonRpcError, DeviceAccessService, StatusCode } from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { describe, expect, it } from "vitest";

import { endDeviceTrust, endTrustOnComputers } from "../client.ts";

const DEVICE_ID = "a".repeat(64);
const signal = () => AbortSignal.timeout(5_000);

describe("ending device trust on sign-out", () => {
  it("revokes the device that is asking", async () => {
    const revoked: string[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(DeviceAccessService.method.listDevices, () => ({
        currentDeviceId: DEVICE_ID,
        policy: "approve",
      }));
      server.handleUnary(DeviceAccessService.method.revokeDevice, ({ deviceId }) => {
        revoked.push(deviceId);
        return { revoked: true };
      });
    });
    await endDeviceTrust(rpc, signal());
    expect(revoked).toEqual([DEVICE_ID]);
  });

  it("counts a computer that no longer trusts the device as done, and passes on other failures", async () => {
    let failure = new DaemonRpcError(StatusCode.PERMISSION_DENIED, "device_revoked", "");
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(DeviceAccessService.method.listDevices, () => {
        throw failure;
      });
    });
    await expect(endDeviceTrust(rpc, signal())).resolves.toBeUndefined();
    failure = new DaemonRpcError(StatusCode.UNAUTHENTICATED, "session_required", "");
    await expect(endDeviceTrust(rpc, signal())).resolves.toBeUndefined();
    failure = new DaemonRpcError(StatusCode.UNAVAILABLE, "unavailable", "");
    await expect(endDeviceTrust(rpc, signal())).rejects.toMatchObject({
      status: StatusCode.UNAVAILABLE,
    });
  });

  it("reports a computer on Environment protocol 1, which refuses to let a device remove itself", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(DeviceAccessService.method.listDevices, () => ({
        currentDeviceId: DEVICE_ID,
        policy: "approve",
      }));
      server.handleUnary(DeviceAccessService.method.revokeDevice, () => {
        throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, "current_device", "");
      });
    });
    const computers = [{ id: "old", name: "Studio", online: true }];
    await expect(
      endTrustOnComputers(computers, (_id, active) => endDeviceTrust(rpc, active)),
    ).resolves.toEqual(["Studio"]);
  });

  it("names offline, failing, and unresponsive computers without waiting past the deadline", async () => {
    const asked: string[] = [];
    const unreached = await endTrustOnComputers(
      [
        { id: "reached", name: "Studio", online: true },
        { id: "offline", name: "Laptop", online: false },
        { id: "failing", name: "Server", online: true },
        { id: "silent", name: "Desk", online: true },
      ],
      (id) => {
        asked.push(id);
        if (id === "failing") return Promise.reject(new Error("connection lost"));
        if (id === "silent") return new Promise(() => undefined);
        return Promise.resolve();
      },
      50,
    );
    expect(asked).toEqual(["reached", "failing", "silent"]);
    expect(unreached).toEqual(["Laptop", "Server", "Desk"]);
  });
});
