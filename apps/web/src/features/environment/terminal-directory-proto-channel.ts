import {
  CONTROL_DENIED_DOMAIN_CODE,
  CORE_UNAVAILABLE_DOMAIN_CODE,
  createDaemonRpcClient,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  OUTCOME_UNKNOWN_DOMAIN_CODE,
  PREVIEW_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
  TERMINAL_UNAVAILABLE_DOMAIN_CODE,
  TerminalDirectoryService,
} from "@sigo/daemon-protocol";
import {
  TopicUnavailable,
  type ChannelRead,
  type ChannelTopic,
  type TopicPublication,
} from "@sigo/relay/channel-client";
import type { TopicCursor } from "@sigo/relay/contract";
import type { Session } from "@sigo/secure-channel";
import {
  FINISHED_TERMINAL_SCREEN_PATH,
  TERMINAL_PREVIEWS_PATH,
  terminalDirectorySchema,
  terminalPreviewsRequestSchema,
  terminalReferenceSchema,
} from "@sigo/terminals/contract";

const encoder = new TextEncoder();

function jsonReply(status: number, body: unknown): ChannelRead {
  const bytes = encoder.encode(JSON.stringify(body));
  return {
    head: { status, headers: { "content-type": "application/json" } },
    body: {
      async *[Symbol.asyncIterator]() {
        yield bytes;
      },
    },
  };
}

function mapError(error: unknown): ChannelRead {
  if (isDaemonRpcError(error)) {
    const code = error.domainCode;
    if (error.status === StatusCode.UNAUTHENTICATED || code === "session_required") {
      return jsonReply(401, { error: code || "session_required" });
    }
    if (code === CONTROL_DENIED_DOMAIN_CODE || error.status === StatusCode.PERMISSION_DENIED) {
      return jsonReply(403, { error: code || CONTROL_DENIED_DOMAIN_CODE });
    }
    if (code === INVALID_REQUEST_DOMAIN_CODE || error.status === StatusCode.INVALID_ARGUMENT) {
      return jsonReply(400, { error: INVALID_REQUEST_DOMAIN_CODE });
    }
    if (code === TERMINAL_UNAVAILABLE_DOMAIN_CODE || error.status === StatusCode.NOT_FOUND) {
      return jsonReply(404, { error: TERMINAL_UNAVAILABLE_DOMAIN_CODE });
    }
    if (code === OUTCOME_UNKNOWN_DOMAIN_CODE || error.status === StatusCode.DEADLINE_EXCEEDED) {
      return jsonReply(504, { error: OUTCOME_UNKNOWN_DOMAIN_CODE, outcomeUnknown: true });
    }
    return jsonReply(503, { error: code || CORE_UNAVAILABLE_DOMAIN_CODE });
  }
  return jsonReply(503, { error: CORE_UNAVAILABLE_DOMAIN_CODE });
}

const CHANNEL_TD_PATHS = new Set<string>([
  "/api/terminals",
  "/api/terminal/rerun",
  FINISHED_TERMINAL_SCREEN_PATH,
  TERMINAL_PREVIEWS_PATH,
]);

