import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { describe, expect, it, vi } from "vitest";

import {
  APPROVAL_REQUIRED_DOMAIN_CODE,
  createDaemonRpcClient,
  createDaemonRpcServer,
  DaemonRpcError,
  decodeResponseFrame,
  DegradedCapabilityCode,
  encodeMessageFrame,
  encodeOpenHeader,
  encodeProto,
  encodeTrailerFrame,
  EnvironmentService,
  HelloRequestSchema,
  HelloResponseSchema,
  StatusCode,
  UPDATE_CLIENT_DOMAIN_CODE,
  UPDATE_DAEMON_DOMAIN_CODE,
  type HelloRequest,
  type HelloResponse,
  type ProtoMethodSpec,
} from "./index.ts";

async function openMuxPair() {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [clientSession, serverSession] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  return { clientSession, serverSession };
}

const serverStreamMethod: ProtoMethodSpec<
  (typeof EnvironmentService.method.hello.input)["_shape"] & {
    $typeName: "sigo.environment.v1.HelloRequest";
  },
  (typeof EnvironmentService.method.hello.output)["_shape"] & {
    $typeName: "sigo.environment.v1.HelloResponse";
  },
  "server_streaming"
> = {
  methodKind: "server_streaming",
  path: "/sigo.environment.v1.EnvironmentService/WatchHello",
  input: HelloRequestSchema,
  output: HelloResponseSchema,
};

const clientStreamMethod = {
  methodKind: "client_streaming" as const,
  path: "/sigo.environment.v1.EnvironmentService/CollectHello",
  input: HelloRequestSchema,
  output: HelloResponseSchema,
};

const bidiStreamMethod = {
  methodKind: "bidi_streaming" as const,
  path: "/sigo.environment.v1.EnvironmentService/ChatHello",
  input: HelloRequestSchema,
  output: HelloResponseSchema,
};

