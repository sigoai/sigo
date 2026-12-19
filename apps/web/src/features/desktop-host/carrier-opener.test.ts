import {
  BotsService,
  createDaemonRpcSession,
  DaemonRpcError,
  decodeOpenHeader,
  encodeMessageFrame,
  encodeTrailerFrame,
  FilesService,
  isDaemonRpcError,
  StatusCode,
  TerminalService,
} from "@sigo/daemon-protocol";
import {
  decodeWebToNative,
  DesktopBridgeActionError,
  encodeNativeToWeb,
  SensitiveActionErrorCode,
  type DesktopBridgeTransport,
  type NativeToWebInit,
  type WebToNative,
} from "@sigo/desktop-bridge";
import { describe, expect, test } from "vitest";

import { environmentClient } from "../environment/environment-api.ts";
import {
  applyDesktopOwnerAccessAction,
  createDesktopHostCarrierOpener,
  listDesktopOwnerDevices,
} from "./carrier-opener.ts";
import { createDesktopHost } from "./desktop-host.ts";

function createFakeBridge() {
  const sent: WebToNative[] = [];
  const listeners = new Set<(bytes: Uint8Array) => void>();
  let onMessage: ((message: WebToNative) => void) | undefined;

  const transport: DesktopBridgeTransport = {
    host: "desktop",
    serviceOrigin: "https://api.sigo.sh",
    send(bytes) {
      const decoded = decodeWebToNative(bytes);
      sent.push(decoded);
      onMessage?.(decoded);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    transport,
    sent,
    setHandler(handler: (message: WebToNative) => void) {
      onMessage = handler;
    },
    emit(message: NativeToWebInit) {
      const encoded = encodeNativeToWeb(message);
      for (const listener of Array.from(listeners)) listener(encoded);
    },
  };
}

describe("DesktopHost Environment carrier opener", () => {
  test("executes allowed BotsService RPC over createDaemonRpcSession", async () => {
    const bridge = createFakeBridge();
    const host = createDesktopHost(bridge.transport);
    const opener = createDesktopHostCarrierOpener(host, "env-local-1");
    const session = createDaemonRpcSession({
      open: (options, signal) => opener.open(options, signal),
      isGateError: () => false,
    });

    const openedMethods: string[] = [];
    bridge.setHandler((msg) => {
      if (msg.payload.case === "carrierOpenStream") {
        const { streamId, openHeader } = msg.payload.value;
        const header = decodeOpenHeader(openHeader);
        openedMethods.push(header.method);
        bridge.emit({
          requestId: "",
          payload: { case: "carrierStreamOpened", value: { streamId } },
        });
      } else if (msg.payload.case === "carrierCloseStream") {
        const { streamId } = msg.payload.value;
        bridge.emit({
          requestId: "",
          payload: {
            case: "carrierStreamData",
            value: {
              streamId,
              data: encodeMessageFrame(BotsService.method.listBots.output, { bots: [] }),
            },
          },
        });
        bridge.emit({
          requestId: "",
          payload: {
            case: "carrierStreamData",
            value: {
              streamId,
              data: encodeTrailerFrame({
                status: StatusCode.OK,
                domainCode: "",
                message: "",
                details: {},
              }),
            },
          },
        });
        bridge.emit({
          requestId: "",
          payload: { case: "carrierStreamClosed", value: { streamId } },
        });
      }
    });

    const reply = await session.rpc.unary(BotsService.method.listBots, {});
    expect(openedMethods).toEqual([BotsService.method.listBots.path]);
    expect(reply.bots).toEqual([]);

    opener.dispose();
    host.dispose();
  });

  test("surfaces default-deny CarrierStreamReset as DaemonRpcError for TerminalService and FilesService", async () => {
    const bridge = createFakeBridge();
    const host = createDesktopHost(bridge.transport);
    const opener = createDesktopHostCarrierOpener(host, "env-local-1");
    const session = createDaemonRpcSession({
      open: (options, signal) => opener.open(options, signal),
      isGateError: () => false,
    });

    bridge.setHandler((msg) => {
      if (msg.payload.case === "carrierOpenStream") {
        const { streamId, openHeader } = msg.payload.value;
        const header = decodeOpenHeader(openHeader);
        bridge.emit({
          requestId: "",
          payload: {
            case: "carrierStreamReset",
            value: {
              streamId,
              statusCode: StatusCode.PERMISSION_DENIED,
              domainCode: "carrier_service_denied",
              message: `Denied ${header.method}`,
            },
          },
        });
      }
    });

    for (const call of [
      () =>
        session.rpc.unary(TerminalService.method.sendInput, {
          data: new Uint8Array([0x0a]),
        }),
      async () => {
        for await (const _chunk of session.rpc.serverStream(FilesService.method.readFile, {
          root: "/tmp",
          path: "README.md",
        })) {
          // Should reject before yielding any chunk.
        }
      },
    ]) {
      await expect(call()).rejects.toSatisfy(
        (caught: unknown) =>
          caught instanceof DaemonRpcError &&
          isDaemonRpcError(caught) &&
          caught.status === StatusCode.PERMISSION_DENIED &&
          caught.domainCode === "carrier_service_denied",
      );
    }

    opener.dispose();
    host.dispose();
  });

  test("environmentClient in host:desktop mode uses carrier and forbids direct TS Secure channels", async () => {
    const bridge = createFakeBridge();
    const host = createDesktopHost(bridge.transport);
    const client = environmentClient({ via: "local", environmentId: "env-local-2" });

    await expect(client.channel()).rejects.toThrow(/Rust carrier/);

    bridge.setHandler((msg) => {
      if (msg.payload.case === "carrierOpenStream") {
        bridge.emit({
          requestId: "",
          payload: {
            case: "carrierStreamReset",
            value: {
              streamId: msg.payload.value.streamId,
              statusCode: StatusCode.PERMISSION_DENIED,
              domainCode: "carrier_service_denied",
              message: "Denied",
            },
          },
        });
      }
    });

    await expect(
      client.rpc.unary(TerminalService.method.sendInput, { data: new Uint8Array([0x0a]) }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DaemonRpcError && err.domainCode === "carrier_service_denied",
    );

    host.dispose();
  });

  test("listDesktopOwnerDevices and applyDesktopOwnerAccessAction validate JSON and surface cancellations", async () => {
    const bridge = createFakeBridge();
    const host = createDesktopHost(bridge.transport);
    const deviceId = "a".repeat(64);

    bridge.setHandler((msg) => {
      if (msg.payload.case !== "ownerAccessAction") return;
      const actionCase = msg.payload.value.action.case;
      if (actionCase === "listOwnerDevices") {
        bridge.emit({
          requestId: msg.requestId,
          payload: {
            case: "ownerAccessAction",
            value: {
              outcome: {
                case: "payloadJson",
                value: new TextEncoder().encode(
                  JSON.stringify({
                    policy: "approve",
                    approvals: [
                      {
                        deviceId,
                        name: "iPad Air",
                        kind: "tablet",
                        code: "ABCD-EFGH",
                        expiresAt: 1_797_654_999_000,
                      },
                    ],
                    devices: [],
                    revoked: [],
                  }),
                ),
              },
            },
          },
        });
      } else if (actionCase === "approveOwnerDevice") {
        bridge.emit({
          requestId: msg.requestId,
          payload: {
            case: "ownerAccessAction",
            value: {
              outcome: {
                case: "error",
                value: {
                  code: SensitiveActionErrorCode.CANCELLED,
                  message: "Action cancelled by user.",
                  httpStatus: 0,
                },
              },
            },
          },
        });
      }
    });

    const listed = await listDesktopOwnerDevices(host, "env-local-1");
    expect(listed.policy).toBe("approve");
    expect(listed.approvals).toHaveLength(1);
    expect(listed.approvals[0]?.code).toBe("ABCD-EFGH");

    await expect(
      applyDesktopOwnerAccessAction(host, { action: "approve", deviceId }, "env-local-1"),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DesktopBridgeActionError && err.code === SensitiveActionErrorCode.CANCELLED,
    );

    host.dispose();
  });
});
