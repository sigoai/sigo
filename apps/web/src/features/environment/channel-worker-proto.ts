import { ENVIRONMENT_STREAM_PATH } from "@sigo/environment/contract";
import type { ChannelManagerOptions, ChannelTopic } from "@sigo/relay/channel-client";
import { CHANNEL_PING_PATH, type TopicCursor } from "@sigo/relay/contract";
import { inboxChannelTopic } from "@sigo/terminals/client";
import { TERMINAL_RECORDS_PATH } from "@sigo/terminals/contract";

import { DAEMON_PROTOCOL } from "./daemon-protocol.ts";

/** Raw binary revision-7 terminal records method name matching `crates/sigo-protocol/src/lib.rs`. */
const METHOD_TERMINAL_RECORDS = "/sigo.terminal.v1.TerminalService/Records";

/**
 * Build-time gated Protobuf Relay/local channel request, topic, and raw stream handlers for
 * Web/Desktop renderer (`VITE_SIGO_DAEMON_PROTOCOL=proto`). Returns an empty object in default
 * `orpc` builds so dynamic `@sigo/environment/proto-relay` and `@sigo/daemon-protocol` imports
 * are tree-shaken away.
 */
export function createWebProtoChannelHandlers(): Pick<
  ChannelManagerOptions,
  "openProtoRequest" | "openProtoTopic" | "openProtoStream"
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
        const { openProtoBotChannelRequest } = await import("../bots/bots-proto-channel.ts");
        const bots = openProtoBotChannelRequest(session, path, body, options.signal);
        if (bots) return bots;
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
    openProtoStream(session, path, options, signal) {
      if (path !== TERMINAL_RECORDS_PATH) return undefined;
      return import("@sigo/daemon-protocol").then(({ encodeOpenHeader }) => {
        signal?.throwIfAborted();
        const stream = session.openStream({
          ...options,
          compressible: false,
          metadata: encodeOpenHeader({
            method: METHOD_TERMINAL_RECORDS,
            deadlineMs: 0,
            traceId: "",
          }),
        });
        const cancel = () => stream.reset();
        signal?.addEventListener("abort", cancel, { once: true });
        void stream.finished.then(() => signal?.removeEventListener("abort", cancel));
        return {
          stream,
          opened: {
            head: { status: 200, headers: {} },
            body: stream.messages,
          },
        };
      });
    },
  };
}