describe("mux RPC client and server", () => {
  it("completes a unary EnvironmentService.Hello call with daemon descriptor and degraded capabilities", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    const client = createDaemonRpcClient(clientSession);

    let observedTraceId = "";
    let observedDeadlineMs = 0;

    server.handleUnary(EnvironmentService.method.hello, (request, ctx) => {
      observedTraceId = ctx.traceId;
      observedDeadlineMs = ctx.deadlineMs;
      return {
        protocolVersion: 1,
        appVersion: "2.1.0",
        features: request.features,
        daemon: {
          environmentId: "env-local",
          appVersion: "2.1.0",
          protocolVersions: [1],
          features: ["owner-device-command"],
          pid: 12345,
          startedAtMs: 1_790_000_000_123,
          host: "cli",
        },
        degraded: [
          {
            module: "credentials",
            code: DegradedCapabilityCode.CREDENTIAL_UNAVAILABLE,
            message: "Keychain locked",
            recoveryAction: "Unlock login keychain",
          },
        ],
      };
    });

    const reply = await client.unary(
      EnvironmentService.method.hello,
      { protocolVersions: [1], appVersion: "1.9.0", features: ["owner-device-command"] },
      { deadlineMs: 5_000, traceId: "trace-hello-1" },
    );

    expect(observedTraceId).toBe("trace-hello-1");
    expect(observedDeadlineMs).toBe(5_000);
    expect(reply.protocolVersion).toBe(1);
    expect(reply.appVersion).toBe("2.1.0");
    expect(reply.daemon?.pid).toBe(12345);
    expect(typeof reply.daemon?.pid).toBe("number");
    expect(reply.daemon?.startedAtMs).toBe(1_790_000_000_123);
    expect(typeof reply.daemon?.startedAtMs).toBe("number");
    expect(reply.degraded[0]).toMatchObject({
      module: "credentials",
      code: DegradedCapabilityCode.CREDENTIAL_UNAVAILABLE,
      recoveryAction: "Unlock login keychain",
    });

    clientSession.close();
    serverSession.close();
  });

  it("decodes structured Trailer errors with domain codes and details", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    const client = createDaemonRpcClient(clientSession);

    const cases = [
      {
        status: StatusCode.FAILED_PRECONDITION,
        domainCode: UPDATE_CLIENT_DOMAIN_CODE,
        message: "Daemon requires protocol v2",
        details: { daemon_version: "3.0.0" },
      },
      {
        status: StatusCode.FAILED_PRECONDITION,
        domainCode: UPDATE_DAEMON_DOMAIN_CODE,
        message: "Client requires protocol v2",
        details: { daemon_version: "0.9.0" },
      },
      {
        status: StatusCode.PERMISSION_DENIED,
        domainCode: APPROVAL_REQUIRED_DOMAIN_CODE,
        message: "Device approval required",
        details: { code: "ABCD-1234" },
      },
    ] as const;

    let idx = 0;
    server.handleUnary(EnvironmentService.method.hello, () => {
      const next = cases[idx++];
      if (!next) throw new Error("Unexpected extra call.");
      throw new DaemonRpcError(next.status, next.domainCode, next.message, next.details);
    });

    for (const expected of cases) {
      await expect(
        client.unary(EnvironmentService.method.hello, {
          protocolVersions: [1],
          appVersion: "1.0.0",
          features: [],
        }),
      ).rejects.toSatisfy((error: unknown) => {
        expect(error).toBeInstanceOf(DaemonRpcError);
        if (!(error instanceof DaemonRpcError)) return false;
        expect(error.status).toBe(expected.status);
        expect(error.domainCode).toBe(expected.domainCode);
        expect(error.rpcMessage).toBe(expected.message);
        expect(error.details).toEqual(expected.details);
        return true;
      });
    }

    clientSession.close();
    serverSession.close();
  });

  it("supports server-streaming, client-streaming, and bidirectional streaming", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    const client = createDaemonRpcClient(clientSession);

    server.handleServerStream(serverStreamMethod, async function* (request) {
      for (const version of request.protocolVersions) {
        yield { protocolVersion: version, appVersion: request.appVersion, features: [] };
      }
    });

    server.handleClientStream(clientStreamMethod, async (requests) => {
      const versions: string[] = [];
      for await (const req of requests) versions.push(req.appVersion);
      return { protocolVersion: versions.length, appVersion: versions.join(","), features: [] };
    });

    server.handleBidiStream(bidiStreamMethod, async function* (requests) {
      for await (const req of requests) {
        yield {
          protocolVersion: req.protocolVersions[0] ?? 0,
          appVersion: `echo:${req.appVersion}`,
          features: req.features,
        };
      }
    });

    // Server streaming
    const streamed: number[] = [];
    for await (const item of client.serverStream(serverStreamMethod, {
      protocolVersions: [1, 2, 3],
      appVersion: "1.0.0",
      features: [],
    })) {
      streamed.push(item.protocolVersion);
    }
    expect(streamed).toEqual([1, 2, 3]);

    // Client streaming
    async function* clientRequests() {
      yield { protocolVersions: [1], appVersion: "a", features: [] };
      yield { protocolVersions: [1], appVersion: "b", features: [] };
      yield { protocolVersions: [1], appVersion: "c", features: [] };
    }
    const collected = await client.clientStream(clientStreamMethod, clientRequests());
    expect(collected.protocolVersion).toBe(3);
    expect(collected.appVersion).toBe("a,b,c");

    // Bidirectional streaming
    async function* bidiRequests() {
      yield { protocolVersions: [1], appVersion: "one", features: ["f1"] };
      yield { protocolVersions: [2], appVersion: "two", features: ["f2"] };
    }
    const echoes: string[] = [];
    for await (const reply of client.bidiStream(bidiStreamMethod, bidiRequests())) {
      echoes.push(`${reply.protocolVersion}:${reply.appVersion}`);
    }
    expect(echoes).toEqual(["1:echo:one", "2:echo:two"]);

    clientSession.close();
    serverSession.close();
  });

  it("sends RESET on AbortSignal and cancels the server handler", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    const client = createDaemonRpcClient(clientSession);

    let resolveStarted!: () => void;
    const handlerStarted = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let resolveAborted!: () => void;
    const serverCancelled = new Promise<void>((resolve) => {
      resolveAborted = resolve;
    });

    server.handleUnary(EnvironmentService.method.hello, async (_req, ctx) => {
      resolveStarted();
      await new Promise<void>((_resolve, reject) => {
        ctx.signal.addEventListener(
          "abort",
          () => {
            resolveAborted();
            reject(ctx.signal.reason);
          },
          { once: true },
        );
      });
      return { protocolVersion: 1, appVersion: "never", features: [] };
    });

    const controller = new AbortController();
    const pending = client.unary(
      EnvironmentService.method.hello,
      { protocolVersions: [1], appVersion: "1.0.0", features: [] },
      { signal: controller.signal },
    );

    await handlerStarted;
    controller.abort(new Error("caller cancelled"));

    await expect(pending).rejects.toThrow("caller cancelled");
    await expect(serverCancelled).resolves.toBeUndefined();

    clientSession.close();
    serverSession.close();
  });

  it("delivers server-initiated streams on even stream IDs", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    const client = createDaemonRpcClient(clientSession);

    let receivedStreamId = 0;
    const receivedVersions: number[] = [];
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    client.onServerStream(serverStreamMethod, async (messages, ctx) => {
      receivedStreamId = ctx.streamId;
      for await (const msg of messages) {
        receivedVersions.push(msg.protocolVersion);
      }
      resolveDone();
    });

    const push = server.openServerStream(serverStreamMethod, { traceId: "early-data-1" });
    await push.send({ protocolVersion: 1, appVersion: "early-1", features: [] });
    await push.send({ protocolVersion: 2, appVersion: "early-2", features: [] });
    await push.close();

    await done;
    expect(receivedStreamId % 2).toBe(0);
    expect(receivedStreamId).toBeGreaterThan(0);
    expect(receivedVersions).toEqual([1, 2]);

    clientSession.close();
    serverSession.close();
  });

  it.each([
    ["trailer", encodeTrailerFrame({ status: StatusCode.OK })],
    ["message", encodeMessageFrame(HelloResponseSchema, { appVersion: "late" })],
  ])("rejects a %s after the trailer", async (_kind, extraFrame) => {
    const { clientSession, serverSession } = await openMuxPair();
    serverSession.onStream((stream) => {
      void (async () => {
        await stream.send(encodeMessageFrame(HelloResponseSchema, { appVersion: "1.0.0" }));
        await stream.send(encodeTrailerFrame({ status: StatusCode.OK }));
        await stream.send(extraFrame);
        stream.close();
      })().catch(() => undefined);
    });

    const client = createDaemonRpcClient(clientSession);
    await expect(client.unary(EnvironmentService.method.hello, {})).rejects.toMatchObject({
      status: StatusCode.INTERNAL,
      rpcMessage: "Received a frame after the RPC trailer.",
    });
    clientSession.close();
    serverSession.close();
  });

  it("returns UNIMPLEMENTED trailer for unregistered methods", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    createDaemonRpcServer(serverSession);
    const client = createDaemonRpcClient(clientSession);

    await expect(
      client.unary(EnvironmentService.method.hello, {
        protocolVersions: [1],
        appVersion: "1.0.0",
        features: [],
      }),
    ).rejects.toMatchObject({
      status: StatusCode.UNIMPLEMENTED,
    });

    clientSession.close();
    serverSession.close();
  });

  it("finishes bidiStream promptly when the server ends the stream while client inputs remain open", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    const client = createDaemonRpcClient(clientSession);

    server.handleBidiStream(bidiStreamMethod, async function* (requests) {
      const iter = requests[Symbol.asyncIterator]();
      const first = await iter.next();
      if (!first.done) {
        yield {
          protocolVersion: first.value.protocolVersions[0] ?? 0,
          appVersion: `closing:${first.value.appVersion}`,
          features: [],
        };
      }
    });

    let returned = false;
    let resolvePending!: (res: IteratorResult<never>) => void;
    let sentFirst = false;
    const openInputs: AsyncIterable<{
      protocolVersions: number[];
      appVersion: string;
      features: string[];
    }> = {
      [Symbol.asyncIterator]() {
        return {
          next() {
            if (!sentFirst) {
              sentFirst = true;
              return Promise.resolve({
                value: { protocolVersions: [1], appVersion: "open", features: [] },
                done: false,
              });
            }
            return new Promise((resolve) => {
              resolvePending = resolve;
            });
          },
          return() {
            returned = true;
            resolvePending?.({ value: undefined as never, done: true });
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    };

    const replies: string[] = [];
    for await (const reply of client.bidiStream(bidiStreamMethod, openInputs)) {
      replies.push(reply.appVersion);
    }

    expect(replies).toEqual(["closing:open"]);
    expect(returned).toBe(true);

    clientSession.close();
    serverSession.close();
  }, 5_000);
});

