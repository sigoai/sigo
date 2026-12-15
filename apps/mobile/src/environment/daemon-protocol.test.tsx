import {
  createDaemonRpcServer,
  DaemonRpcError,
  DeviceAccessService,
  EnvironmentService,
  RedeemGrantOutcome,
  StatusCode,
  UPDATE_CLIENT_DOMAIN_CODE,
  UPDATE_DAEMON_DOMAIN_CODE,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import {
  beginProtoChannelGrant,
  callProtoAccessOrCatalogRoute,
} from "@sigo/environment/proto-relay";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { act, type ReactNode } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ComputerUpdateCallout } from "../account/computer-screen.tsx";
import { daemonProtocol, negotiateMobileDaemonHello } from "./daemon-protocol.ts";

vi.mock("react-native", () => ({
  BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { create: (styles: object) => styles, hairlineWidth: 1 },
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));

vi.mock("../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    accent: "#000",
    fg: "#000",
    fgSubtle: "#000",
    line: "#000",
    lineHair: "#000",
    fillKey: "#000",
    fillKeyActive: "#000",
    fillStrong: "#000",
    surfaceCard: "#000",
    surfaceTerminal: "#000",
    statusAttention: "#f00",
    statusAttentionRing: "#f00",
    statusActive: "#f90",
    statusDone: "#0f0",
    statusIdle: "#888",
  }),
}));

vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone", kind: "phone" }),
}));

vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => ({ id: "relay:https://example.test|env-1" }),
}));

vi.mock("../account/terminal-tile.tsx", () => ({ TerminalTile: () => null }));

vi.mock("../ui/index.ts", async () => {
  const { createElement } = await import("react");
  return {
    Callout: ({
      children,
      testID,
      title,
    }: {
      children?: ReactNode;
      testID?: string;
      title?: ReactNode;
    }) => createElement("Text", { testID }, title, " ", children),
    SkeletonList: () => null,
  };
});

async function openProtoMuxPair(setup: (server: DaemonRpcServer) => void) {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [clientSession, serverSession] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  const server = createDaemonRpcServer(serverSession);
  setup(server);
  return {
    clientSession,
    close() {
      clientSession.close();
      serverSession.close();
    },
  };
}

describe("mobile build-time daemon protocol switch", () => {
  let root: Root | undefined;

  afterEach(() => {
    if (root) {
      act(() => root?.unmount());
      root = undefined;
    }
  });

  it("defaults to proto when EXPO_PUBLIC_SIGO_DAEMON_PROTOCOL is unset", () => {
    expect(daemonProtocol).toBe("proto");
  });

  it("negotiates hello over local mux cleanly", async () => {
    const pair = await openProtoMuxPair((rpc) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => ({
        protocolVersion: 1,
        appVersion: "2.0.0",
        features: [],
        daemon: {
          environmentId: "env-mobile",
          appVersion: "2.0.0",
          protocolVersions: [1],
          features: [],
          pid: 888,
          startedAtMs: 1_790_000_000_000,
          host: "cli",
        },
        degraded: [],
      }));
    });

    try {
      await expect(
        negotiateMobileDaemonHello(pair.clientSession, AbortSignal.timeout(5_000)),
      ).resolves.toEqual({ kind: "compatible", protocolVersion: 1, features: [] });
    } finally {
      pair.close();
    }
  });

  it("renders the matching update callout for update_client and update_daemon trailers", async () => {
    for (const { domainCode, action, expectedTitle, expectedBody } of [
      {
        domainCode: UPDATE_CLIENT_DOMAIN_CODE,
        action: "update_client",
        expectedTitle: "Update Sigo on this phone",
        expectedBody: "Install the latest Sigo app and reopen this computer.",
      },
      {
        domainCode: UPDATE_DAEMON_DOMAIN_CODE,
        action: "update_daemon",
        expectedTitle: "Update this computer",
        expectedBody: "sigo update",
      },
    ] as const) {
      const pair = await openProtoMuxPair((rpc) => {
        rpc.handleUnary(EnvironmentService.method.hello, () => {
          throw new DaemonRpcError(
            StatusCode.FAILED_PRECONDITION,
            domainCode,
            `Incompatible (${domainCode})`,
            { daemon_version: "2.5.0" },
          );
        });
      });

      let caught: unknown;
      try {
        await negotiateMobileDaemonHello(pair.clientSession, AbortSignal.timeout(5_000));
      } catch (error) {
        caught = error;
      } finally {
        pair.close();
      }

      expect(caught).toBeInstanceOf(EnvironmentUpdateRequired);
      const update = caught as EnvironmentUpdateRequired;
      expect(update.action).toBe(action);

      root = createRoot({ textComponentTypes: ["Text"] });
      act(() => {
        root?.render(
          <ComputerUpdateCallout action={update.action} testID="computer-update-required" />,
        );
      });
      const textOf = (node: TestInstance): string =>
        node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
      const text = textOf(root.container);
      expect(text).toContain(expectedTitle);
      expect(text).toContain(expectedBody);

      act(() => root?.unmount());
      root = undefined;
    }
  });

  it("enrolls and dispatches DeviceAccessService RPCs over the Relay proto transport", async () => {
    const deviceId = "a".repeat(64);
    const pair = await openProtoMuxPair((rpc) => {
      rpc.handleUnary(DeviceAccessService.method.redeemGrant, (req) => {
        expect(req.grant).toBe("signed-grant-jwt");
        return {
          outcome: RedeemGrantOutcome.TRUSTED,
          pendingExpiresAtMs: 0,
        };
      });
      rpc.handleUnary(DeviceAccessService.method.listDevices, () => ({
        currentDeviceId: deviceId,
        policy: "trust",
        devices: [
          {
            id: deviceId,
            name: "iPhone",
            hasName: true,
            kind: "phone",
            hasKind: true,
            addedVia: "account",
            addedAtMs: 1_790_000_000_000,
            hasAddedAt: true,
            lastActiveAtMs: 1_790_000_000_000,
            hasLastActiveAt: true,
            online: true,
            confirmed: true,
          },
        ],
        approvals: [],
      }));
    });

    try {
      const enrollment = await beginProtoChannelGrant(
        {
          key: { kty: "EC", crv: "P-256", x: "x".repeat(43), y: "y".repeat(43) },
          pin: "pin-value",
          sha256: (bytes) => new Uint8Array(32).fill(bytes.length & 0xff),
          label: { name: "iPhone", kind: "phone" },
          issueGrant: async () => "signed-grant-jwt",
        },
        AbortSignal.timeout(5_000),
      );
      await expect(
        enrollment.complete(pair.clientSession, "c".repeat(43), AbortSignal.timeout(5_000)),
      ).resolves.toEqual({});

      const listed = await callProtoAccessOrCatalogRoute(
        pair.clientSession,
        "/api/devices",
        {},
        AbortSignal.timeout(5_000),
      );
      expect(listed?.status).toBe(200);
      expect(listed?.body).toMatchObject({ currentDeviceId: deviceId, policy: "trust" });
    } finally {
      pair.close();
    }
  });
});
