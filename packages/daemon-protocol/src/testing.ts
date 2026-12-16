import type { Message } from "@bufbuild/protobuf";

import { createProto } from "./codec.ts";
import type { DaemonRpcClient } from "./rpc-client.ts";
import type { ProtoMethodSpec } from "./schema-types.ts";

/** One RPC the fake received; `method` is the bare method name, for example `ListConnectors`. */
export interface FakeRpcCall {
  readonly method: string;
  readonly input: Record<string, unknown>;
  readonly signal: AbortSignal | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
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
  throw new Error("The fake RPC client only answers unary calls.");
}

/**
 * `DaemonRpcClient` for tests above the context clients. The handler answers unary calls with
 * message or domain-shaped replies, which are encoded as real messages; a throw rejects the call.
 */
export function createFakeRpcClient(handler: (call: FakeRpcCall) => unknown): DaemonRpcClient {
  return {
    async unary<I extends Message, O extends Message>(
      method: ProtoMethodSpec<I, O, "unary">,
      input: unknown,
      options?: { readonly signal?: AbortSignal },
    ): Promise<O> {
      const sent = sentFields(input);
      const reply = toInit(
        await handler({
          method: method.path.slice(method.path.lastIndexOf("/") + 1),
          input: isRecord(sent) ? sent : {},
          signal: options?.signal,
        }),
      );
      // Replies are untyped here; each context client validates what it decodes.
      return createProto(method.output, reply as never);
    },
    serverStream: unsupported,
    clientStream: unsupported,
    bidiStream: unsupported,
    onServerStream: () => () => {},
    dispose() {},
  };
}
