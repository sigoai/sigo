import {
  createDaemonRpcClient,
  InboxService,
  type ProtoStreamInboxResponse,
} from "@sigo/daemon-protocol";
import {
  LOCAL_CHANNEL_FRAME_BYTES,
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
} from "@sigo/relay/contract";
import { openLocalSession, type Carrier, type Session } from "@sigo/secure-channel";

import {
  applyInboxEvent,
  extendedInboxMarkRequestSchema,
  type InboxCursor,
  type InboxEntryIdentity,
  type InboxEvent,
  type TerminalInbox,
} from "../inbox.ts";
import { inboxPreviewRequestSchema, inboxReplyRequestSchema } from "../quick-reply.ts";
import {
  decodeProtoInboxEvent,
  decodeProtoInboxSnapshot,
  encodeProtoInboxEntryIdentity,
  encodeProtoInboxMarkAction,
  mapInboxRpcError,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxOutcomeUnknownError,
  ProtoInboxSessionEndedError,
  ProtoInboxUnauthorizedError,
  type ExtendedInboxMarkAction,
} from "./proto-inbox-codec.ts";
import { previewProtoInbox, replyProtoInbox } from "./proto-inbox-quick-reply.ts";

export {
  decodeProtoInboxEntry,
  decodeProtoInboxEvent,
  decodeProtoInboxSnapshot,
  encodeProtoInboxEntryIdentity,
  encodeProtoInboxMarkAction,
  INBOX_CORE_UNAVAILABLE_DOMAIN_CODE,
  INBOX_SESSION_ENDED_DOMAIN_CODE,
  ProtoInboxCoreUnavailableError,
  ProtoInboxInvalidRequestError,
  ProtoInboxOutcomeUnknownError,
  ProtoInboxSessionEndedError,
  ProtoInboxUnauthorizedError,
  type ExtendedInboxMarkAction,
} from "./proto-inbox-codec.ts";
export {
  decodeProtoInboxPreview,
  decodeProtoInboxReplyResult,
  previewProtoInbox,
  replyProtoInbox,
} from "./proto-inbox-quick-reply.ts";
export {
  acceptProtoEarlyInboxTopic,
  decodeProtoDisplaySnapshot,
  openProtoInboxDisplayChannelRead,
  streamProtoInboxDisplayEvents,
  streamProtoInboxTopic,
  type ProtoInboxDisplayEvent,
} from "./proto-inbox-topics.ts";

/** Fetch the current decorated Inbox snapshot via `InboxService/GetInbox`. */
export async function getProtoInbox(
  session: Session,
  signal?: AbortSignal,
): Promise<TerminalInbox> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    const response = await client.unary(
      InboxService.method.getInbox,
      {},
      signal ? { signal, priority: "metadata" } : { priority: "metadata" },
    );
    if (!response.inbox) throw new ProtoInboxCoreUnavailableError();
    return decodeProtoInboxSnapshot(response.inbox);
  } catch (error) {
    mapInboxRpcError(error);
  } finally {
    client.dispose();
  }
}

/** Record an Inbox mark (read, unread, snooze, mute, unmute, pin, unpin) via `InboxService/MarkInbox`. */
export async function markProtoInbox(
  session: Session,
  entry: InboxEntryIdentity,
  action: ExtendedInboxMarkAction,
  signal?: AbortSignal,
): Promise<{ readonly marked: true }> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    await client.unary(
      InboxService.method.markInbox,
      {
        action: encodeProtoInboxMarkAction(action),
        entry: encodeProtoInboxEntryIdentity(entry),
      },
      signal ? { signal, priority: "control" } : { priority: "control" },
    );
    return { marked: true };
  } catch (error) {
    mapInboxRpcError(error);
  } finally {
    client.dispose();
  }
}

export interface StreamProtoInboxOptions {
  readonly early?: boolean;
  readonly enableResume?: boolean;
  readonly resumeCursor?: InboxCursor;
  readonly earlyTimeoutMs?: number;
}

/**
 * Subscribe to `InboxService/StreamInbox` events over an established mux `Session`.
 *
 * When `options.early` is true (and no `resumeCursor` is provided), listens for a server-initiated
 * early-subscribe push stream (even stream ID) and falls back cleanly to a client-initiated
 * `StreamInbox` RPC if no early push arrives within `earlyTimeoutMs`.
 */
