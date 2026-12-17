import { decodeProtoEnvironmentDirectory } from "../../../contexts/environment/src/client/proto-stream.ts";
import { diffTopicValue, topicRequestSchema } from "../../../contexts/relay/src/contract.ts";
import {
  TERMINAL_PREVIEWS_PATH,
  terminalDirectorySchema,
  terminalPreviewsRequestSchema,
  terminalReferenceSchema,
  terminalScreenshotStageSchema,
} from "../../../contexts/terminals/src/contract.ts";
import {
  CONTROL_DENIED_DOMAIN_CODE,
  CORE_UNAVAILABLE_DOMAIN_CODE,
  createDaemonRpcClient,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  OUTCOME_UNKNOWN_DOMAIN_CODE,
  OWNER_ONLY_DOMAIN_CODE,
  PREVIEW_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
  TERMINAL_UNAVAILABLE_DOMAIN_CODE,
  TerminalDirectoryService,
  type DaemonRpcClient,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";
import { FINISHED_TERMINAL_SCREEN_PATH, TERMINAL_SCREENSHOT_STAGE_PATH } from "./test-paths.ts";

export const TERMINAL_DIRECTORY_PATH = "/api/terminals";
export const TERMINAL_RERUN_PATH = "/api/terminal/rerun";

const TERMINAL_DIRECTORY_PATHS: ReadonlySet<string> = new Set([
  TERMINAL_DIRECTORY_PATH,
  TERMINAL_RERUN_PATH,
  FINISHED_TERMINAL_SCREEN_PATH,
  TERMINAL_PREVIEWS_PATH,
  TERMINAL_SCREENSHOT_STAGE_PATH,
]);

export function isProtoTerminalDirectoryPath(path: string): boolean {
  return TERMINAL_DIRECTORY_PATHS.has(path);
}

function isSession(value: unknown): value is Session {
  return (
    typeof value === "object" &&
    value !== null &&
    "openStream" in value &&
    typeof value.openStream === "function" &&
    "close" in value &&
    typeof value.close === "function"
  );
}

function callOpts(signal?: AbortSignal) {
  return {
    ...(signal && { signal }),
    deadlineMs: 20_000,
  };
}

function mapTerminalDirectoryRpcError(error: unknown): Response {
  if (isDaemonRpcError(error)) {
    const code = error.domainCode;
    if (error.status === StatusCode.UNAUTHENTICATED || code === "session_required") {
      return Response.json({ error: code || "session_required" }, { status: 401 });
    }
    if (code === OWNER_ONLY_DOMAIN_CODE) {
      return Response.json({ error: OWNER_ONLY_DOMAIN_CODE }, { status: 403 });
    }
    if (code === CONTROL_DENIED_DOMAIN_CODE || error.status === StatusCode.PERMISSION_DENIED) {
      return Response.json({ error: code || CONTROL_DENIED_DOMAIN_CODE }, { status: 403 });
    }
    if (code === INVALID_REQUEST_DOMAIN_CODE || error.status === StatusCode.INVALID_ARGUMENT) {
      return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
    }
    if (code === TERMINAL_UNAVAILABLE_DOMAIN_CODE || error.status === StatusCode.NOT_FOUND) {
      return Response.json({ error: TERMINAL_UNAVAILABLE_DOMAIN_CODE }, { status: 404 });
    }
    if (code === OUTCOME_UNKNOWN_DOMAIN_CODE || error.status === StatusCode.DEADLINE_EXCEEDED) {
      return Response.json(
        { error: OUTCOME_UNKNOWN_DOMAIN_CODE, outcomeUnknown: true },
        { status: 504 },
      );
    }
    if (code === PREVIEW_UNAVAILABLE_DOMAIN_CODE) {
      return Response.json({ error: PREVIEW_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
    }
    if (code === CORE_UNAVAILABLE_DOMAIN_CODE || error.status === StatusCode.UNAVAILABLE) {
      return Response.json({ error: CORE_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
    }
    return Response.json({ error: code || CORE_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
  }
  return Response.json({ error: CORE_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
}

function isSubscriptionRequest(body: unknown): boolean {
  return typeof body === "object" && body !== null && "subscription" in body;
}

/**
 * Execute a unary TerminalDirectoryService route (`/api/terminals`, `/api/terminal/rerun`,
 * `/api/terminal/snapshot`, unary `/api/terminal/previews`, or `/api/terminal/stage-screenshot`)
 * over an established `DaemonRpcClient`.
 */
export async function callProtoTerminalDirectoryHttpRoute(
  rpc: DaemonRpcClient,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const opts = callOpts(signal);
  try {
    if (path === TERMINAL_DIRECTORY_PATH) {
      const refresh =
        typeof body === "object" && body !== null && "refresh" in body && body.refresh === true;
      const resp = await rpc.unary(
        TerminalDirectoryService.method.listDirectory,
        { refresh },
        opts,
      );
      if (!resp.directory) {
        return Response.json({ error: CORE_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
      }
      const directory = terminalDirectorySchema.parse(
        decodeProtoEnvironmentDirectory(resp.directory),
      );
      return Response.json(directory, { status: 200 });
    }

    if (path === TERMINAL_RERUN_PATH) {
      const parsed = terminalReferenceSchema.safeParse(
        typeof body === "object" && body !== null && "reference" in body
          ? body.reference
          : undefined,
      );
      if (!parsed.success) {
        return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
      }
      const resp = await rpc.unary(
        TerminalDirectoryService.method.rerunTerminal,
        { reference: parsed.data },
        opts,
      );
      return Response.json({ address: resp.address }, { status: 200 });
    }

    if (path === FINISHED_TERMINAL_SCREEN_PATH) {
      const parsed = terminalReferenceSchema.safeParse(
        typeof body === "object" && body !== null && "reference" in body
          ? body.reference
          : undefined,
      );
      if (!parsed.success) {
        return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
      }
      const resp = await rpc.unary(
        TerminalDirectoryService.method.readFinishedScreen,
        { reference: parsed.data },
        opts,
      );
      return Response.json({ text: resp.text }, { status: 200 });
    }

    if (path === TERMINAL_PREVIEWS_PATH) {
      const parsed = terminalPreviewsRequestSchema.safeParse(body);
      if (!parsed.success) {
        return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
      }
      const resp = await rpc.unary(
        TerminalDirectoryService.method.readTerminalPreviews,
        {
          references: parsed.data.references,
          ...(parsed.data.lines !== undefined && { lines: parsed.data.lines }),
        },
        opts,
      );
      return Response.json({ previews: { ...resp.previews } }, { status: 200 });
    }

    if (path === TERMINAL_SCREENSHOT_STAGE_PATH) {
      const parsed = terminalScreenshotStageSchema.safeParse(body);
      if (!parsed.success) {
        return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
      }
      const bytes = Uint8Array.from(Buffer.from(parsed.data.base64, "base64"));
      const resp = await rpc.unary(
        TerminalDirectoryService.method.stageScreenshot,
        {
          target: parsed.data.target,
          name: parsed.data.name,
          data: bytes,
        },
        opts,
      );
      return Response.json({ path: resp.path }, { status: 200 });
    }

    return Response.json({ error: "not_found" }, { status: 404 });
  } catch (error) {
    return mapTerminalDirectoryRpcError(error);
  }
}

/**
 * Open a Web `Response` streaming NDJSON topic frames backed by Protobuf
 * `TerminalDirectoryService/StreamTerminalPreviews`.
 */
export async function streamProtoTerminalPreviewsAsNdjsonResponse(
  session: Session,
  body: unknown,
  onClose: () => void,
  signal?: AbortSignal,
): Promise<Response> {
  const parsed = terminalPreviewsRequestSchema.safeParse(body);
  const topic = topicRequestSchema.safeParse(body);
  if (!parsed.success || !topic.success) {
    onClose();
    return Response.json({ error: INVALID_REQUEST_DOMAIN_CODE }, { status: 400 });
  }

  const resumeCursor = topic.data.cursor;
  const controller = new AbortController();
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const iterable = rpc.serverStream(
    TerminalDirectoryService.method.streamTerminalPreviews,
    {
      references: parsed.data.references,
      ...(parsed.data.lines !== undefined && { lines: parsed.data.lines }),
      resumeCursor: resumeCursor
        ? { generation: resumeCursor.generation, seq: resumeCursor.seq }
        : { generation: "", seq: 0 },
    },
    { signal: active, priority: "metadata", compressible: true },
  );
  const iterator = iterable[Symbol.asyncIterator]();

  type PreviewTopicCursor = { generation: string; seq: number };
  const extractCursor = (frame: {
    revision: number;
    cursor?: { generation: string; seq: number } | undefined;
  }): PreviewTopicCursor | undefined =>
    frame.cursor && frame.cursor.generation && frame.cursor.seq > 0
      ? { generation: frame.cursor.generation, seq: frame.cursor.seq }
      : undefined;

  const deltaToPatch = (delta: {
    readonly upserts: Record<string, string>;
    readonly removes: readonly string[];
  }) => [
    ...delta.removes.map((key) => ({ op: "remove" as const, path: [key] })),
    ...Object.entries(delta.upserts).map(([key, value]) => ({
      op: "set" as const,
      path: [key],
      value,
    })),
  ];

  let current: Record<string, string> = {};
  let lastCursor: PreviewTopicCursor | undefined = resumeCursor;
  let firstFrame: IteratorResult<
    Awaited<ReturnType<typeof iterator.next>> extends IteratorResult<infer V> ? V : never
  >;

  try {
    firstFrame = await iterator.next();
    if (firstFrame.done) {
      rpc.dispose();
      onClose();
      return Response.json({ error: PREVIEW_UNAVAILABLE_DOMAIN_CODE }, { status: 503 });
    }
  } catch (error) {
    rpc.dispose();
    onClose();
    return mapTerminalDirectoryRpcError(error);
  }

  const encoder = new TextEncoder();
  const encodeFrame = (
    frame: Awaited<ReturnType<typeof iterator.next>> extends IteratorResult<infer V> ? V : never,
  ): Uint8Array | undefined => {
    const cursor = extractCursor(frame);
    if (frame.event.case === "caughtUp") {
      const c =
        frame.event.value.cursor &&
        frame.event.value.cursor.generation &&
        frame.event.value.cursor.seq > 0
          ? { generation: frame.event.value.cursor.generation, seq: frame.event.value.cursor.seq }
          : (cursor ?? lastCursor);
      if (!c) return undefined;
      lastCursor = c;
      return encoder.encode(JSON.stringify({ kind: "caught-up", cursor: c }) + "\n");
    }
    if (frame.event.case === "snapshot") {
      const c = cursor ?? { generation: crypto.randomUUID(), seq: frame.revision };
      current = { ...frame.event.value.previews };
      lastCursor = c;
      return encoder.encode(JSON.stringify({ kind: "snapshot", cursor: c, value: current }) + "\n");
    }
    if (frame.event.case === "delta") {
      const c = cursor;
      const from = lastCursor;
      if (!c || !from) return undefined;
      const changes = deltaToPatch(frame.event.value);
      const updated: Record<string, string> = { ...current };
      for (const removed of frame.event.value.removes) delete updated[removed];
      for (const [k, v] of Object.entries(frame.event.value.upserts)) updated[k] = v;
      current = updated;
      lastCursor = c;
      return encoder.encode(
        JSON.stringify({
          kind: "changes",
          from,
          cursor: c,
          changes: changes.length > 0 ? changes : diffTopicValue(current, updated),
        }) + "\n",
      );
    }
    return undefined;
  };

  const stream = new ReadableStream<Uint8Array>({
    start(sink) {
      const encodedFirst = encodeFrame(firstFrame.value);
      if (encodedFirst) sink.enqueue(encodedFirst);
      void (async () => {
        try {
          while (!active.aborted) {
            const next = await iterator.next();
            if (next.done) break;
            const encoded = encodeFrame(next.value);
            if (encoded) sink.enqueue(encoded);
          }
        } catch {
          // Stream cancelled or daemon closed.
        } finally {
          rpc.dispose();
          onClose();
          try {
            sink.close();
          } catch {
            // Stream already closed.
          }
        }
      })();
    },
    cancel() {
      controller.abort();
      rpc.dispose();
      onClose();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store, no-transform",
    },
  });
}

async function handleLocalOwnerTerminalDirectory(
  path: string,
  context: ProtoLocalOwnerContext,
  body: unknown,
): Promise<Response> {
  const client = await connectProtoLocalDaemon(context.stateDirectory);
  if (path === TERMINAL_PREVIEWS_PATH && isSubscriptionRequest(body)) {
    return streamProtoTerminalPreviewsAsNdjsonResponse(
      client.session,
      body,
      () => client.close(),
      context.signal,
    );
  }
  try {
    return await callProtoTerminalDirectoryHttpRoute(client.rpc, path, body, context.signal);
  } finally {
    client.close();
  }
}

async function handleDeviceTerminalDirectory(
  target: unknown,
  path: string,
  body: unknown,
  existingSession: unknown,
): Promise<{ status: number; body: unknown; session: unknown }> {
  const envTarget = target as EnvironmentTarget;
  const provided = isSession(existingSession) ? existingSession : undefined;
  const runOnSession = async (session: Session) => {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const response = await callProtoTerminalDirectoryHttpRoute(
        rpc,
        path,
        body,
        AbortSignal.timeout(20_000),
      );
      const parsedBody: unknown = await response.json().catch(() => ({}));
      return { status: response.status, body: parsedBody };
    } finally {
      rpc.dispose();
    }
  };

  if (!provided) {
    const temporary = await openTestChannel(envTarget, await createDevice());
    try {
      const reply = await runOnSession(temporary.session);
      return { ...reply, session: undefined };
    } finally {
      temporary.session.close();
    }
  }
  const reply = await runOnSession(provided);
  return { ...reply, session: provided };
}

/**
 * Register SIGO-842 TerminalDirectoryService routes (`/api/terminals`, `/api/terminal/rerun`,
 * `/api/terminal/snapshot`, `/api/terminal/previews`, `/api/terminal/stage-screenshot`) onto
 * the shared proto test-helper registry (`docs/agents/proto-test-helpers.md`).
 */
export function registerProtoTerminalDirectoryRoutes(registry: ProtoBackendRegistry): void {
  for (const path of TERMINAL_DIRECTORY_PATHS) {
    registry.registerLocalOwnerRoute(path, (context, body) =>
      handleLocalOwnerTerminalDirectory(path, context, body),
    );
    registry.registerDeviceRequestHandler(path, (target, routePath, body, session) =>
      handleDeviceTerminalDirectory(target, routePath, body, session),
    );
  }

  registry.registerDeviceStreamHandler(
    TERMINAL_PREVIEWS_PATH,
    async (_target, _path, body, existingSession) => {
      if (!isSession(existingSession)) {
        throw new Error("Proto terminal previews stream requires an active Noise NK session.");
      }
      const controller = new AbortController();
      const response = await streamProtoTerminalPreviewsAsNdjsonResponse(
        existingSession,
        body,
        () => {},
        AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
      );
      async function* lines() {
        let pending = "";
        const decode = new TextDecoder();
        const reader = response.body?.getReader();
        try {
          if (!reader) return;
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            pending += decode.decode(chunk.value, { stream: true });
            for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
              yield JSON.parse(pending.slice(0, end)) as unknown;
              pending = pending.slice(end + 1);
            }
          }
        } finally {
          await reader?.cancel();
        }
      }
      return { status: response.status, lines: lines(), close: () => controller.abort() };
    },
  );
}
