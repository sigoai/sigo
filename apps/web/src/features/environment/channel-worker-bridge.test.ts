// @vitest-environment node
import {
  BotsService,
  ConnectorsService,
  createDaemonRpcServer,
  EnvironmentRequestUnsent,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { LocalOwnerRequired } from "@sigo/relay/channel-client";
import { createMemoryCarrierPair, openLocalSession, type Session } from "@sigo/secure-channel";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  channelPortInputSchema,
  type ChannelPortOutput,
  type ChannelScope,
} from "./channel-port.ts";
import { attachWebChannel, type WebChannelAttachment } from "./channel-worker-bridge.ts";
import { refuseProtoStream, serveProtoStream } from "./channel-worker-proto-stream.ts";
import { RemoteAccessRefused } from "./remote-refusal.ts";

const scope: ChannelScope = {
  service: "https://example.com",
  accountId: "account",
  environmentId: "cb207d1c-6518-4b54-9d4b-1593219143d2",
  identityPin: "",
};

type OpenRawStream = (signal?: AbortSignal) => Promise<ReturnType<Session["openStream"]>>;

describe("attachWebChannel protoSession", () => {
  let server: DaemonRpcServer;
  let raw: Session;
  let peer: Session;
  // The page keeps one Worker port for its lifetime, so every attachment shares this pair.
  const { port1: pagePort, port2: worker } = new MessageChannel();
  let channel: WebChannelAttachment;
  let attachmentId: string;
  let openRawStream: OpenRawStream | undefined;
  let onAttach: (id: string) => void = () => {};
  const serving = new AbortController();

  beforeAll(() => {
    // jsdom clones port messages into another realm, so run in Node with bare page event targets.
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false }));
    vi.stubGlobal(
      "SharedWorker",
      class {
        readonly port = pagePort;
      },
    );
    worker.addEventListener("message", ({ data, ports }: MessageEvent<unknown>) => {
      const message = channelPortInputSchema.parse(data);
      if (message.kind === "attach") onAttach(message.id);
      const [stream] = ports;
      if (message.kind !== "proto-stream" || !stream) return;
      serveProtoStream(
        {
          openRawStream: (_id, options, signal) =>
            openRawStream?.(signal) ?? Promise.resolve(raw.openStream(options)),
        },
        scope.environmentId,
        message,
        stream,
        serving.signal,
      );
    });
    worker.start();
  });

  beforeEach(async () => {
    const [left, right] = createMemoryCarrierPair();
    [raw, peer] = await Promise.all([
      openLocalSession(left, "initiator"),
      openLocalSession(right, "responder"),
    ]);
    server = createDaemonRpcServer(peer);
    openRawStream = undefined;
    const attached = new Promise<string>((resolve) => {
      onAttach = resolve;
    });
    channel = attachWebChannel(scope, {}, false);
    attachmentId = await attached;
  });
  afterEach(() => {
    channel.detach();
    server.dispose();
    raw.close();
    peer.close();
  });
  afterAll(() => {
    pagePort.close();
    worker.close();
    vi.unstubAllGlobals();
  });

  function publish(
    message: Pick<Extract<ChannelPortOutput, { kind: "status" }>, "kind" | "state">,
  ) {
    worker.postMessage({ ...message, id: attachmentId }, []);
  }

  const list = () => channel.protoSession().rpc.unary(ConnectorsService.method.listConnectors, {});

  it("round-trips a call through the channel Worker", async () => {
    server.handleUnary(ConnectorsService.method.listConnectors, () => ({ environmentId: "env-1" }));
    await expect(list()).resolves.toMatchObject({ environmentId: "env-1" });
  });

  it("ends an in-flight stream with the revocation and refuses the next call", async () => {
    let hostSignal: AbortSignal | undefined;
    server.handleServerStream(BotsService.method.streamBots, async function* (_input, context) {
      hostSignal = context.signal;
      yield {};
      await new Promise<void>((resolve) => {
        context.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    });
    const stream = channel.protoSession().rpc.serverStream(BotsService.method.streamBots, {});
    const events = stream[Symbol.asyncIterator]();
    await events.next();
    const next = events.next();
    publish({ kind: "status", state: { status: "offline", failure: "revoked" } });
    await expect(next).rejects.toMatchObject({
      name: "RemoteAccessRefused",
      reason: "device_revoked",
    });
    await vi.waitFor(() => expect(hostSignal?.aborted).toBe(true));
    await expect(list()).rejects.toBeInstanceOf(RemoteAccessRefused);
  });

  it.each([
    [{ status: "offline", failure: "owner-required" }, LocalOwnerRequired],
    [{ status: "update-required" }, EnvironmentUpdateRequired],
  ] as const)("refuses calls immediately in channel state %o", async (state, expected) => {
    publish({ kind: "status", state });
    await vi.waitFor(() => expect(channel.approvalStatus().state).toMatchObject(state));
    await expect(list()).rejects.toBeInstanceOf(expected);
  });

  it("reports a write as unsent when no live stream ever received it", async () => {
    openRawStream = () => Promise.reject(new Error("offline"));
    const write = channel
      .protoSession()
      .rpc.unary(ConnectorsService.method.disconnectConnector, { connectionId: "conn-1" });
    await expect(write).rejects.toBeInstanceOf(EnvironmentRequestUnsent);
  });

  it("keeps an interrupted write unconfirmed while the Worker has yet to answer", async () => {
    let opening: AbortSignal | undefined;
    openRawStream = (signal) => {
      opening = signal;
      return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    };
    const controller = new AbortController();
    const write = channel
      .protoSession()
      .rpc.unary(
        ConnectorsService.method.disconnectConnector,
        { connectionId: "conn-1" },
        { signal: controller.signal },
      );
    await vi.waitFor(() => expect(opening).toBeDefined());
    const failure = new Error("Canceled before the Worker replied");
    controller.abort(failure);
    await expect(write).rejects.toBe(failure);
    await vi.waitFor(() => expect(opening?.aborted).toBe(true));
    expect(serving.signal.aborted).toBe(false);
  });

  it("does not report a write as unsent once the live stream received it", async () => {
    server.handleUnary(ConnectorsService.method.disconnectConnector, () => {
      raw.close(new Error("channel lost"));
      return new Promise(() => {});
    });
    const error = await channel
      .protoSession()
      .rpc.unary(ConnectorsService.method.disconnectConnector, { connectionId: "conn-1" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(EnvironmentRequestUnsent);
  });

  it("settles a stream that the Worker refuses to serve", async () => {
    const { port1, port2 } = new MessageChannel();
    const refused = new Promise((resolve) => {
      port1.addEventListener("message", ({ data }) => resolve(data));
      port1.start();
    });
    refuseProtoStream(port2);
    await expect(refused).resolves.toMatchObject({ type: "error", code: "closed" });
    port1.close();
  });
});
