import {
  DaemonRpcError,
  DOMAIN_CODES,
  InboxOpenStatus,
  NotificationsService,
  PushDeliveryState,
  PushPlatform,
  StatusCode,
  type RegisterPushRequest,
  type ReportHandoffFocusRequest,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient, serveTestRpc } from "@sigo/daemon-protocol/testing";
import { describe, expect, it } from "vitest";

import {
  openInboxFromPush,
  registerPush,
  reportHandoffFocus,
  reportHandoffPresence,
} from "../client.ts";

const reference = { environmentId: "env-1", coreId: "core-1", terminalId: "t7" };
const deliveryId = "3f1f7f0e-6f0c-4d0c-8a53-0f6f6b1f2a11";

describe("NotificationsService client", () => {
  it("registers a push token with its optional Live Activity and gateway credentials", async () => {
    const received: RegisterPushRequest[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(NotificationsService.method.registerPush, (request) => {
        received.push(request);
        return {};
      });
    });
    const registration = {
      registration: deliveryId,
      encryptionKey: `${"A".repeat(43)}=`,
      token: "ExpoPushToken[abc]",
      platform: "ios" as const,
    };
    await registerPush(rpc, registration);
    await registerPush(rpc, {
      ...registration,
      platform: "android",
      doneOnlyWhenAway: false,
      liveActivity: { installation: deliveryId, displayKey: "display-key" },
      gatewayCredential: { gateway: "https://push.example", credential: "secret" },
    });

    expect(received[0]).toMatchObject({
      ...registration,
      platform: PushPlatform.IOS,
      hasDoneOnlyWhenAway: true,
      doneOnlyWhenAway: true,
    });
    expect(received[0]?.liveActivity).toBeUndefined();
    expect(received[0]?.gatewayCredential).toBeUndefined();
    expect(received[1]).toMatchObject({
      platform: PushPlatform.ANDROID,
      doneOnlyWhenAway: false,
      liveActivity: { installation: deliveryId, displayKey: "display-key" },
      gatewayCredential: { gateway: "https://push.example", credential: "secret" },
    });
  });

  it("names the pushed item by delivery, request, or terminal and reads where it stands", async () => {
    const targets: unknown[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(NotificationsService.method.openInboxFromPush, ({ target }) => {
        targets.push(target);
        if (target.case === "deliveryId")
          return {
            status: InboxOpenStatus.CURRENT,
            reference,
            delivery: {
              state: PushDeliveryState.PROVIDER_ACCEPTED,
              hasReadAt: true,
              readAt: 1_734_200_000_000,
            },
          };
        if (target.case === "request") return { status: InboxOpenStatus.SUPERSEDED };
        return { status: InboxOpenStatus.TERMINAL_UNAVAILABLE };
      });
    });
    const request = { reference, createdAt: 1, turn: 2, blockedAt: 3 };

    await expect(openInboxFromPush(rpc, { deliveryId })).resolves.toEqual({
      status: "current",
      reference,
      delivery: { state: "provider_accepted", readAt: 1_734_200_000_000, handledAt: null },
    });
    await expect(openInboxFromPush(rpc, { request })).resolves.toEqual({ status: "superseded" });
    await expect(openInboxFromPush(rpc, { terminal: reference })).resolves.toEqual({
      status: "terminal_unavailable",
    });
    expect(targets).toMatchObject([
      { case: "deliveryId", value: deliveryId },
      { case: "request", value: request },
      { case: "terminal", value: reference },
    ]);
  });

  it("reports no focused terminal, a focused terminal, and computer presence", async () => {
    const focuses: ReportHandoffFocusRequest[] = [];
    const presences: unknown[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(NotificationsService.method.reportHandoffFocus, (request) => {
        focuses.push(request);
        return {};
      });
      server.handleUnary(NotificationsService.method.reportHandoffPresence, (request) => {
        presences.push(request);
        return {};
      });
    });
    await reportHandoffFocus(rpc, { terminal: { coreId: "core-1", terminalId: "t7" }, since: 5 });
    await reportHandoffFocus(rpc, { terminal: null, since: 6 });
    await reportHandoffPresence(rpc, { away: true, at: 7 });

    expect(focuses[0]).toMatchObject({
      terminal: { coreId: "core-1", terminalId: "t7" },
      since: 5,
    });
    expect(focuses[1]?.terminal).toBeUndefined();
    expect(focuses[1]?.since).toBe(6);
    expect(presences).toMatchObject([{ away: true, at: 7 }]);
  });

  it("keeps the status and domain code of a refusal", async () => {
    const rpc = createFakeRpcClient(() => {
      throw new DaemonRpcError(StatusCode.NOT_FOUND, DOMAIN_CODES.DELIVERY_UNAVAILABLE, "Gone");
    });
    await expect(openInboxFromPush(rpc, { deliveryId })).rejects.toMatchObject({
      status: StatusCode.NOT_FOUND,
      domainCode: DOMAIN_CODES.DELIVERY_UNAVAILABLE,
    });
  });
});
