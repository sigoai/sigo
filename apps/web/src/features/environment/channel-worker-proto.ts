import { CONVERSATIONS_CHANNEL_PATH } from "@sigo/conversations/contract";
import { ENVIRONMENT_STREAM_PATH } from "@sigo/environment/contract";
import type { ChannelManagerOptions, ChannelTopic } from "@sigo/relay/channel-client";
import { CHANNEL_PING_PATH, type TopicCursor } from "@sigo/relay/contract";
import type { Stream } from "@sigo/secure-channel";
import { inboxChannelTopic } from "@sigo/terminals/client";
import {
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  TERMINAL_PREVIEWS_PATH,
  TERMINAL_RECORDS_PATH,
} from "@sigo/terminals/contract";

import { DAEMON_PROTOCOL } from "./daemon-protocol.ts";

/** Raw binary revision-7 terminal records method name matching `crates/sigo-protocol/src/lib.rs`. */
const METHOD_TERMINAL_RECORDS = "/sigo.terminal.v1.TerminalService/Records";

const PROTO_INBOX_UNARY_PATHS = new Set([
  "/api/inbox",
  "/api/inbox/mark",
  "/api/inbox/preview",
  "/api/inbox/reply",
  "/api/inbox/approval",
]);

const PROTO_NOTIFICATIONS_PATHS = new Set([
  "/api/push/register",
  "/api/inbox/open",
  "/api/handoff/focus",
  "/api/handoff/presence",
]);

/**
 * Build-time gated Protobuf Relay/local channel request, topic, early-topic, and raw stream
 * handlers for Web/Desktop renderer (`VITE_SIGO_DAEMON_PROTOCOL=proto`). Returns an empty object
 * in default `orpc` builds so dynamic `@sigo/environment/proto-relay`, `@sigo/terminals/proto-inbox`,
 * and `@sigo/daemon-protocol` imports are tree-shaken away.
 */
export function createWebProtoChannelHandlers(): Pick<
  ChannelManagerOptions,
  "openProtoRequest" | "openProtoTopic" | "acceptProtoEarlyTopic" | "openProtoStream"
