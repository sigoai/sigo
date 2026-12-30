import type { Message } from "@bufbuild/protobuf";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";

import { createProto } from "./codec.ts";
import type { DaemonRpcClient } from "./rpc-client.ts";
import { createDaemonRpcServer, type DaemonRpcServer } from "./rpc-server.ts";
import { createDaemonRpcSession } from "./rpc-session.ts";
import type { ProtoMethodSpec } from "./schema-types.ts";

/** One RPC the fake received; `method` is the bare method name, for example `ListConnectors`. */
export interface FakeRpcCall {
  readonly method: string;
  readonly input: Record<string, unknown>;
  readonly signal: AbortSignal | undefined;
}

/** Bytes are one value, not a list of fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !(value instanceof Uint8Array);
}

/** Drop empty strings, which proto3 does not send, so tests see only the fields a caller set. */
function sentFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sentFields);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== "" && item !== undefined)
      .map(([key, item]) => [key, sentFields(item)]),
  );
}

/** Turn a domain-shaped reply into a message init: drop nulls and set each `hasX` presence flag. */
function toInit(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(toInit);
  if (!isRecord(value)) return value;
  const present = Object.entries(value).filter(([, item]) => item !== null && item !== undefined);
  return {
    ...Object.fromEntries(
      present.map(([key]) => [`has${key.charAt(0).toUpperCase()}${key.slice(1)}`, true]),
    ),
    ...Object.fromEntries(present.map(([key, item]) => [key, toInit(item)])),
  };
}

function unsupported(): never {
  throw new Error("The fake RPC client does not answer this kind of call.");
}

function fakeCall(
  method: { readonly path: string },
  input: unknown,
  signal: AbortSignal | undefined,
): FakeRpcCall {
  const sent = sentFields(input);
  return {
    method: method.path.slice(method.path.lastIndexOf("/") + 1),
    input: isRecord(sent) ? sent : {},
    signal,
  };
}

/**
 * `DaemonRpcClient` for tests above the context clients. The handler answers unary calls with
 * message or domain-shaped replies, which are encoded as real messages; a throw rejects the call.
 * The optional stream handler answers server-streaming calls the same way, one reply per message.
 */
export function createFakeRpcClient(
  handler: (call: FakeRpcCall) => unknown,
  streamHandler?: (call: FakeRpcCall) => AsyncIterable<unknown> | Iterable<unknown>,
): DaemonRpcClient {
  return {
    async unary<I extends Message, O extends Message>(
      method: ProtoMethodSpec<I, O, "unary">,
      input: unknown,
      options?: { readonly signal?: AbortSignal },
    ): Promise<O> {
      const reply = toInit(await handler(fakeCall(method, input, options?.signal)));
      // Replies are untyped here; each context client validates what it decodes.
      return createProto(method.output, reply as never);
    },
    async *serverStream<I extends Message, O extends Message>(
      method: ProtoMethodSpec<I, O, "server_streaming">,
      input: unknown,
      options?: { readonly signal?: AbortSignal },
    ): AsyncGenerator<O> {
      if (!streamHandler) unsupported();
      for await (const reply of streamHandler(fakeCall(method, input, options?.signal)))
        yield createProto(method.output, toInit(reply) as never);
    },
    clientStream: unsupported,
    bidiStream: unsupported,
    onServerStream: () => () => {},
    dispose() {},
  };
}

/**
 * `DaemonRpcClient` connected to an in-memory RPC server, for contract tests that must cross the
 * real framing and codec. `register` adds the handlers the test needs.
 */
export async function serveTestRpc(
  register: (server: DaemonRpcServer) => void,
): Promise<DaemonRpcClient> {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [clientSession, serverSession] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  register(createDaemonRpcServer(serverSession));
  return createDaemonRpcSession({
    open: (options) => clientSession.openStream(options),
    isGateError: () => false,
  }).rpc;
}
