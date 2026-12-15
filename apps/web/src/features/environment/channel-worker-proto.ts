import { ENVIRONMENT_STREAM_PATH } from "@sigo/environment/contract";
import type { ChannelManagerOptions, ChannelTopic } from "@sigo/relay/channel-client";
import { CHANNEL_PING_PATH, type TopicCursor } from "@sigo/relay/contract";
import { inboxChannelTopic } from "@sigo/terminals/client";

import { DAEMON_PROTOCOL } from "./daemon-protocol.ts";

/**
 * Build-time gated Protobuf Relay channel request/topic handlers for Web/Desktop renderer
 * (`VITE_SIGO_DAEMON_PROTOCOL=proto`). Returns an empty object in default `orpc` builds so the
 * dynamic `@sigo/environment/proto-relay` import is tree-shaken away.
 */
export function createWebProtoChannelHandlers(): Pick<
  ChannelManagerOptions,
  "openProtoRequest" | "openProtoTopic"
> {
  if (DAEMON_PROTOCOL !== "proto") {
    return {};
  }
  return {
    openProtoRequest(session, path, body, options) {
      if (path === CHANNEL_PING_PATH) return undefined;
      return import("@sigo/environment/proto-relay").then(async (mod) => {
        const pending = mod.createProtoChannelRequestHandler()(session, path, body, options);
        if (pending) return pending;
        const { openProtoWorktreeChannelRequest } = await import("../workbench/worktree-proto.ts");
        const worktree = openProtoWorktreeChannelRequest(session, path, body, options.signal);
        if (worktree) return worktree;
        const encoder = new TextEncoder();
        return {
          head: { status: 404, headers: { "content-type": "application/json" } },
          body: {
            async *[Symbol.asyncIterator]() {
              yield encoder.encode(JSON.stringify({ error: "not_found" }));
            },
          },
        };
      });
    },
    openProtoTopic(
      session,
      topic: ChannelTopic<unknown>,
      cursor: TopicCursor | undefined,
      signal: AbortSignal,
    ) {
      if (topic.path !== ENVIRONMENT_STREAM_PATH && topic.path !== inboxChannelTopic.path) {
        return undefined;
      }
      return (async function* () {
        const { createProtoChannelTopicHandler } = await import("@sigo/environment/proto-relay");
        const stream = createProtoChannelTopicHandler()(session, topic, cursor, signal);
        if (stream) yield* stream;
      })();
    },
  };
}
