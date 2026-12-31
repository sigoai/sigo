import { describe, expect, test, vi } from "vitest";

import {
  createDesktopBridgeClient,
  createDesktopCarrierOpener,
  decodeWebToNative,
  DesktopBridgeActionError,
  DesktopCarrierRpcError,
  encodeNativeToWeb,
  SensitiveActionErrorCode,
  type DesktopBridgeTransport,
  type NativeToWebInit,
  type WebToNative,
} from "./index.ts";

function createFakeTransport() {
  const sent: WebToNative[] = [];
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const transport: DesktopBridgeTransport = {
    host: "desktop",
    serviceOrigin: "https://api.sigo.sh",
    send(bytes) {
      sent.push(decodeWebToNative(bytes));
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
    emit(message: NativeToWebInit) {
      const encoded = encodeNativeToWeb(message);
      for (const listener of Array.from(listeners)) listener(encoded);
    },
  };
}

describe("createDesktopCarrierOpener", () => {
  test.each(["dispose", "sign-out"])(
    "bridge %s releases pending opens and readers",
    async (action) => {
      const fake = createFakeTransport();
      const client = createDesktopBridgeClient(fake.transport);
      const opener = createDesktopCarrierOpener({ client, environmentId: "env-local-1" });
      const signal = new AbortController().signal;
      const ready = opener.open({ priority: "control", metadata: Uint8Array.of(1) }, signal);
      fake.emit({
        requestId: "",
        payload: { case: "carrierStreamOpened", value: { streamId: 1 } },
      });
      const stream = await ready;
      const reading = stream.messages[Symbol.asyncIterator]().next();
      const opening = opener.open({ priority: "control", metadata: Uint8Array.of(2) }, signal);
      if (action === "dispose") client.dispose();
      else client.requestSignOut();
      expect(stream.signal.aborted).toBe(true);
      await Promise.all([
        expect(opening).rejects.toThrow("Stream reset"),
        expect(reading).rejects.toThrow("Stream reset"),
      ]);
      opener.dispose();
      client.dispose();
    },
  );

  test.each(["send", "close"])(
    "a failed carrier %s releases its pending reader",
    async (action) => {
      const fake = createFakeTransport();
      const client = createDesktopBridgeClient(fake.transport);
      const opener = createDesktopCarrierOpener({ client, environmentId: "env-local-1" });
      try {
        const ready = opener.open(
          { priority: "control", metadata: Uint8Array.of(1) },
          new AbortController().signal,
        );
        fake.emit({
          requestId: "",
          payload: { case: "carrierStreamOpened", value: { streamId: 1 } },
        });
        const stream = await ready;
        const reading = stream.messages[Symbol.asyncIterator]()
          .next()
          .catch((error: unknown) => error);
        const failure = new Error("Bridge unavailable");
        vi.spyOn(fake.transport, "send").mockImplementationOnce(() => {
          throw failure;
        });
        const result =
          action === "send"
            ? await stream.send(Uint8Array.of(2)).catch((error: unknown) => error)
            : stream.close();
        expect(result).toBe(action === "send" ? failure : undefined);
        expect(stream.signal.aborted).toBe(true);
        await expect(reading).resolves.toBe(failure);
        await stream.finished;
        expect(fake.sent.at(-1)?.payload.case).toBe("carrierResetStream");
      } finally {
        opener.dispose();
        client.dispose();
      }
    },
  );

  test("opens stream with metadata OpenHeader, streams frames, and closes cleanly", async () => {
    const fake = createFakeTransport();
    const client = createDesktopBridgeClient(fake.transport);
    const opener = createDesktopCarrierOpener({ client, environmentId: "env-local-1" });

    const header = new Uint8Array([0x0a, 0x05, 0x2f, 0x62, 0x6f, 0x74, 0x73]);
    const opening = opener.open(
      { priority: "control", compressible: false, metadata: header },
      new AbortController().signal,
    );

    expect(fake.sent).toHaveLength(1);
    const openMsg = fake.sent[0];
    expect(openMsg?.payload.case).toBe("carrierOpenStream");
    if (openMsg?.payload.case !== "carrierOpenStream") throw new Error("expected open");
    expect(openMsg.payload.value.streamId).toBe(1);
    expect(openMsg.payload.value.environmentId).toBe("env-local-1");
    expect(openMsg.payload.value.priority).toBe(0);
    expect(Array.from(openMsg.payload.value.openHeader)).toEqual(Array.from(header));

    fake.emit({
      requestId: "",
      payload: { case: "carrierStreamOpened", value: { streamId: 1 } },
    });
    const stream = await opening;

    await stream.send(new Uint8Array([1, 2, 3]));
    stream.close();

    expect(fake.sent[1]?.payload.case).toBe("carrierStreamFrame");
    expect(fake.sent[2]?.payload.case).toBe("carrierCloseStream");

    fake.emit({
      requestId: "",
      payload: {
        case: "carrierStreamData",
        value: { streamId: 1, data: new Uint8Array([0x00, 0xaa, 0xbb]) },
      },
    });
    fake.emit({
      requestId: "",
      payload: {
        case: "carrierStreamData",
        value: { streamId: 1, data: new Uint8Array([0x01]) },
      },
    });
    fake.emit({
      requestId: "",
      payload: { case: "carrierStreamClosed", value: { streamId: 1 } },
    });

    const received: number[][] = [];
    for await (const chunk of stream.messages) {
      received.push(Array.from(chunk));
    }
    expect(received).toEqual([[0x00, 0xaa, 0xbb], [0x01]]);
    await stream.finished;
    opener.dispose();
    client.dispose();
  });

  test("buffers first send(openHeaderBytes) into CarrierOpenStream when metadata is omitted", async () => {
    const fake = createFakeTransport();
    const client = createDesktopBridgeClient(fake.transport);
    const opener = createDesktopCarrierOpener({ client, environmentId: "env-remote-2" });

    const stream = await opener.open({ priority: "bulk" }, new AbortController().signal);
    expect(fake.sent).toHaveLength(0);

    const openHeader = new Uint8Array([0x0a, 0x04, 0x74, 0x65, 0x73, 0x74]);
    const firstSend = stream.send(openHeader);
    expect(fake.sent).toHaveLength(1);
    const openMsg = fake.sent[0];
    expect(openMsg?.payload.case).toBe("carrierOpenStream");
    if (openMsg?.payload.case !== "carrierOpenStream") throw new Error("expected open");
    expect(openMsg.payload.value.priority).toBe(4);
    expect(Array.from(openMsg.payload.value.openHeader)).toEqual(Array.from(openHeader));

    fake.emit({
      requestId: "",
      payload: { case: "carrierStreamOpened", value: { streamId: openMsg.payload.value.streamId } },
    });
    await firstSend;

    await stream.send(new Uint8Array([9, 8]));
    expect(fake.sent[1]?.payload.case).toBe("carrierStreamFrame");

    opener.dispose();
    client.dispose();
  });

  test("rejects an opening when the native sending half closes before acknowledging it", async () => {
    const fake = createFakeTransport();
    const client = createDesktopBridgeClient(fake.transport);
    const opener = createDesktopCarrierOpener({ client, environmentId: "env-local" });
    try {
      const failed = vi.fn();
      void opener
        .open({ priority: "control", metadata: Uint8Array.of(1) }, new AbortController().signal)
        .catch(failed);
      fake.emit({
        requestId: "",
        payload: { case: "carrierStreamClosed", value: { streamId: 1 } },
      });
      await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    } finally {
      opener.dispose();
      client.dispose();
    }
  });

  test("does not write a waiting frame after closing the sending half", async () => {
    const fake = createFakeTransport();
    const client = createDesktopBridgeClient(fake.transport);
    const opener = createDesktopCarrierOpener({ client, environmentId: "env-local" });
    try {
      const stream = await opener.open({ priority: "bulk" }, new AbortController().signal);
      const opening = stream.send(Uint8Array.of(1));
      const writing = stream.send(Uint8Array.of(2));
      stream.close();
      fake.emit({
        requestId: "",
        payload: { case: "carrierStreamOpened", value: { streamId: 1 } },
      });
      await opening;
      await expect(writing).rejects.toThrow("closed");
      expect(fake.sent.map(({ payload }) => payload.case)).toEqual([
        "carrierOpenStream",
        "carrierCloseStream",
      ]);
    } finally {
      opener.dispose();
      client.dispose();
    }
  });

  test("rejects immediately with DaemonRpcError-shaped error on CarrierStreamReset", async () => {
    const fake = createFakeTransport();
    const client = createDesktopBridgeClient(fake.transport);
    const opener = createDesktopCarrierOpener({ client, environmentId: "env-local-1" });

    const opening = opener.open(
      { priority: "control", metadata: new Uint8Array([0x0a, 0x01, 0x2f]) },
      new AbortController().signal,
    );

    fake.emit({
      requestId: "",
      payload: {
        case: "carrierStreamReset",
        value: {
          streamId: 1,
          statusCode: 7,
          domainCode: "carrier_service_denied",
          message: "TerminalService is denied.",
        },
      },
    });

    await expect(opening).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof DesktopCarrierRpcError &&
        error.name === "DaemonRpcError" &&
        error.status === 7 &&
        error.domainCode === "carrier_service_denied" &&
        error.rpcMessage === "TerminalService is denied."
      );
    });
    opener.dispose();
    client.dispose();
  });

  test("sends CarrierResetStream when caller aborts signal", async () => {
    const fake = createFakeTransport();
    const client = createDesktopBridgeClient(fake.transport);
    const opener = createDesktopCarrierOpener({ client, environmentId: "env-local-1" });
    const controller = new AbortController();

    const opening = opener.open(
      { priority: "control", metadata: new Uint8Array([0x0a, 0x02, 0x2f, 0x61]) },
      controller.signal,
    );
    controller.abort(new Error("user cancelled"));
    await expect(opening).rejects.toThrow(/reset|aborted|cancelled/i);

    expect(fake.sent.some((m) => m.payload.case === "carrierResetStream")).toBe(true);
    opener.dispose();
    client.dispose();
  });

  test("round-trips sendOwnerAccessAction for JSON payload and cancelled errors", async () => {
    const fake = createFakeTransport();
    const client = createDesktopBridgeClient(fake.transport);

    const listPromise = client.sendOwnerAccessAction("env-local-1", {
      case: "listOwnerDevices",
      value: {},
    });
    const listReq = fake.sent[0];
    expect(listReq?.payload.case).toBe("ownerAccessAction");
    if (!listReq) throw new Error("expected listReq");
    fake.emit({
      requestId: listReq.requestId,
      payload: {
        case: "ownerAccessAction",
        value: {
          outcome: {
            case: "payloadJson",
            value: new TextEncoder().encode('{"policy":"trust"}'),
          },
        },
      },
    });
    const payload = await listPromise;
    expect(new TextDecoder().decode(payload)).toBe('{"policy":"trust"}');

    const approvePromise = client.sendOwnerAccessAction("env-local-1", {
      case: "approveOwnerDevice",
      value: {
        deviceId: "dev-1",
        expectedCode: "ABCD-EFGH",
        hasExpectedApproval: true,
        expectedExpiresAtMs: 12345n,
      },
    });
    const approveReq = fake.sent[1];
    if (!approveReq) throw new Error("expected approveReq");
    fake.emit({
      requestId: approveReq.requestId,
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
    await expect(approvePromise).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DesktopBridgeActionError && err.code === SensitiveActionErrorCode.CANCELLED,
    );
    client.dispose();
  });
});
