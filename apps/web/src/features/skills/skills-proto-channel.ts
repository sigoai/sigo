import { createDaemonRpcClient } from "@sigo/daemon-protocol";
import type { ChannelRead } from "@sigo/relay/channel-client";
import type { Session } from "@sigo/secure-channel";
import {
  callProtoSkillRoute,
  mapProtoSkillErrorToHttpReply,
  PROTO_SKILL_PATHS,
} from "@sigo/skills/proto";

const encoder = new TextEncoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonChannelRead(status: number, body: unknown): ChannelRead {
  const bytes = encoder.encode(JSON.stringify(body ?? {}));
  return {
    head: {
      status,
      headers: { "content-type": "application/json" },
    },
    body: {
      async *[Symbol.asyncIterator]() {
        yield bytes;
      },
    },
  };
}

/**
 * Channel-worker adapter dispatching all 13 `SkillsService` unary RPCs over an active mux
 * `Session` (loopback, Desktop Unix port, or Relay Noise NK).
 */
export function openProtoSkillChannelRequest(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelRead> | undefined {
  if (!PROTO_SKILL_PATHS.has(path)) {
    return undefined;
  }
  const payload = body === undefined ? {} : body;
  if (!isRecord(payload)) {
    return Promise.resolve(jsonChannelRead(400, { error: "invalid_request" }));
  }

  return (async () => {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const result = await callProtoSkillRoute(rpc, path, payload, signal);
      return jsonChannelRead(200, result);
    } catch (error) {
      const reply = mapProtoSkillErrorToHttpReply(error);
      return jsonChannelRead(reply.status, reply.body);
    } finally {
      rpc.dispose();
    }
  })();
}
