import { AddDeviceRefused, EnvironmentError } from "@sigo/access/client";
import {
  DEVICE_ACCESS_PATHS,
  issuedTicketSchema,
  OWNER_ACCESS_PATHS,
  ticketStatusSchema,
} from "@sigo/access/contract";
import {
  createDaemonRpcServer,
  DaemonRpcError,
  DeviceAccessService,
  OWNER_ONLY_DOMAIN_CODE,
  OwnerAccessService,
  StatusCode,
  TerminalService,
  TicketState,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession, type Session } from "@sigo/secure-channel";
import { afterEach, describe, expect, it } from "vitest";

import { callProtoAccessOrCatalogRoute } from "./proto-access.ts";
import { redeemProtoChannelTicket } from "./proto-relay.ts";

const VALID_TICKET = "A".repeat(43);

describe("proto-access & proto-relay Add phone ticket routes", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function openTestSession(setup: (server: DaemonRpcServer) => void): Promise<Session> {
    const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
    const [serverSession, clientSession] = await Promise.all([
      openLocalSession(serverCarrier, "responder").then((session) => {
        setup(createDaemonRpcServer(session));
        return session;
      }),
      openLocalSession(clientCarrier, "initiator"),
    ]);
    cleanups.push(() => {
      clientSession.close();
      serverSession.close();
    });
    return clientSession;
  }

  it("redeemProtoChannelTicket accepts trusted:true and distinguishes device_revoked vs invalid_ticket", async () => {
    let mode: "trusted" | "invalid_ticket" | "device_revoked" | "untrusted_body" = "trusted";
    const session = await openTestSession((server) => {
      server.handleUnary(DeviceAccessService.method.redeemTicket, (req) => {
        expect(req.ticket).toBe(VALID_TICKET);
        if (mode === "trusted") return { trusted: true };
        if (mode === "untrusted_body") return { trusted: false };
        throw new DaemonRpcError(StatusCode.PERMISSION_DENIED, mode, `Rejected: ${mode}`);
      });
    });

    await expect(
      redeemProtoChannelTicket(
        session,
        { ticket: VALID_TICKET, device: { name: "iPhone 17 Pro", kind: "phone" } },
        AbortSignal.timeout(5_000),
      ),
    ).resolves.toBeUndefined();

    mode = "invalid_ticket";
    await expect(
      redeemProtoChannelTicket(session, { ticket: VALID_TICKET }, AbortSignal.timeout(5_000)),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AddDeviceRefused);
      expect((error as AddDeviceRefused).reason).toBe("invalid_ticket");
      return true;
    });

    mode = "device_revoked";
    await expect(
      redeemProtoChannelTicket(session, { ticket: VALID_TICKET }, AbortSignal.timeout(5_000)),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AddDeviceRefused);
      expect((error as AddDeviceRefused).reason).toBe("device_revoked");
      return true;
    });

    mode = "untrusted_body";
    await expect(
      redeemProtoChannelTicket(session, { ticket: VALID_TICKET }, AbortSignal.timeout(5_000)),
    ).rejects.toThrow(EnvironmentError);
  });

  it("maps an expired deadline to a retryable 504 reply", async () => {
    const session = await openTestSession((server) => {
      server.handleUnary(TerminalService.method.listCatalog, () => {
        throw new DaemonRpcError(StatusCode.DEADLINE_EXCEEDED, "", "Expired.");
      });
    });
    await expect(callProtoAccessOrCatalogRoute(session, "/api/terminals", {})).resolves.toEqual({
      status: 504,
      body: { error: "timeout" },
    });
  });

  it("maps OwnerAccessService ticket issue, status (waiting/redeemed/expired), cancel, and ACL errors", async () => {
    let state: "waiting" | "redeemed_named" | "redeemed_unnamed" | "expired" = "waiting";
    const expiresAtMs = Date.now() + 300_000;
    let denyOwner = false;

    const session = await openTestSession((server) => {
      const checkOwner = () => {
        if (denyOwner) {
          throw new DaemonRpcError(
            StatusCode.PERMISSION_DENIED,
            OWNER_ONLY_DOMAIN_CODE,
            "Owner only",
          );
        }
      };
      server.handleUnary(OwnerAccessService.method.issueTicket, () => {
        checkOwner();
        return {
          ticket: VALID_TICKET,
          expiresAtMs,
          environmentId: "env-123",
          fingerprint: "F".repeat(43),
          computer: "ada-mac",
        };
      });
      server.handleUnary(OwnerAccessService.method.getTicketStatus, () => {
        checkOwner();
        if (state === "waiting") {
          return {
            state: TicketState.WAITING,
            expiresAtMs,
            deviceName: "",
            hasDeviceName: false,
            deviceKind: "",
            hasDeviceKind: false,
          };
        }
        if (state === "redeemed_named") {
          return {
            state: TicketState.REDEEMED,
            expiresAtMs: 0,
            deviceName: "iPhone 17 Pro",
            hasDeviceName: true,
            deviceKind: "phone",
            hasDeviceKind: true,
          };
        }
        if (state === "redeemed_unnamed") {
          return {
            state: TicketState.REDEEMED,
            expiresAtMs: 0,
            deviceName: "",
            hasDeviceName: false,
            deviceKind: "",
            hasDeviceKind: false,
          };
        }
        return {
          state: TicketState.EXPIRED,
          expiresAtMs: 0,
          deviceName: "",
          hasDeviceName: false,
          deviceKind: "",
          hasDeviceKind: false,
        };
      });
      server.handleUnary(OwnerAccessService.method.cancelTicket, () => {
        checkOwner();
        state = "expired";
        return { done: true };
      });
      server.handleUnary(DeviceAccessService.method.redeemTicket, () => {
        throw new DaemonRpcError(StatusCode.PERMISSION_DENIED, "device_only", "Device only");
      });
    });

    const issued = await callProtoAccessOrCatalogRoute(
      session,
      OWNER_ACCESS_PATHS.issueTicket,
      {},
      AbortSignal.timeout(5_000),
    );
    expect(issued?.status).toBe(200);
    expect(issuedTicketSchema.parse(issued?.body)).toEqual({
      ticket: VALID_TICKET,
      expiresAt: expiresAtMs,
      environmentId: "env-123",
      fingerprint: "F".repeat(43),
      computer: "ada-mac",
    });

    const waiting = await callProtoAccessOrCatalogRoute(
      session,
      OWNER_ACCESS_PATHS.ticketStatus,
      { ticket: VALID_TICKET },
      AbortSignal.timeout(5_000),
    );
    expect(waiting?.status).toBe(200);
    expect(ticketStatusSchema.parse(waiting?.body)).toEqual({
      state: "waiting",
      expiresAt: expiresAtMs,
    });

    state = "redeemed_named";
    const redeemedNamed = await callProtoAccessOrCatalogRoute(
      session,
      OWNER_ACCESS_PATHS.ticketStatus,
      { ticket: VALID_TICKET },
      AbortSignal.timeout(5_000),
    );
    expect(ticketStatusSchema.parse(redeemedNamed?.body)).toEqual({
      state: "redeemed",
      device: { name: "iPhone 17 Pro", kind: "phone" },
    });

    state = "redeemed_unnamed";
    const redeemedUnnamed = await callProtoAccessOrCatalogRoute(
      session,
      OWNER_ACCESS_PATHS.ticketStatus,
      { ticket: VALID_TICKET },
      AbortSignal.timeout(5_000),
    );
    expect(ticketStatusSchema.parse(redeemedUnnamed?.body)).toEqual({
      state: "redeemed",
      device: { name: null, kind: null },
    });

    const cancelled = await callProtoAccessOrCatalogRoute(
      session,
      OWNER_ACCESS_PATHS.cancelTicket,
      { ticket: VALID_TICKET },
      AbortSignal.timeout(5_000),
    );
    expect(cancelled).toEqual({ status: 200, body: { done: true } });

    const expired = await callProtoAccessOrCatalogRoute(
      session,
      OWNER_ACCESS_PATHS.ticketStatus,
      { ticket: VALID_TICKET },
      AbortSignal.timeout(5_000),
    );
    expect(ticketStatusSchema.parse(expired?.body)).toEqual({ state: "expired" });

    // Validation & ACL errors
    expect(
      await callProtoAccessOrCatalogRoute(
        session,
        OWNER_ACCESS_PATHS.ticketStatus,
        { ticket: "short" },
        AbortSignal.timeout(5_000),
      ),
    ).toEqual({ status: 400, body: { error: "invalid_request" } });
    expect(
      await callProtoAccessOrCatalogRoute(
        session,
        OWNER_ACCESS_PATHS.cancelTicket,
        { ticket: "short" },
        AbortSignal.timeout(5_000),
      ),
    ).toEqual({ status: 400, body: { error: "invalid_request" } });
    expect(
      await callProtoAccessOrCatalogRoute(
        session,
        DEVICE_ACCESS_PATHS.ticket,
        { ticket: VALID_TICKET },
        AbortSignal.timeout(5_000),
      ),
    ).toEqual({ status: 403, body: { error: "device_only" } });

    denyOwner = true;
    expect(
      await callProtoAccessOrCatalogRoute(
        session,
        OWNER_ACCESS_PATHS.issueTicket,
        {},
        AbortSignal.timeout(5_000),
      ),
    ).toEqual({ status: 403, body: { error: "owner_only" } });
  });
});
