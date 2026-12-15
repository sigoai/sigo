import {
  CONTROL_DENIED_DOMAIN_CODE,
  CORE_UNAVAILABLE_DOMAIN_CODE,
  createDaemonRpcClient,
  INVALID_REQUEST_DOMAIN_CODE,
  LAYOUT_UNAVAILABLE_DOMAIN_CODE,
  OUTCOME_UNKNOWN_DOMAIN_CODE,
  StatusCode,
  UNSUPPORTED_INTENT_DOMAIN_CODE,
} from "@sigo/daemon-protocol";
import { parseLayoutView, type LayoutView } from "@sigo/layout/client";
import {
  isUnsupportedIntent,
  layoutEditSchema,
  layoutTargetSchema,
  layoutWatchTargetSchema,
  type LayoutEdit,
  type LayoutIntent,
  type VersionedLayout,
} from "@sigo/layout/contract";
import type { ProtoLayoutReceipt } from "@sigo/layout/proto";
import {
  createLoopbackChannelCarrier,
  TopicUnavailable,
  type ChannelRead,
  type ChannelTopic,
  type TopicPublication,
} from "@sigo/relay/channel-client";
import { applyTopicPatch, type TopicCursor } from "@sigo/relay/contract";
import type { Session } from "@sigo/secure-channel";
import { HTTPError, type NormalizedOptions } from "ky";

import { pageOrigin } from "../account/page-location.ts";
import { readDesktopBridge } from "../desktop/desktop-workbench.ts";
import { DAEMON_PROTOCOL } from "../environment/daemon-protocol.ts";
import {
  ensureLocalProtocolReady,
  type EnvironmentClient,
} from "../environment/environment-api.ts";

const REJECTION_STATUS: Readonly<Record<string, number>> = {
  invalid_worktree: 400,
  invalid_worktree_name: 400,
  invalid_branch: 400,
  worktree_exists: 422,
  worktree_failed: 503,
};

function syntheticHttpError(path: string, status: number, code: string): HTTPError {
  const url = new URL(path, pageOrigin()).href;
  const request = new Request(url, { method: "POST" });
  const response = Response.json({ error: code }, { status });
  const options: NormalizedOptions = {
    method: "POST",
    credentials: "same-origin",
    retry: {
      limit: 0,
      methods: [],
      statusCodes: [],
      afterStatusCodes: [],
      maxRetryAfter: Number.POSITIVE_INFINITY,
      backoffLimit: Number.POSITIVE_INFINITY,
      delay: () => 0,
    },
    prefixUrl: "",
    context: {},
    onDownloadProgress: undefined,
    onUploadProgress: undefined,
  };
  return new HTTPError(response, request, options);
}

/** True when this Web client should route Layout RPCs over the local Rust Protobuf mux. */
export function shouldUseProtoLocalLayout(client: EnvironmentClient | undefined): boolean {
  return DAEMON_PROTOCOL === "proto" && client?.target.via === "local" && !readDesktopBridge();
}

export async function readProtoLocalLayout(
  coreId: string,
  signal?: AbortSignal,
): Promise<LayoutView> {
  await ensureLocalProtocolReady(signal);
  const { readProtoLayout, withProtoLocalLayoutRpc } = await import("@sigo/layout/proto");
  return withProtoLocalLayoutRpc(
    (active) =>
      createLoopbackChannelCarrier(new URL(pageOrigin()), active ?? new AbortController().signal),
    (rpc) => readProtoLayout(rpc, coreId, signal),
    signal,
  );
}

export async function sendProtoLocalLayoutEdit(
  coreId: string,
  version: number,
  intent: LayoutIntent,
  onConflict: ((snapshot: VersionedLayout) => Promise<void> | void) | undefined,
  createOutcomeUnknownError: () => Error,
): Promise<ProtoLayoutReceipt> {
  await ensureLocalProtocolReady();
  const { editProtoLayout, ProtoLayoutRpcError, withProtoLocalLayoutRpc } =
    await import("@sigo/layout/proto");
  let expected = version;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const edit: LayoutEdit = { coreId, version: expected, intent };
      const outcome = await withProtoLocalLayoutRpc(
        (active) =>
          createLoopbackChannelCarrier(
            new URL(pageOrigin()),
            active ?? new AbortController().signal,
          ),
        (rpc) => editProtoLayout(rpc, edit),
      );
      if (outcome.kind === "settled") return outcome.receipt;
      if (outcome.kind === "conflict") {
        await onConflict?.(outcome.snapshot);
        expected = outcome.snapshot.version;
        continue;
      }
      const status = REJECTION_STATUS[outcome.code] ?? 400;
      throw syntheticHttpError("/api/layout/edit", status, outcome.code);
    } catch (error) {
      if (error instanceof ProtoLayoutRpcError) {
        if (
          error.domainCode === OUTCOME_UNKNOWN_DOMAIN_CODE ||
          error.status === StatusCode.DEADLINE_EXCEEDED
        ) {
          throw createOutcomeUnknownError();
        }
        if (
          error.domainCode === CONTROL_DENIED_DOMAIN_CODE ||
          error.status === StatusCode.PERMISSION_DENIED
        ) {
          throw syntheticHttpError("/api/layout/edit", 403, CONTROL_DENIED_DOMAIN_CODE);
        }
        if (
          error.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
          error.domainCode === UNSUPPORTED_INTENT_DOMAIN_CODE ||
          error.status === StatusCode.INVALID_ARGUMENT
        ) {
          throw syntheticHttpError(
            "/api/layout/edit",
            400,
            error.domainCode || INVALID_REQUEST_DOMAIN_CODE,
          );
        }
        if (
          error.domainCode === CORE_UNAVAILABLE_DOMAIN_CODE ||
          error.status === StatusCode.NOT_FOUND
        ) {
          throw syntheticHttpError("/api/layout/edit", 404, CORE_UNAVAILABLE_DOMAIN_CODE);
        }
        throw syntheticHttpError("/api/layout/edit", 503, error.domainCode || "layout_unavailable");
      }
      if (error instanceof HTTPError) throw error;
      throw error;
    }
  }
  throw new Error("Layout kept changing.");
}