const helloRequest = { protocolVersions: [1], appVersion: "1.0.0", features: [] };
const helloResponse = { protocolVersion: 1, appVersion: "late", features: [] };

/** Open a call without the RPC client, so only the server can enforce the deadline. */
async function openRawCall(
  session: Awaited<ReturnType<typeof openMuxPair>>["clientSession"],
  method: ProtoMethodSpec<HelloRequest, HelloResponse>,
  deadlineMs: number,
  halfClose = true,
) {
  const stream = session.openStream({
    priority: "control",
    metadata: encodeOpenHeader({ method: method.path, deadlineMs, traceId: "raw" }),
  });
  await stream.send(encodeProto(HelloRequestSchema, helloRequest));
  if (halfClose) stream.close();
  return stream;
}

async function readFrames(stream: Awaited<ReturnType<typeof openRawCall>>) {
  const messages: string[] = [];
  const statuses: StatusCode[] = [];
  for await (const raw of stream.messages) {
    const frame = decodeResponseFrame(HelloResponseSchema, raw);
    if (frame.kind === "message") messages.push(frame.value.appVersion);
    else statuses.push(frame.trailer.status);
  }
  return { messages, statuses };
}

describe("RPC server hard deadline", () => {
  it("sends DEADLINE_EXCEEDED and aborts ctx.signal when a unary handler ignores the deadline", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    let signal: AbortSignal | undefined;
    server.handleUnary(EnvironmentService.method.hello, (_request, ctx) => {
      signal = ctx.signal;
      return new Promise(() => {});
    });

    const call = await openRawCall(clientSession, EnvironmentService.method.hello, 30);
    expect(await readFrames(call)).toEqual({
      messages: [],
      statuses: [StatusCode.DEADLINE_EXCEEDED],
    });
    expect(signal?.aborted).toBe(true);
    expect(signal?.reason).toMatchObject({ status: StatusCode.DEADLINE_EXCEEDED });

    clientSession.close();
    serverSession.close();
  });

  it.each([
    ["returns a reply", () => helloResponse],
    [
      "throws its own error",
      () => {
        throw new Error("handler cleanup");
      },
    ],
  ])("never sends OK or INTERNAL when the handler %s on abort", async (_name, settle) => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    server.handleUnary(EnvironmentService.method.hello, async (_request, ctx) => {
      await new Promise<void>((resolve) => {
        ctx.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return settle();
    });

    const call = await openRawCall(clientSession, EnvironmentService.method.hello, 30);
    expect(await readFrames(call)).toEqual({
      messages: [],
      statuses: [StatusCode.DEADLINE_EXCEEDED],
    });

    clientSession.close();
    serverSession.close();
  });

  it("keeps messages streamed before the deadline and suppresses later ones", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    let resolveStopped!: () => void;
    const stopped = new Promise<void>((resolve) => {
      resolveStopped = resolve;
    });
    server.handleServerStream(serverStreamMethod, async function* (_request, ctx) {
      try {
        yield { ...helloResponse, appVersion: "early" };
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        yield helloResponse;
        yield helloResponse;
      } finally {
        resolveStopped();
      }
    });

    const call = await openRawCall(clientSession, serverStreamMethod, 50);
    expect(await readFrames(call)).toEqual({
      messages: ["early"],
      statuses: [StatusCode.DEADLINE_EXCEEDED],
    });
    await stopped;

    clientSession.close();
    serverSession.close();
  });

  it("finishes an in-flight message before the deadline trailer", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    // Larger than the mux credit window, so the send stalls until the client reads the first message.
    const large = "x".repeat(4 * 1024 * 1024);
    let signal: AbortSignal | undefined;
    server.handleServerStream(serverStreamMethod, async function* (_request, ctx) {
      signal = ctx.signal;
      yield { ...helloResponse, appVersion: "first" };
      yield { ...helloResponse, appVersion: large };
      yield helloResponse;
    });

    const call = await openRawCall(clientSession, serverStreamMethod, 50);
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
    const { messages, statuses } = await readFrames(call);
    expect(statuses).toEqual([StatusCode.DEADLINE_EXCEEDED]);
    expect(messages).not.toContain("late");

    clientSession.close();
    serverSession.close();
  });

  it("ends a handler waiting for requests and still delivers the deadline trailer", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    const received: string[] = [];
    let handlerError: unknown;
    server.handleClientStream(clientStreamMethod, async (requests) => {
      try {
        for await (const request of requests) received.push(request.appVersion);
      } catch (error) {
        handlerError = error;
        throw error;
      }
      return helloResponse;
    });

    const call = await openRawCall(clientSession, clientStreamMethod, 30, false);
    expect(await readFrames(call)).toEqual({
      messages: [],
      statuses: [StatusCode.DEADLINE_EXCEEDED],
    });
    expect(received).toEqual(["1.0.0"]);
    expect(handlerError).toMatchObject({ status: StatusCode.DEADLINE_EXCEEDED });

    clientSession.close();
    serverSession.close();
  });
});