export async function* streamProtoInboxEvents(
  session: Session,
  signal: AbortSignal,
  options: StreamProtoInboxOptions = {},
): AsyncGenerator<InboxEvent, void, undefined> {
  const useEarly = options.early === true && !options.resumeCursor;
  const client = createDaemonRpcClient(session, { acceptServerStreams: useEarly });
  try {
    if (useEarly) {
      let pushMessages: AsyncIterable<ProtoStreamInboxResponse> | undefined;
      let resolvePush: ((messages: AsyncIterable<ProtoStreamInboxResponse>) => void) | undefined;
      const pushPromise = new Promise<AsyncIterable<ProtoStreamInboxResponse>>((resolve) => {
        resolvePush = resolve;
      });
      const off = client.onServerStream(InboxService.method.streamInbox, (messages) => {
        if (!pushMessages) {
          pushMessages = messages;
          resolvePush?.(messages);
        }
      });
      const timeoutMs = options.earlyTimeoutMs ?? 400;
      const picked = await new Promise<
        { kind: "push"; messages: AsyncIterable<ProtoStreamInboxResponse> } | { kind: "timeout" }
      >((resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          reject(signal.reason);
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve({ kind: "timeout" });
        }, timeoutMs);
        signal.addEventListener("abort", onAbort, { once: true });
        void pushPromise.then((messages) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", onAbort);
          resolve({ kind: "push", messages });
        });
      });
      off();
      if (picked.kind === "push") {
        const iterator = picked.messages[Symbol.asyncIterator]();
        const abortCleanup = () => {
          void iterator.return?.();
        };
        signal.addEventListener("abort", abortCleanup, { once: true });
        try {
          while (!signal.aborted) {
            const next = await iterator.next();
            if (next.done) break;
            const decoded = decodeProtoInboxEvent(next.value);
            if (decoded) yield decoded;
          }
        } finally {
          signal.removeEventListener("abort", abortCleanup);
        }
        return;
      }
    }

    const request = {
      enableResume: options.enableResume ?? Boolean(options.resumeCursor),
      ...(options.resumeCursor && {
        resumeCursor: {
          id: options.resumeCursor.id,
          seq: options.resumeCursor.seq,
        },
      }),
    };
    for await (const raw of client.serverStream(InboxService.method.streamInbox, request, {
      signal,
      priority: "metadata",
    })) {
      const decoded = decodeProtoInboxEvent(raw);
      if (decoded) yield decoded;
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    mapInboxRpcError(error);
  } finally {
    client.dispose();
  }
}

/** Open a local mux session on `openCarrier` and yield applied `TerminalInbox` snapshots. */
export async function* openProtoInboxStream(
  openCarrier: (signal: AbortSignal) => Carrier | Promise<Carrier>,
  signal: AbortSignal,
  options: StreamProtoInboxOptions = {},
): AsyncGenerator<TerminalInbox, void, undefined> {
  const carrier = await openCarrier(signal);
  const session = await openLocalSession(carrier, "initiator");
  let current: TerminalInbox | undefined;
  try {
    for await (const event of streamProtoInboxEvents(session, signal, options)) {
      current = applyInboxEvent(current, event);
      yield current;
    }
  } finally {
    session.close();
  }
}

/** Open a short-lived local mux session on `openCarrier` and send `InboxService/MarkInbox`. */
export async function requestProtoInboxMark(
  openCarrier: (signal: AbortSignal) => Carrier | Promise<Carrier>,
  entry: InboxEntryIdentity,
  action: ExtendedInboxMarkAction,
  signal?: AbortSignal,
): Promise<{ readonly marked: true }> {
  const active = signal ?? new AbortController().signal;
  const carrier = await openCarrier(active);
  const session = await openLocalSession(carrier, "initiator");
  try {
    return await markProtoInbox(session, entry, action, signal);
  } finally {
    session.close();
  }
}

export interface ProtoInboxHttpReply {
  readonly status: number;
  readonly body: unknown;
}

/**
 * Dispatch unary Inbox channel routes (`/api/inbox`, `/api/inbox/mark`, `/api/inbox/preview`,
 * `/api/inbox/reply`) onto `InboxService` over a live mux `Session` (used by Mobile and Web
 * `proto` builds; ADR-0007, ADR-0072).
 */
