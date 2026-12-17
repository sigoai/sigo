import { CONVERSATIONS_CHANNEL_PATH } from "@sigo/conversations/contract";
import { followUpAuthorizationPath, followUpResponderProbePath } from "@sigo/explainers/contract";
import type { ChannelManagerOptions } from "@sigo/relay/channel-client";
import { CHANNEL_PING_PATH } from "@sigo/relay/contract";
import type { Stream } from "@sigo/secure-channel";
import { openProtoTerminalRecordsStream } from "@sigo/terminals/client";
import { TERMINAL_RECORDS_PATH } from "@sigo/terminals/contract";

const PROTO_NOTIFICATIONS_PATHS = new Set([
  "/api/push/register",
  "/api/inbox/open",
  "/api/handoff/focus",
  "/api/handoff/presence",
]);

/**
 * Protobuf handlers for the requests and raw streams that Web and Desktop renderers still name by path
 * (ADR-0072). SIGO-993 removes them; subscriptions are typed topics in the channel worker host.
 */
export function createWebProtoChannelHandlers(): Pick<
  ChannelManagerOptions,
  "openProtoRequest" | "openProtoStream"
> {
  return {
    openProtoRequest(session, path, body, options) {
      if (path === CHANNEL_PING_PATH) return undefined;
      if (
        path === "/api/explainers/compare-sources" ||
        path === "/api/explainers/read-source-diff" ||
        path === followUpAuthorizationPath ||
        path === followUpResponderProbePath
      ) {
        return import("../explainers/source-comparison-proto.ts").then(
          ({ openSourceComparisonChannelRequest }) =>
            openSourceComparisonChannelRequest(session, path, body, options.signal),
        );
      }
      return (async () => {
        if (
          path === "/api/explainers/publication-consent" ||
          path === "/api/explainers/publication-consent/decide"
        ) {
          const { openPublicationConsentRequest } =
            await import("../explainers/explainer-publication-consent-proto.ts");
          return openPublicationConsentRequest(session, path, body, options.signal);
        }

        const encoder = new TextEncoder();
        const mod = await import("@sigo/environment/proto-relay");
        const pending = mod.createProtoChannelRequestHandler()(session, path, body, options);
        if (pending) return pending;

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
      return Promise.resolve(openProtoTerminalRecordsStream(session, options, signal));
    },
  };
}