export async function* watchProtoLocalLayouts(
  coreIds: readonly string[],
  signal: AbortSignal,
): AsyncGenerator<Record<string, LayoutView>, void, undefined> {
  await ensureLocalProtocolReady(signal);
  const { openProtoLocalLayoutWatch } = await import("@sigo/layout/proto");
  const snapshots: Record<string, LayoutView> = {};
  for await (const event of openProtoLocalLayoutWatch(
    (active) => createLoopbackChannelCarrier(new URL(pageOrigin()), active),
    coreIds,
    signal,
  )) {
    const coreId = event.coreId ?? coreIds[0];
    if (!coreId) continue;
    snapshots[coreId] = parseLayoutView({
      ...event.snapshot,
      ...(event.places && { places: event.places }),
      ...(event.home && { home: event.home }),
    });
    yield { ...snapshots };
  }
}

const layoutEncoder = new TextEncoder();

function layoutJsonReply(status: number, body: unknown): ChannelRead {
  const bytes = layoutEncoder.encode(JSON.stringify(body));
  return {
    head: { status, headers: { "content-type": "application/json" } },
    body: {
      async *[Symbol.asyncIterator]() {
        yield bytes;
      },
    },
  };
}

interface ProtoLayoutErrorShape {
  readonly status: StatusCode;
  readonly domainCode: string;
}

function isProtoLayoutError(error: unknown): error is Error & ProtoLayoutErrorShape {
  return (
    error instanceof Error &&
    "status" in error &&
    typeof error.status === "number" &&
    "domainCode" in error &&
    typeof error.domainCode === "string"
  );
}

function mapLayoutRpcErrorToReply(error: unknown): ChannelRead {
  if (isProtoLayoutError(error)) {
    const { status, domainCode } = error;
    if (domainCode === UNSUPPORTED_INTENT_DOMAIN_CODE) {
      return layoutJsonReply(400, { error: UNSUPPORTED_INTENT_DOMAIN_CODE });
    }
    if (domainCode === INVALID_REQUEST_DOMAIN_CODE || status === StatusCode.INVALID_ARGUMENT) {
      return layoutJsonReply(400, { error: INVALID_REQUEST_DOMAIN_CODE });
    }
    if (domainCode === CORE_UNAVAILABLE_DOMAIN_CODE || status === StatusCode.NOT_FOUND) {
      return layoutJsonReply(404, { error: CORE_UNAVAILABLE_DOMAIN_CODE });
    }
    if (domainCode === CONTROL_DENIED_DOMAIN_CODE || status === StatusCode.PERMISSION_DENIED) {
      return layoutJsonReply(403, { error: domainCode || CONTROL_DENIED_DOMAIN_CODE });
    }
    if (domainCode === OUTCOME_UNKNOWN_DOMAIN_CODE || status === StatusCode.DEADLINE_EXCEEDED) {
      return layoutJsonReply(504, { error: OUTCOME_UNKNOWN_DOMAIN_CODE, outcomeUnknown: true });
    }
    return layoutJsonReply(503, { error: domainCode || LAYOUT_UNAVAILABLE_DOMAIN_CODE });
  }
  return layoutJsonReply(503, { error: LAYOUT_UNAVAILABLE_DOMAIN_CODE });
}

/**
 * Channel-worker adapter dispatching `/api/layout` and `/api/layout/edit` over an established
 * Relay or local mux `Session` when `DAEMON_PROTOCOL === "proto"`.
 */