> {
  if (DAEMON_PROTOCOL !== "proto") {
    return {};
  }
  return {
    openProtoRequest(session, path, body, options) {
      if (path === CHANNEL_PING_PATH) return undefined;
      return (async () => {
        const { openProtoTerminalDirectoryChannelRequest } =
          await import("./terminal-directory-proto-channel.ts");
        const terminalDir = openProtoTerminalDirectoryChannelRequest(
          session,
          path,
          body,
          options.signal,
        );
        if (terminalDir) return terminalDir;

        const { openProtoLayoutChannelRequest } = await import("../workbench/layout-proto.ts");
        const layout = openProtoLayoutChannelRequest(session, path, body, options.signal);
        if (layout) return layout;

        const encoder = new TextEncoder();
        const mod = await import("@sigo/environment/proto-relay");
        const pending = mod.createProtoChannelRequestHandler()(session, path, body, options);
        if (pending) return pending;

        if (path === INBOX_DISPLAY_SUBSCRIPTION_PATH) {
          const { openProtoInboxDisplayChannelRead } = await import("@sigo/terminals/proto-inbox");
          return openProtoInboxDisplayChannelRead(session, body, options.signal);
        }
        if (PROTO_INBOX_UNARY_PATHS.has(path)) {
          const { callProtoInboxChannelRoute } = await import("@sigo/terminals/proto-inbox");
          const reply = await callProtoInboxChannelRoute(session, path, body, options.signal);
          if (reply) {
            const bytes = encoder.encode(JSON.stringify(reply.body ?? {}));
            return {
              head: { status: reply.status, headers: { "content-type": "application/json" } },
              body: {
                async *[Symbol.asyncIterator]() {
                  yield bytes;
                },
              },
            };
          }
        }
        if (PROTO_NOTIFICATIONS_PATHS.has(path)) {
          const { callProtoNotificationsChannelRoute } = await import("@sigo/notifications/proto");
          const reply = await callProtoNotificationsChannelRoute(
            session,
            path,
            body,
            options.signal,
          );
          if (reply) {
            const bytes = encoder.encode(JSON.stringify(reply.body ?? {}));
            return {
              head: { status: reply.status, headers: { "content-type": "application/json" } },
              body: {
                async *[Symbol.asyncIterator]() {
                  yield bytes;
                },
              },
            };
          }
        }
        const { openProtoWorktreeChannelRequest } = await import("../workbench/worktree-proto.ts");
        const worktree = openProtoWorktreeChannelRequest(session, path, body, options.signal);
        if (worktree) return worktree;

        const { openProtoBotChannelRequest } = await import("../bots/bots-proto-channel.ts");
        const bots = openProtoBotChannelRequest(session, path, body, options.signal);
        if (bots) return bots;

        const { openProtoSkillChannelRequest } = await import("../skills/skills-proto-channel.ts");
        const skills = openProtoSkillChannelRequest(session, path, body, options.signal);
        if (skills) return skills;

        return {
          head: { status: 404, headers: { "content-type": "application/json" } },
          body: {
            async *[Symbol.asyncIterator]() {
              yield encoder.encode(JSON.stringify({ error: "not_found" }));
            },
          },
        };
      })();
    },
    openProtoTopic(
      session,
      topic: ChannelTopic<unknown>,
      cursor: TopicCursor | undefined,
      signal: AbortSignal,
    ) {
      if (topic.path === "/api/layout/watch") {
        return (async function* () {
          const { openProtoLayoutChannelTopic } = await import("../workbench/layout-proto.ts");
          const stream = openProtoLayoutChannelTopic(session, topic, cursor, signal);
          if (stream) yield* stream;
        })();
      }
      if (topic.path === TERMINAL_PREVIEWS_PATH) {
        return (async function* () {
          const { openProtoTerminalPreviewsChannelTopic } =
            await import("./terminal-directory-proto-channel.ts");
          const stream = openProtoTerminalPreviewsChannelTopic(session, topic, cursor, signal);
          if (stream) yield* stream;
        })();
      }
      if (topic.path === inboxChannelTopic.path) {
        return (async function* () {
          const { streamProtoInboxTopic } = await import("@sigo/terminals/proto-inbox");
          yield* streamProtoInboxTopic(session, cursor, signal);
        })();
      }
      if (topic.path !== ENVIRONMENT_STREAM_PATH) {
        return undefined;
      }
      return (async function* () {
        const { createProtoChannelTopicHandler } = await import("@sigo/environment/proto-relay");
        const stream = createProtoChannelTopicHandler()(session, topic, cursor, signal);
        if (stream) yield* stream;
      })();
    },
    acceptProtoEarlyTopic(stream, topic, cursor, signal) {
      if (topic.path !== inboxChannelTopic.path) return undefined;
      return (async function* () {
        const { acceptProtoEarlyInboxTopic } = await import("@sigo/terminals/proto-inbox");
        const accepted = acceptProtoEarlyInboxTopic(stream, cursor, signal);
        if (!accepted) {
          stream.reset();
          throw new Error("Unexpected early topic stream.");
        }
        yield* accepted;
      })();
    },
    openProtoStream(session, path, options, signal) {
      if (path === CONVERSATIONS_CHANNEL_PATH) {
        return import("@sigo/conversations/proto").then(({ openProtoConversationsTransport }) => {
          signal?.throwIfAborted();
          const controller = new AbortController();
          const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
          const items: Uint8Array<ArrayBuffer>[] = [];
          const waiters: ((res: IteratorResult<Uint8Array<ArrayBuffer>>) => void)[] = [];
          let closed = false;
          let resolveFinished: (() => void) | undefined;
          const finished = new Promise<void>((resolve) => {
            resolveFinished = resolve;
          });
          const finish = () => {
            if (closed) return;
            closed = true;
            controller.abort();
            for (const waiter of waiters.splice(0)) {
              waiter({ value: undefined, done: true });
            }
            resolveFinished?.();
          };
          const encoder = new TextEncoder();
          const transport = openProtoConversationsTransport(
            session,
            {
              open: () => {},
              message: (data) => {
                if (closed) return;
                const copy = typeof data === "string" ? encoder.encode(data) : new Uint8Array(data);
                const waiter = waiters.shift();
                if (waiter) waiter({ value: copy, done: false });
                else items.push(copy);
              },
              close: finish,
            },
            { signal: active },
          );
          const messages: AsyncIterable<Uint8Array<ArrayBuffer>> = {
            [Symbol.asyncIterator]() {
              return {
                next() {
                  if (items.length > 0) {
                    return Promise.resolve({ value: items.shift()!, done: false });
                  }
                  if (closed) {
                    return Promise.resolve({ value: undefined, done: true });
                  }
                  return new Promise((resolve) => {
                    waiters.push(resolve);
                  });
                },
              };
            },
          };
          const stream: Stream = {
            id: 0,
            options: { ...options, metadata: new Uint8Array(0) },
            messages,
            finished,
            signal: active,
            send(bytes) {
              if (closed) return Promise.reject(new Error("Conversations stream closed."));
              transport.send(bytes);
              return Promise.resolve();
            },
            close() {
              transport.close();
              finish();
            },
            reset() {
              transport.close();
              finish();
            },
          };
          return {
            stream,
            opened: {
              head: { status: 200, headers: {} },
              body: messages,
            },
          };
        });
      }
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
