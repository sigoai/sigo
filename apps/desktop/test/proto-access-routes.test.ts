import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { issuedTicketSchema, ownerDevicesSchema, ticketStatusSchema } from "@sigo/access/contract";
import {
  createDaemonRpcServer,
  DaemonRpcError,
  DeviceAccessService,
  EnvironmentService,
  OWNER_ONLY_DOMAIN_CODE,
  OwnerAccessService,
  StatusCode,
  TicketState,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { openLocalSession } from "@sigo/secure-channel";
import { afterEach, describe, expect, it } from "vitest";

import { HostDaemonClient } from "../src/host-daemon-client.ts";
import { createUnixSocketCarrier } from "../src/unix-socket-carrier.ts";
import { DAEMON_SOCKET_FILE } from "../src/unix-socket-path.ts";
import { serveWorkbenchApi } from "../src/workbench-protocol.ts";

const DEVICE_A = "a".repeat(64);
const DEVICE_B = "b".repeat(64);
const UNKNOWN_DEVICE = "f".repeat(64);

describe("Desktop proto OwnerAccessService & DeviceAccessService routes", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join("/tmp", `${prefix}-`));
    chmodSync(dir, 0o700);
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  async function startMockAccessDaemon(
    stateDirectory: string,
    options: { denyOwnerOnly?: boolean } = {},
  ) {
    const socketPath = join(stateDirectory, DAEMON_SOCKET_FILE);
    const sessions: { close(): void }[] = [];
    let policy: "trust" | "approve" = "trust";
    let confirmed = false;
    let revoked = false;
    const pending = new Set<string>([DEVICE_B]);
    const tickets = new Map<
      string,
      { expiresAtMs: number; redeemed?: { name: string | null; kind: string | null } }
    >();

    const register = (rpc: DaemonRpcServer) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => ({
        protocolVersion: 1,
        appVersion: "1.0.0",
        features: [],
        daemon: {
          environmentId: "env-access-test",
          appVersion: "1.0.0",
          protocolVersions: [1],
          features: [],
          pid: 4242,
          startedAtMs: 1_700_000_000_000,
          host: "cli",
        },
        degraded: [],
      }));

      const guardOwner = () => {
        if (options.denyOwnerOnly) {
          throw new DaemonRpcError(
            StatusCode.PERMISSION_DENIED,
            OWNER_ONLY_DOMAIN_CODE,
            "Only the local owner may call this procedure.",
          );
        }
      };

      const rejectDeviceOnly = (): never => {
        throw new DaemonRpcError(
          StatusCode.PERMISSION_DENIED,
          "device_only",
          "Only a remote device over a Secure channel may call this procedure.",
        );
      };

      rpc.handleUnary(DeviceAccessService.method.listDevices, rejectDeviceOnly);
      rpc.handleUnary(DeviceAccessService.method.setPolicy, rejectDeviceOnly);
      rpc.handleUnary(DeviceAccessService.method.redeemTicket, rejectDeviceOnly);

      rpc.handleUnary(OwnerAccessService.method.listOwnerDevices, () => {
        guardOwner();
        return {
          policy,
          devices: revoked
            ? []
            : [
                {
                  id: DEVICE_A,
                  name: "Pixel 8",
                  hasName: true,
                  kind: "phone",
                  hasKind: true,
                  addedVia: "account",
                  addedAtMs: 1_700_000_000_100,
                  hasAddedAt: true,
                  lastActiveAtMs: 1_700_000_000_200,
                  hasLastActiveAt: true,
                  online: true,
                  confirmed,
                },
              ],
          approvals: [...pending].map((id) => ({
            deviceId: id,
            name: "iPad Air",
            hasName: true,
            kind: "tablet",
            hasKind: true,
            code: "ABCD-2345",
            expiresAtMs: Date.now() + 600_000,
          })),
          revoked: revoked ? [{ id: DEVICE_A, revokedAtMs: 1_700_000_000_300 }] : [],
        };
      });

      rpc.handleUnary(OwnerAccessService.method.setOwnerPolicy, (req) => {
        guardOwner();
        policy = req.policy === "approve" ? "approve" : "trust";
        return { policy };
      });

      rpc.handleUnary(OwnerAccessService.method.confirmOwnerDevice, (req) => {
        guardOwner();
        if (req.deviceId !== DEVICE_A || revoked) {
          throw new DaemonRpcError(StatusCode.NOT_FOUND, "unknown_device", "Device was not found.");
        }
        confirmed = true;
        return { done: true, policy };
      });

      rpc.handleUnary(OwnerAccessService.method.revokeOwnerDevice, (req) => {
        guardOwner();
        if (req.deviceId !== DEVICE_A || revoked) {
          throw new DaemonRpcError(StatusCode.NOT_FOUND, "unknown_device", "Device was not found.");
        }
        revoked = true;
        return { done: true, policy };
      });

      rpc.handleUnary(OwnerAccessService.method.restoreOwnerDevice, (req) => {
        guardOwner();
        if (req.deviceId !== DEVICE_A || !revoked) {
          throw new DaemonRpcError(
            StatusCode.NOT_FOUND,
            "unknown_device",
            "Revoked device was not found.",
          );
        }
        revoked = false;
        return { done: true, policy };
      });

      rpc.handleUnary(OwnerAccessService.method.approveOwnerDevice, (req) => {
        guardOwner();
        if (!pending.delete(req.deviceId)) {
          throw new DaemonRpcError(
            StatusCode.NOT_FOUND,
            "unknown_request",
            "Pending approval request was not found.",
          );
        }
        return { done: true, policy };
      });

      rpc.handleUnary(OwnerAccessService.method.denyOwnerDevice, (req) => {
        guardOwner();
        if (!pending.delete(req.deviceId)) {
          throw new DaemonRpcError(
            StatusCode.NOT_FOUND,
            "unknown_request",
            "Pending approval request was not found.",
          );
        }
        return { done: true, policy };
      });

      let ticketSeq = 0;
      rpc.handleUnary(OwnerAccessService.method.issueTicket, () => {
        guardOwner();
        ticketSeq += 1;
        const ticket = `${String(ticketSeq).padStart(3, "0")}${"T".repeat(40)}`;
        const expiresAtMs = Date.now() + 600_000;
        tickets.set(ticket, { expiresAtMs });
        return {
          ticket,
          expiresAtMs,
          environmentId: "env-access-test",
          fingerprint: "A".repeat(43),
          computer: "workstation",
        };
      });

      rpc.handleUnary(OwnerAccessService.method.getTicketStatus, (req) => {
        guardOwner();
        const entry = tickets.get(req.ticket);
        if (!entry) {
          return {
            state: TicketState.EXPIRED,
            expiresAtMs: 0,
            deviceName: "",
            hasDeviceName: false,
            deviceKind: "",
            hasDeviceKind: false,
          };
        }
        if (entry.redeemed) {
          return {
            state: TicketState.REDEEMED,
            expiresAtMs: 0,
            deviceName: entry.redeemed.name ?? "",
            hasDeviceName: entry.redeemed.name !== null,
            deviceKind: entry.redeemed.kind ?? "",
            hasDeviceKind: entry.redeemed.kind !== null,
          };
        }
        return {
          state: TicketState.WAITING,
          expiresAtMs: entry.expiresAtMs,
          deviceName: "",
          hasDeviceName: false,
          deviceKind: "",
          hasDeviceKind: false,
        };
      });

      rpc.handleUnary(OwnerAccessService.method.cancelTicket, (req) => {
        guardOwner();
        const entry = tickets.get(req.ticket);
        if (entry && !entry.redeemed) {
          tickets.delete(req.ticket);
        }
        return { done: true };
      });
    };

    const server = createServer((socket) => {
      const carrier = createUnixSocketCarrier(socket, new AbortController().signal);
      void openLocalSession(carrier, "responder").then((session) => {
        sessions.push(session);
        register(createDaemonRpcServer(session));
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    chmodSync(socketPath, 0o600);
    return {
      markTicketRedeemed(ticket: string, name: string | null, kind: string | null) {
        const entry = tickets.get(ticket);
        if (entry) entry.redeemed = { name, kind };
      },
      async stop() {
        for (const session of sessions) session.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(socketPath, { force: true });
      },
    };
  }

  it("dispatches owner access routes over Unix socket and enforces device_only and validation", async () => {
    const stateDir = makeTempDir("sigo-proto-access");
    const mock = await startMockAccessDaemon(stateDir);
    cleanups.push(() => mock.stop());

    const client = new HostDaemonClient({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
      protocol: "proto",
    });
    cleanups.push(() => client.close());
    const window = { lifetime: new AbortController(), hostDaemon: client.session() };
    const post = (path: string, body: unknown = {}) =>
      serveWorkbenchApi(
        new Request(`sigo-local://workbench${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        window,
      );

    // List owner devices
    const listed = await post("/api/access/devices");
    expect(listed.status).toBe(200);
    const initial = ownerDevicesSchema.parse(await listed.json());
    expect(initial.policy).toBe("trust");
    expect(initial.devices[0]).toMatchObject({ id: DEVICE_A, name: "Pixel 8", confirmed: false });
    expect(initial.approvals[0]).toMatchObject({ deviceId: DEVICE_B, code: "ABCD-2345" });

    // Policy toggle
    const setPolicy = await post("/api/access/policy", { policy: "approve" });
    expect(setPolicy.status).toBe(200);
    expect(await setPolicy.json()).toEqual({ policy: "approve" });

    // Confirm, revoke, restore
    expect((await post("/api/access/devices/confirm", { deviceId: DEVICE_A })).status).toBe(200);
    expect((await post("/api/access/devices/revoke", { deviceId: DEVICE_A })).status).toBe(200);
    const afterRevoke = ownerDevicesSchema.parse(await (await post("/api/access/devices")).json());
    expect(afterRevoke.devices).toHaveLength(0);
    expect(afterRevoke.revoked).toHaveLength(1);
    expect((await post("/api/access/devices/restore", { deviceId: DEVICE_A })).status).toBe(200);

    // Approve pending request, then second approve returns 404 unknown_request
    expect((await post("/api/access/approvals/approve", { deviceId: DEVICE_B })).status).toBe(200);
    const secondApprove = await post("/api/access/approvals/approve", { deviceId: DEVICE_B });
    expect(secondApprove.status).toBe(404);
    expect(await secondApprove.json()).toEqual({ error: "unknown_request" });

    // Unknown device and invalid requests
    const missingConfirm = await post("/api/access/devices/confirm", { deviceId: UNKNOWN_DEVICE });
    expect(missingConfirm.status).toBe(404);
    expect(await missingConfirm.json()).toEqual({ error: "unknown_device" });

    const badPolicy = await post("/api/access/policy", { policy: "open" });
    expect(badPolicy.status).toBe(400);
    expect(await badPolicy.json()).toEqual({ error: "invalid_request" });

    const shortId = await post("/api/access/devices/revoke", { deviceId: "short" });
    expect(shortId.status).toBe(400);
    expect(await shortId.json()).toEqual({ error: "invalid_request" });

    // Tickets issue, status, cancel
    const issuedRes = await post("/api/access/tickets/issue");
    expect(issuedRes.status).toBe(200);
    const issued = issuedTicketSchema.parse(await issuedRes.json());
    const waitingRes = await post("/api/access/tickets/status", { ticket: issued.ticket });
    expect(waitingRes.status).toBe(200);
    expect(ticketStatusSchema.parse(await waitingRes.json())).toEqual({
      state: "waiting",
      expiresAt: issued.expiresAt,
    });
    expect((await post("/api/access/tickets/cancel", { ticket: issued.ticket })).status).toBe(200);
    const expiredRes = await post("/api/access/tickets/status", { ticket: issued.ticket });
    expect(ticketStatusSchema.parse(await expiredRes.json())).toEqual({ state: "expired" });

    // Redeemed ticket status (named device) and invalid ticket validation
    const redeemedIssued = issuedTicketSchema.parse(
      await (await post("/api/access/tickets/issue")).json(),
    );
    mock.markTicketRedeemed(redeemedIssued.ticket, "iPhone 17 Pro", "phone");
    const redeemedRes = await post("/api/access/tickets/status", {
      ticket: redeemedIssued.ticket,
    });
    expect(redeemedRes.status).toBe(200);
    expect(ticketStatusSchema.parse(await redeemedRes.json())).toEqual({
      state: "redeemed",
      device: { name: "iPhone 17 Pro", kind: "phone" },
    });
    const invalidTicketStatus = await post("/api/access/tickets/status", { ticket: "x" });
    expect(invalidTicketStatus.status).toBe(400);
    expect(await invalidTicketStatus.json()).toEqual({ error: "invalid_request" });

    // Device-only endpoints return 403 device_only for local owner
    const deviceOnlyList = await post("/api/devices");
    expect(deviceOnlyList.status).toBe(403);
    expect(await deviceOnlyList.json()).toEqual({ error: "device_only" });

    const deviceOnlyPolicy = await post("/api/policy", { policy: "approve" });
    expect(deviceOnlyPolicy.status).toBe(403);
    expect(await deviceOnlyPolicy.json()).toEqual({ error: "device_only" });

    const deviceOnlyTicket = await post("/api/ticket", { ticket: "A".repeat(43) });
    expect(deviceOnlyTicket.status).toBe(403);
    expect(await deviceOnlyTicket.json()).toEqual({ error: "device_only" });
  });

  it("maps owner_only refusals to HTTP 403", async () => {
    const stateDir = makeTempDir("sigo-proto-access-acl");
    const mock = await startMockAccessDaemon(stateDir, { denyOwnerOnly: true });
    cleanups.push(() => mock.stop());

    const client = new HostDaemonClient({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
      protocol: "proto",
    });
    cleanups.push(() => client.close());
    const window = { lifetime: new AbortController(), hostDaemon: client.session() };

    const res = await serveWorkbenchApi(
      new Request("sigo-local://workbench/api/access/devices", { method: "POST", body: "{}" }),
      window,
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "owner_only" });
  });
});
