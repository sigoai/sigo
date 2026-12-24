import { AccessRefused, AddDeviceRefused } from "@sigo/access/client";
import type { ApprovalStatus } from "@sigo/access/contract";
import {
  AddDeviceCodeState,
  ApprovalState,
  createDaemonRpcServer,
  DaemonRpcError,
  DeviceAccessService,
  DOMAIN_CODES,
  OwnerAccessService,
  RedeemGrantOutcome,
  StatusCode,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { createMemoryCarrierPair, openLocalSession, type Session } from "@sigo/secure-channel";
import { describe, expect, it, vi } from "vitest";

import {
  applyOwnerAccessAction,
  cancelAddDeviceCode,
  decideDeviceApproval,
  getAddDeviceCodeStatus,
  issueAddDeviceCode,
  listOwnerDevices,
  listTrustedDevices,
} from "../client.ts";
import { beginGrantEnrollment, redeemAddDeviceCode } from "./device-enrollment.ts";

const CODE = "A".repeat(43);
const DEVICE_ID = "a".repeat(64);
const IDENTITY = {
  pin: "pin-value",
  key: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) },
  sha256: async (bytes: Uint8Array) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
} as const;
/** The code for `CODE` and `IDENTITY`. The Rust test of `verification_code` has the same example. */
const ADD_DEVICE_CODE = "JG2A-VW8R";
const signal = () => AbortSignal.timeout(5_000);

async function openTestSession(register: (server: DaemonRpcServer) => void): Promise<Session> {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [clientSession, serverSession] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  register(createDaemonRpcServer(serverSession));
  return clientSession;
}

const namedDevice = {
  id: DEVICE_ID,
  name: "iPhone",
  hasName: true,
  kind: "phone",
  hasKind: true,
  addedVia: "ticket",
  addedAtMs: 5,
  hasAddedAt: true,
  online: true,
  confirmed: true,
};

describe("DeviceAccessService client", () => {
  it("lists devices with absent names, kinds, and times as null", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(DeviceAccessService.method.listDevices, () => ({
        currentDeviceId: DEVICE_ID,
        policy: "approve",
        devices: [namedDevice, { id: "b".repeat(64), addedVia: "account" }],
        approvals: [{ deviceId: "c".repeat(64), code: "ABCD-2345", expiresAtMs: 9 }],
      }));
    });
    await expect(listTrustedDevices(rpc)).resolves.toEqual({
      currentDeviceId: DEVICE_ID,
      policy: "approve",
      devices: [
        {
          id: DEVICE_ID,
          name: "iPhone",
          kind: "phone",
          addedVia: "ticket",
          addedAt: 5,
          lastActiveAt: null,
          online: true,
          confirmed: true,
        },
        {
          id: "b".repeat(64),
          name: null,
          kind: null,
          addedVia: "account",
          addedAt: null,
          lastActiveAt: null,
          online: false,
          confirmed: false,
        },
      ],
      approvals: [
        { deviceId: "c".repeat(64), name: null, kind: null, code: "ABCD-2345", expiresAt: 9 },
      ],
    });
  });

  it("sends an approval decision to the matching method", async () => {
    const decided: string[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(DeviceAccessService.method.approveDevice, (request) => {
        decided.push(`approve ${request.deviceId} ${request.code} ${request.expiresAtMs}`);
        return { approved: true };
      });
      server.handleUnary(DeviceAccessService.method.denyDevice, ({ deviceId }) => {
        decided.push(`deny ${deviceId}`);
        return { denied: true };
      });
    });
    const asked = (deviceId: string) => ({ deviceId, code: "ABCD-2345", expiresAt: 9 });
    await decideDeviceApproval(rpc, asked("one"), "approve");
    await decideDeviceApproval(rpc, asked("two"), "deny");
    expect(decided).toEqual(["approve one ABCD-2345 9", "deny two"]);
  });
});