describe("RPC client correlation and deadline", () => {
  it.each([undefined, ""])("generates a 16-hex trace ID when traceId is %j", async (traceId) => {
    const { clientSession, serverSession } = await openMuxPair();
    const server = createDaemonRpcServer(serverSession);
    const client = createDaemonRpcClient(clientSession);
    const traces: string[] = [];
    server.handleUnary(EnvironmentService.method.hello, (_request, ctx) => {
      traces.push(ctx.traceId);
      return helloResponse;
    });

    const options = traceId === undefined ? {} : { traceId };
    await client.unary(EnvironmentService.method.hello, helloRequest, options);
    await client.unary(EnvironmentService.method.hello, helloRequest, options);
    expect(traces).toEqual([
      expect.stringMatching(/^[0-9a-f]{16}$/u),
      expect.stringMatching(/^[0-9a-f]{16}$/u),
    ]);
    expect(traces[0]).not.toBe(traces[1]);

    clientSession.close();
    serverSession.close();
  });

  it("throws DEADLINE_EXCEEDED locally when the server never answers", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    const reset = new Promise<void>((resolve) => {
      serverSession.onStream((stream) => {
        stream.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    });
    const client = createDaemonRpcClient(clientSession);

    const error = await client
      .unary(EnvironmentService.method.hello, helloRequest, {
        deadlineMs: 30,
        signal: new AbortController().signal,
      })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(DaemonRpcError);
    expect(error).toMatchObject({ status: StatusCode.DEADLINE_EXCEEDED, domainCode: "" });
    await reset;

    clientSession.close();
    serverSession.close();
  });

  it("throws DEADLINE_EXCEEDED while a client stream waits for its next input", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    serverSession.onStream(() => {});
    const client = createDaemonRpcClient(clientSession);
    let returned = false;
    const inputs: AsyncIterable<typeof helloRequest> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise(() => {}),
        return: () => {
          returned = true;
          return Promise.resolve({ value: undefined, done: true });
        },
      }),
    };

    await expect(
      client.clientStream(clientStreamMethod, inputs, { deadlineMs: 30 }),
    ).rejects.toMatchObject({ status: StatusCode.DEADLINE_EXCEEDED });
    expect(returned).toBe(true);

    clientSession.close();
    serverSession.close();
  });

  it("preserves the caller's abort reason when a deadline is also set", async () => {
    const { clientSession, serverSession } = await openMuxPair();
    serverSession.onStream(() => {});
    const client = createDaemonRpcClient(clientSession);
    const controller = new AbortController();
    const reason = new Error("caller cancelled");
    const pending = client.unary(EnvironmentService.method.hello, helloRequest, {
      deadlineMs: 5_000,
      signal: controller.signal,
    });
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);

    clientSession.close();
    serverSession.close();
  });
});