export function openProtoLayoutChannelRequest(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelRead> | undefined {
  if (path !== "/api/layout" && path !== "/api/layout/edit") return undefined;
  return (async () => {
    const { editProtoLayout, readProtoLayout } = await import("@sigo/layout/proto");
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      if (path === "/api/layout") {
        const parsed = layoutTargetSchema.safeParse(body);
        if (!parsed.success) return layoutJsonReply(400, { error: INVALID_REQUEST_DOMAIN_CODE });
        const view = await readProtoLayout(rpc, parsed.data.coreId, signal);
        return layoutJsonReply(200, view);
      }
      const parsed = layoutEditSchema.safeParse(body);
      if (!parsed.success) {
        return layoutJsonReply(400, {
          error: isUnsupportedIntent(body)
            ? UNSUPPORTED_INTENT_DOMAIN_CODE
            : INVALID_REQUEST_DOMAIN_CODE,
        });
      }
      const outcome = await editProtoLayout(rpc, parsed.data, signal);
      if (outcome.kind === "settled") return layoutJsonReply(200, outcome.receipt);
      if (outcome.kind === "conflict") return layoutJsonReply(409, outcome.snapshot);
      return layoutJsonReply(REJECTION_STATUS[outcome.code] ?? 400, { error: outcome.code });
    } catch (error) {
      return mapLayoutRpcErrorToReply(error);
    } finally {
      rpc.dispose();
    }
  })();
}

/**
 * Channel-worker topic adapter serving `/api/layout/watch` via `LayoutService/WatchLayout` over
 * an established Relay or local mux `Session` when `DAEMON_PROTOCOL === "proto"`.
 */
export function openProtoLayoutChannelTopic(
  session: Session,
  topic: ChannelTopic<unknown>,
  resumeCursor: TopicCursor | undefined,
  signal: AbortSignal,
): AsyncIterable<TopicPublication<unknown>> | undefined {
  if (topic.path !== "/api/layout/watch") return undefined;
  const parsed = layoutWatchTargetSchema.safeParse(topic.request?.(resumeCursor) ?? {});
  if (!parsed.success) return undefined;
  const coreIds = "coreIds" in parsed.data ? parsed.data.coreIds : [parsed.data.coreId];
  return (async function* () {
    const { ProtoLayoutRpcError, watchProtoLayoutFrames } = await import("@sigo/layout/proto");
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    let lastCursor: TopicCursor | undefined = resumeCursor;
    let pendingFull: Record<string, LayoutView> | undefined;
    let caughtUp = false;
    try {
      for await (const frame of watchProtoLayoutFrames(rpc, coreIds, resumeCursor, signal)) {
        if (frame.kind === "caught-up") {
          if (pendingFull) {
            const value = pendingFull;
            pendingFull = undefined;
            lastCursor = frame.cursor;
            yield { kind: "snapshot", cursor: frame.cursor, apply: () => value };
          }
          if (!caughtUp) {
            caughtUp = true;
            lastCursor = frame.cursor;
            yield { kind: "caught-up", cursor: frame.cursor };
          }
          continue;
        }
        if (frame.kind === "patch") {
          const coreId = frame.coreId || coreIds[0];
          if (!coreId || !lastCursor) continue;
          const patchOps: unknown = JSON.parse(frame.patchJson);
          const from = lastCursor;
          lastCursor = frame.cursor;
          yield {
            kind: "changes",
            from,
            cursor: frame.cursor,
            apply(previous) {
              const map = (previous as Record<string, LayoutView> | undefined) ?? {};
              const before = map[coreId];
              if (!before) return map;
              return { ...map, [coreId]: parseLayoutView(applyTopicPatch(before, patchOps)) };
            },
          };
          continue;
        }
        const coreId = frame.event.coreId ?? coreIds[0];
        if (!coreId) continue;
        const view = parseLayoutView({
          ...frame.event.snapshot,
          ...(frame.event.places && { places: frame.event.places }),
          ...(frame.event.home && { home: frame.event.home }),
        });
        if (!caughtUp) {
          pendingFull ??= {};
          pendingFull[coreId] = view;
          if (frame.cursor) lastCursor = frame.cursor;
        } else if (frame.cursor) {
          const from = lastCursor;
          lastCursor = frame.cursor;
          if (from) {
            yield {
              kind: "changes",
              from,
              cursor: frame.cursor,
              apply(previous) {
                const map = (previous as Record<string, LayoutView> | undefined) ?? {};
                return { ...map, [coreId]: view };
              },
            };
          } else {
            yield {
              kind: "snapshot",
              cursor: frame.cursor,
              apply: () => ({ [coreId]: view }),
            };
          }
        }
      }
    } catch (error) {
      if (
        error instanceof ProtoLayoutRpcError &&
        (error.status === StatusCode.UNAVAILABLE ||
          error.domainCode === CORE_UNAVAILABLE_DOMAIN_CODE ||
          error.domainCode === LAYOUT_UNAVAILABLE_DOMAIN_CODE)
      ) {
        throw new TopicUnavailable();
      }
      throw error;
    } finally {
      rpc.dispose();
    }
  })();
}