describe("OwnerAccessService client", () => {
  it("lists revoked devices and applies each action through its own method", async () => {
    const applied: string[] = [];
    const rpc = await serveTestRpc((server) => {
      const { method } = OwnerAccessService;
      server.handleUnary(method.listOwnerDevices, () => ({
        policy: "trust",
        devices: [namedDevice],
        revoked: [{ id: "d".repeat(64), revokedAtMs: 7 }],
      }));
      server.handleUnary(method.setOwnerPolicy, ({ policy }) => {
        applied.push(`policy ${policy}`);
        return { policy };
      });
      const record =
        (action: string) =>
        ({ deviceId }: { readonly deviceId: string }) => {
          applied.push(`${action} ${deviceId}`);
          return {};
        };
      server.handleUnary(method.approveOwnerDevice, record("approve"));
      server.handleUnary(method.denyOwnerDevice, record("deny"));
      server.handleUnary(method.confirmOwnerDevice, record("confirm"));
      server.handleUnary(method.revokeOwnerDevice, record("revoke"));
      server.handleUnary(method.restoreOwnerDevice, record("restore"));
    });
    await expect(listOwnerDevices(rpc)).resolves.toMatchObject({
      policy: "trust",
      devices: [{ id: DEVICE_ID }],
      revoked: [{ id: "d".repeat(64), revokedAt: 7 }],
    });
    await applyOwnerAccessAction(rpc, { action: "policy", policy: "approve" });
    for (const action of ["approve", "deny", "confirm", "revoke", "restore"] as const)
      await applyOwnerAccessAction(rpc, { action, deviceId: "x" });
    expect(applied).toEqual([
      "policy approve",
      "approve x",
      "deny x",
      "confirm x",
      "revoke x",
      "restore x",
    ]);
  });

  it("issues, reads, and cancels an Add phone code", async () => {
    const statuses = [
      { state: AddDeviceCodeState.WAITING, expiresAtMs: 8 },
      {
        state: AddDeviceCodeState.REDEEMED,
        deviceName: "iPhone 17 Pro",
        hasDeviceName: true,
        deviceKind: "phone",
        hasDeviceKind: true,
      },
      { state: AddDeviceCodeState.REDEEMED },
      { state: AddDeviceCodeState.EXPIRED },
    ];
    const canceled: string[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(OwnerAccessService.method.issueAddDeviceCode, () => ({
        code: CODE,
        expiresAtMs: 8,
        environmentId: "env-123",
        fingerprint: "F".repeat(43),
        environmentName: "ada-mac",
        policyEnforced: true,
      }));
      server.handleUnary(
        OwnerAccessService.method.getAddDeviceCodeStatus,
        () => statuses.shift() ?? {},
      );
      server.handleUnary(OwnerAccessService.method.cancelAddDeviceCode, ({ code }) => {
        canceled.push(code);
        return { done: true };
      });
    });
    await expect(issueAddDeviceCode(rpc)).resolves.toEqual({
      code: CODE,
      expiresAt: 8,
      environmentId: "env-123",
      fingerprint: "F".repeat(43),
      environmentName: "ada-mac",
    });
    const read = () => getAddDeviceCodeStatus(rpc, CODE);
    await expect(read()).resolves.toEqual({ state: "waiting", expiresAt: 8 });
    await expect(read()).resolves.toEqual({
      state: "redeemed",
      device: { name: "iPhone 17 Pro", kind: "phone" },
    });
    await expect(read()).resolves.toEqual({
      state: "redeemed",
      device: { name: null, kind: null },
    });
    await expect(read()).resolves.toEqual({ state: "expired" });
    await cancelAddDeviceCode(rpc, CODE);
    expect(canceled).toEqual([CODE]);
  });

  it("keeps the owner_only refusal for a Trusted device", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(OwnerAccessService.method.issueAddDeviceCode, () => {
        throw new DaemonRpcError(StatusCode.PERMISSION_DENIED, DOMAIN_CODES.OWNER_ONLY, "");
      });
    });
    await expect(issueAddDeviceCode(rpc)).rejects.toMatchObject({
      status: StatusCode.PERMISSION_DENIED,
      domainCode: DOMAIN_CODES.OWNER_ONLY,
    });
  });
});