/** Channel-worker adapter for TerminalDirectoryService routes over a live Relay or local mux `Session`. */
export function openProtoTerminalDirectoryChannelRequest(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelRead> | undefined {
  if (!CHANNEL_TD_PATHS.has(path)) return undefined;
  return (async () => {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    const opts = { ...(signal && { signal }), deadlineMs: 20_000 };
    try {
      if (path === "/api/terminals") {
        const { decodeProtoEnvironmentDirectory } = await import("@sigo/environment/proto-hello");
        const refresh =
          typeof body === "object" && body !== null && "refresh" in body && body.refresh === true;
        const resp = await rpc.unary(
          TerminalDirectoryService.method.listDirectory,
          { refresh },
          opts,
        );
        if (!resp.directory) return jsonReply(503, { error: CORE_UNAVAILABLE_DOMAIN_CODE });
        return jsonReply(
          200,
          terminalDirectorySchema.parse(decodeProtoEnvironmentDirectory(resp.directory)),
        );
      }
      if (path === "/api/terminal/rerun" || path === FINISHED_TERMINAL_SCREEN_PATH) {
        const ref = terminalReferenceSchema.safeParse(
          typeof body === "object" && body !== null && "reference" in body
            ? body.reference
            : undefined,
        );
        if (!ref.success) return jsonReply(400, { error: INVALID_REQUEST_DOMAIN_CODE });
        if (path === "/api/terminal/rerun") {
          const resp = await rpc.unary(
            TerminalDirectoryService.method.rerunTerminal,
            { reference: ref.data },
            opts,
          );
          return jsonReply(200, { address: resp.address });
        }
        const resp = await rpc.unary(
          TerminalDirectoryService.method.readFinishedScreen,
          { reference: ref.data },
          opts,
        );
        return jsonReply(200, { text: resp.text });
      }
      const parsed = terminalPreviewsRequestSchema.safeParse(body);
      if (!parsed.success) return jsonReply(400, { error: INVALID_REQUEST_DOMAIN_CODE });
      const resp = await rpc.unary(
        TerminalDirectoryService.method.readTerminalPreviews,
        {
          references: parsed.data.references,
          ...(parsed.data.lines !== undefined && { lines: parsed.data.lines }),
        },
        opts,
      );
      return jsonReply(200, { previews: { ...resp.previews } });
    } catch (error) {
      return mapError(error);
    } finally {
      rpc.dispose();
    }
  })();
}

/** Channel-worker topic adapter serving `/api/terminal/previews` over a live Relay or local mux `Session`. */
export function openProtoTerminalPreviewsChannelTopic(
  session: Session,
  topic: ChannelTopic<unknown>,
  resumeCursor: TopicCursor | undefined,
  signal: AbortSignal,
): AsyncIterable<TopicPublication<unknown>> | undefined {
  if (topic.path !== TERMINAL_PREVIEWS_PATH) return undefined;
  const parsed = terminalPreviewsRequestSchema.safeParse(topic.request?.(resumeCursor) ?? {});
  if (!parsed.success) return undefined;
  return (async function* () {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    let lastCursor: TopicCursor | undefined = resumeCursor;
    let caughtUp = false;
    try {
      for await (const frame of rpc.serverStream(
        TerminalDirectoryService.method.streamTerminalPreviews,
        {
          references: parsed.data.references,
          ...(parsed.data.lines !== undefined && { lines: parsed.data.lines }),
          resumeCursor: resumeCursor
            ? { generation: resumeCursor.generation, seq: resumeCursor.seq }
            : { generation: "", seq: 0 },
        },
        { signal, priority: "metadata", compressible: true },
      )) {
        const frameCursor: TopicCursor | undefined =
          frame.cursor && frame.cursor.generation && frame.cursor.seq > 0
            ? { generation: frame.cursor.generation, seq: frame.cursor.seq }
            : undefined;
        if (frame.event.case === "caughtUp") {
          const cursor =
            frame.event.value.cursor &&
            frame.event.value.cursor.generation &&
            frame.event.value.cursor.seq > 0
              ? {
                  generation: frame.event.value.cursor.generation,
                  seq: frame.event.value.cursor.seq,
                }
              : (frameCursor ?? lastCursor);
          if (!caughtUp && cursor) {
            caughtUp = true;
            lastCursor = cursor;
            yield { kind: "caught-up", cursor };
          }
          continue;
        }
        if (frame.event.case === "snapshot") {
          const cursor = frameCursor ?? { generation: crypto.randomUUID(), seq: frame.revision };
          lastCursor = cursor;
          const value = { ...frame.event.value.previews };
          yield { kind: "snapshot", cursor, apply: () => value };
          continue;
        }
        if (frame.event.case === "delta") {
          if (!frameCursor || !lastCursor) continue;
          const from = lastCursor;
          lastCursor = frameCursor;
          const removes = [...frame.event.value.removes];
          const upserts = { ...frame.event.value.upserts };
          yield {
            kind: "changes",
            from,
            cursor: frameCursor,
            apply(previous) {
              const next: Record<string, string> = {
                ...(previous as Record<string, string> | undefined),
              };
              for (const removed of removes) delete next[removed];
              for (const [k, v] of Object.entries(upserts)) next[k] = v;
              return next;
            },
          };
        }
      }
    } catch (error) {
      if (
        isDaemonRpcError(error) &&
        (error.status === StatusCode.UNAVAILABLE ||
          error.domainCode === PREVIEW_UNAVAILABLE_DOMAIN_CODE ||
          error.domainCode === CORE_UNAVAILABLE_DOMAIN_CODE)
      ) {
        throw new TopicUnavailable();
      }
      throw error;
    } finally {
      rpc.dispose();
    }
  })();
}