export async function callProtoInboxChannelRoute(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ProtoInboxHttpReply | undefined> {
  if (
    path !== "/api/inbox" &&
    path !== "/api/inbox/mark" &&
    path !== "/api/inbox/preview" &&
    path !== "/api/inbox/reply"
  ) {
    return undefined;
  }
  try {
    if (path === "/api/inbox") {
      return { status: 200, body: await getProtoInbox(session, signal) };
    }
    if (path === "/api/inbox/preview") {
      const parsed = inboxPreviewRequestSchema.safeParse(body);
      if (!parsed.success) {
        return { status: 400, body: { error: "invalid_request" } };
      }
      return { status: 200, body: await previewProtoInbox(session, parsed.data.request, signal) };
    }
    if (path === "/api/inbox/reply") {
      const parsed = inboxReplyRequestSchema.safeParse(body);
      if (!parsed.success) {
        return { status: 400, body: { error: "invalid_request" } };
      }
      return {
        status: 200,
        body: await replyProtoInbox(session, parsed.data.request, parsed.data.input, signal),
      };
    }
    const parsed =
      typeof body === "object" && body !== null && "mark" in body
        ? extendedInboxMarkRequestSchema.safeParse(body.mark)
        : undefined;
    if (!parsed?.success) {
      return { status: 400, body: { error: "invalid_request" } };
    }
    const result = await markProtoInbox(session, parsed.data.entry, parsed.data.action, signal);
    return { status: 200, body: result };
  } catch (error) {
    if (error instanceof ProtoInboxOutcomeUnknownError) {
      return { status: 504, body: { error: "outcome_unknown", outcomeUnknown: true } };
    }
    if (error instanceof ProtoInboxSessionEndedError) {
      return { status: 410, body: { error: "session_ended" } };
    }
    if (error instanceof ProtoInboxCoreUnavailableError) {
      return { status: 503, body: { error: "core_unavailable" } };
    }
    if (error instanceof ProtoInboxInvalidRequestError) {
      return { status: 400, body: { error: "invalid_request" } };
    }
    if (error instanceof ProtoInboxUnauthorizedError) {
      return { status: 401, body: { error: "session_required" } };
    }
    throw error;
  }
}

/**
 * Browser WebSocket loopback `Carrier` targeting `/api/channel/local` with optional
 * `?early=inbox` query parameter to trigger zero-RTT server-initiated early subscribe.
 */
export function createProtoLoopbackInboxCarrier(
  origin: URL,
  signal: AbortSignal,
  early = true,
): Carrier {
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) ||
    (origin.protocol !== "https:" && origin.protocol !== "http:") ||
    origin.username ||
    origin.password
  ) {
    throw new Error("The Local owner carrier requires a loopback origin.");
  }
  signal.throwIfAborted();
  const url = new URL(early ? `${LOCAL_CHANNEL_PATH}?early=inbox` : LOCAL_CHANNEL_PATH, origin);
  url.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, LOCAL_CHANNEL_PROTOCOL);
  socket.binaryType = "arraybuffer";

  const messages = new Set<Parameters<Carrier["onMessage"]>[0]>();
  const closures = new Set<(reason?: Error) => void>();
  let failure: Error | undefined;

  function close(reason?: unknown): void {
    if (failure) return;
    failure = reason instanceof Error ? reason : new Error("Loopback channel closed.");
    signal.removeEventListener("abort", onAbort);
    for (const listener of closures) listener(failure);
    closures.clear();
    messages.clear();
    try {
      socket.close();
    } catch {
      // Socket already closing or closed.
    }
  }

  function onAbort(): void {
    close(signal.reason ?? new Error("Loopback channel aborted."));
  }

  const ready = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Loopback WebSocket error.")), {
      once: true,
    });
    socket.addEventListener("close", () => reject(new Error("Loopback channel closed.")), {
      once: true,
    });
  });
  void ready.catch(() => {});
  signal.addEventListener("abort", onAbort, { once: true });

  socket.addEventListener("message", ({ data }: { data: unknown }) => {
    if (failure) return;
    if (!(data instanceof ArrayBuffer) || data.byteLength === 0) {
      close(new Error("Invalid loopback WebSocket frame."));
      return;
    }
    const frame = new Uint8Array(data);
    for (const listener of messages) listener(frame);
  });
  socket.addEventListener("close", () => close(), { once: true });

  return {
    maxFrameSize: LOCAL_CHANNEL_FRAME_BYTES,
    async open() {
      if (failure) throw failure;
      await ready;
      if (failure) throw failure;
    },
    async writable() {
      while (socket.readyState === 1 && socket.bufferedAmount > 4 * LOCAL_CHANNEL_FRAME_BYTES) {
        await new Promise<void>((resolve) => setTimeout(resolve, 4));
      }
      if (failure) throw failure;
    },
    async send(bytes) {
      if (bytes.length === 0 || bytes.length > LOCAL_CHANNEL_FRAME_BYTES) {
        throw new Error("Invalid loopback channel frame length.");
      }
      await ready;
      if (failure) throw failure;
      socket.send(bytes);
    },
    close,
    onClose(listener) {
      if (failure) listener(failure);
      else closures.add(listener);
      return () => closures.delete(listener);
    },
    onMessage(listener) {
      messages.add(listener);
      return () => messages.delete(listener);
    },
  };
}