describe("device enrollment", () => {
  it("redeems an Add phone code and tells a revoked device from a bad code", async () => {
    const answers: (() => { trusted: boolean })[] = [
      () => ({ trusted: true }),
      () => {
        throw new DaemonRpcError(StatusCode.PERMISSION_DENIED, DOMAIN_CODES.INVALID_TICKET, "");
      },
      () => {
        throw new DaemonRpcError(StatusCode.PERMISSION_DENIED, DOMAIN_CODES.DEVICE_REVOKED, "");
      },
      () => ({ trusted: false }),
      () => {
        throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "");
      },
    ];
    const session = await openTestSession((server) => {
      server.handleUnary(DeviceAccessService.method.getApprovalStatus, () => ({
        supportsAddDeviceApproval: true,
      }));
      server.handleUnary(DeviceAccessService.method.redeemAddDeviceCode, (request) => {
        expect(request).toMatchObject({
          code: CODE,
          device: { name: "iPhone 17 Pro", kind: "phone" },
        });
        return answers.shift()?.() ?? {};
      });
    });
    const redeem = () =>
      redeemAddDeviceCode(
        session,
        { code: CODE, device: { name: "iPhone 17 Pro", kind: "phone" } },
        signal(),
        IDENTITY,
      );
    await expect(redeem()).resolves.toEqual({});
    await expect(redeem()).rejects.toEqual(new AddDeviceRefused("invalid_ticket"));
    await expect(redeem()).rejects.toEqual(new AddDeviceRefused("device_revoked"));
    await expect(redeem()).rejects.toEqual(new AddDeviceRefused("invalid_ticket"));
    await expect(redeem()).rejects.toMatchObject({ status: StatusCode.UNAVAILABLE });
  });

  it("does not disclose an Add-device code to an older Host", async () => {
    const redeem = vi.fn(() => ({ trusted: true }));
    const session = await openTestSession((server) => {
      server.handleUnary(DeviceAccessService.method.getApprovalStatus, () => ({}));
      server.handleUnary(DeviceAccessService.method.redeemAddDeviceCode, redeem);
    });
    await expect(
      redeemAddDeviceCode(session, { code: CODE }, signal(), IDENTITY),
    ).rejects.toMatchObject({
      action: "update_daemon",
    });
    expect(redeem).not.toHaveBeenCalled();
  });

  it("shows the Add phone code derived on this device and waits for Access approval", async () => {
    const expiresAt = Date.now() + 60_000;
    const code = ADD_DEVICE_CODE;
    const pending = vi.fn();
    let pendingReads = 0;
    const session = await openTestSession((server) => {
      server.handleUnary(DeviceAccessService.method.getApprovalStatus, () => ({
        supportsAddDeviceApproval: true,
        state: pendingReads++ === 1 ? ApprovalState.PENDING : ApprovalState.APPROVED,
        expiresAtMs: expiresAt,
      }));
      server.handleUnary(DeviceAccessService.method.redeemAddDeviceCode, () => ({
        approval: { code, expiresAtMs: expiresAt },
      }));
    });
    const { approval } = await redeemAddDeviceCode(session, { code: CODE }, signal(), {
      ...IDENTITY,
      pending,
    });
    expect(pending).toHaveBeenCalledWith({ code, expiresAt }, expect.any(Function));
    expect(approval).toBeInstanceOf(Promise);
    await approval;
    expect(pendingReads).toBe(3);
  });

  it("refuses to wait when the computer shows another Add phone code, and withdraws the request", async () => {
    const pending = vi.fn();
    const withdraw = vi.fn(() => ({ disconnected: true }));
    const session = await openTestSession((server) => {
      server.handleUnary(DeviceAccessService.method.getApprovalStatus, () => ({
        supportsAddDeviceApproval: true,
        state: ApprovalState.PENDING,
      }));
      server.handleUnary(DeviceAccessService.method.redeemAddDeviceCode, () => ({
        approval: { code: "ABCD-EFGH", expiresAtMs: Date.now() + 60_000 },
      }));
      server.handleUnary(DeviceAccessService.method.logout, withdraw);
    });
    await expect(
      redeemAddDeviceCode(session, { code: CODE }, signal(), { ...IDENTITY, pending }),
    ).rejects.toEqual(new AddDeviceRefused("code_mismatch"));
    expect(pending).not.toHaveBeenCalled();
    expect(withdraw).toHaveBeenCalledOnce();
  });

  async function enroll(
    session: Session,
    pending?: (
      review: { code: string; expiresAt: number },
      cancel: (signal: AbortSignal) => Promise<void>,
    ) => void,
    approvalChanged?: (status: ApprovalStatus) => void,
  ) {
    const enrollment = await beginGrantEnrollment(
      {
        key: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) },
        pin: "pin-value",
        sha256: (bytes) => new Uint8Array(32).fill(bytes.length & 0xff),
        issueGrant: async () => "signed-grant",
        ...(pending && { pending }),
        ...(approvalChanged && { approvalChanged }),
      },
      signal(),
    );
    return enrollment.complete(session, "c".repeat(43), signal());
  }

  it("reports a rejected grant, and keeps other failures as they are", async () => {
    let status: StatusCode = StatusCode.PERMISSION_DENIED;
    const session = await openTestSession((server) => {
      server.handleUnary(DeviceAccessService.method.redeemGrant, () => {
        throw new DaemonRpcError(status, "invalid_grant", "");
      });
    });
    await expect(enroll(session)).rejects.toEqual(new AccessRefused("grant_rejected"));
    status = StatusCode.UNAVAILABLE;
    await expect(enroll(session)).rejects.toMatchObject({ status: StatusCode.UNAVAILABLE });
  });

  it("shows the verification code while approval is pending, and lets the device withdraw", async () => {
    const states = [ApprovalState.PENDING, ApprovalState.APPROVED];
    const expiresAt = Date.now() + 60_000;
    const loggedOut = vi.fn(() => ({ disconnected: true }));
    const session = await openTestSession((server) => {
      server.handleUnary(DeviceAccessService.method.redeemGrant, () => ({
        outcome: RedeemGrantOutcome.PENDING,
        pendingExpiresAtMs: expiresAt,
      }));
      server.handleUnary(DeviceAccessService.method.getApprovalStatus, () => ({
        state: states.shift() ?? ApprovalState.DENIED,
        expiresAtMs: expiresAt,
      }));
      server.handleUnary(DeviceAccessService.method.logout, loggedOut);
    });
    const pending = vi.fn();
    const seen: string[] = [];
    const { approval } = await enroll(session, pending, ({ state }) => seen.push(state));
    expect(pending).toHaveBeenCalledWith(
      { code: expect.stringMatching(/^.{4}-.{4}$/), expiresAt },
      expect.any(Function),
    );
    await approval;
    expect(seen).toEqual(["pending", "approved"]);
    await pending.mock.calls[0]?.[1](signal());
    expect(loggedOut).toHaveBeenCalledTimes(1);
  });
});
