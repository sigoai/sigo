import { trustedDevicesSchema } from "@sigo/access/contract";
import { botConversationRejection, type BotApiTransport } from "@sigo/bots/client";
import {
  ENVIRONMENT_STREAM_PATH,
  readEnvironmentStreamEvents,
  type EnvironmentStreamEvent,
} from "@sigo/environment/contract";
import { parseLayoutView, type LayoutView } from "@sigo/layout/client";
import {
  layoutReceiptSchema,
  versionedLayoutSchema,
  type LayoutIntent,
  type VersionedLayout,
} from "@sigo/layout/contract";
import {
  inboxOpenResponseSchema,
  type InboxTarget,
  type PushRegistrationForGateway,
} from "@sigo/notifications/contract";
import { measureTopic } from "@sigo/relay/channel-client";
import type { InboxResume } from "@sigo/terminals/client";
import {
  applyInboxEvent,
  inboxEntryIdentity,
  inboxPreviewSchema,
  inboxReplyResultSchema,
  OPERATION_APPROVAL_PATH,
  operationApprovalSchema,
  type OperationApproval,
  type OperationApprovalDecision,
  readInboxEvents,
  TERMINAL_PREVIEWS_PATH,
  terminalDirectorySchema,
  terminalPreviewsResponseSchema,
  type InboxEntryIdentity,
  type InboxMarkAction,
  type InboxRequest,
  type QuickReplyInput,
  type TerminalInbox,
  type TerminalReference,
} from "@sigo/terminals/contract";

import {
  EnvironmentError,
  InboxConnectionChanged,
  expectOk,
  readJson,
  type EnvironmentConnection,
  type WaitingApproval,
} from "./environment/connection.ts";

export { EnvironmentError };

async function post(
  environment: EnvironmentConnection,
  path: string,
  body: object,
  signal: AbortSignal,
  canSend?: () => boolean,
) {
  const beforeSend =
    canSend &&
    (() => {
      if (!canSend()) throw new InboxConnectionChanged();
    });
  beforeSend?.();
  return expectOk(await environment.post(path, body, signal, beforeSend));
}

/** Environment terminal directory grouped by core. */
export async function listTerminals(environment: EnvironmentConnection, signal: AbortSignal) {
  const reply = await post(environment, "/api/terminals", {}, signal);
  return terminalDirectorySchema.parse(await readJson(reply));
}

/**
 * Subscribe to the unified environment projection stream (`POST /api/environment/stream`, NDJSON):
 * first frame carries a full snapshot with `(generation, revision)`, followed by ordered `delta` / `status` / `heartbeat` events.
 * The verified channel binds the caller and closes when device authorization is revoked.
 */
export async function* subscribeEnvironment(
  environment: EnvironmentConnection,
  signal: AbortSignal,
): AsyncGenerator<EnvironmentStreamEvent> {
  const reply = await post(environment, ENVIRONMENT_STREAM_PATH, {}, signal);
  async function* text() {
    const decoder = new TextDecoder();
    for await (const chunk of reply.chunks()) yield decoder.decode(chunk, { stream: true });
    yield decoder.decode();
  }
  const events = readEnvironmentStreamEvents(text());
  const environmentId = environment.access?.scope.environmentId;
  if (__DEV__ && environmentId) {
    const timing = measureTopic(environmentId, "environment");
    for await (const event of events) {
      if (event.kind === "snapshot") timing.snapshot();
      if (
        (event.kind === "snapshot" && event.localCore.freshness === "fresh") ||
        ((event.kind === "status" || event.kind === "delta") && event.freshness === "fresh")
      )
        timing.live();
      yield event;
    }
  } else yield* events;
}

/** Shared layout and repository projection for a core; stale projections from older Host daemons are discarded (SIGO-201). */
export async function listLayout(
  environment: EnvironmentConnection,
  coreId: string,
  signal: AbortSignal,
): Promise<LayoutView> {
  const reply = await post(environment, "/api/layout", { coreId }, signal);
  return parseLayoutView(await readJson(reply));
}

/** Layout write was dispatched but the HTTP receipt was lost; never auto-replay so terminals are not duplicated. */
export class LayoutEditOutcomeUnknown extends Error {
  constructor() {
    super(
      "The layout change was sent, but the response was lost. Check the Space before trying again.",
    );
  }
}

export interface LayoutEditReceipt {
  readonly snapshot: VersionedLayout;
  readonly obsolete: boolean;
  readonly createdTabId?: string | undefined;
  readonly createdPaneId?: string | undefined;
  readonly focusedPaneId?: string | undefined;
}

/**
 * Send a layout edit intent (e.g. `+ Terminal` in Space detail, decision 0061).
 * Retries only when the server explicitly rejects a stale layout version.
 */
export async function editLayout(
  environment: EnvironmentConnection,
  coreId: string,
  version: number,
  intent: LayoutIntent,
  signal: AbortSignal,
): Promise<LayoutEditReceipt> {
  let expected = version;
  for (let attempt = 0; attempt < 5; attempt++) {
    let dispatched = false;
    let reply;
    try {
      reply = await environment.post(
        "/api/layout/edit",
        { coreId, version: expected, intent },
        signal,
        () => {
          dispatched = true;
        },
      );
    } catch (error) {
      if (!dispatched || signal.aborted) throw error;
      throw new LayoutEditOutcomeUnknown();
    }
    if (reply.status === 409) {
      const current = versionedLayoutSchema.parse(await readJson(reply));
      expected = current.version;
      continue;
    }
    if (reply.status >= 500 && reply.status < 600) {
      await reply.discard();
      throw new LayoutEditOutcomeUnknown();
    }
    const ok = await expectOk(reply);
    return layoutReceiptSchema.parse(await readJson(ok));
  }
  throw new EnvironmentError(409);
}

/**
 * Batch read-only screen text previews for live Space detail thumbnails (decision 0061).
 * Older Companions without `/api/terminal/previews` return 404; treat as an empty preview map.
 */
export async function readTerminalPreviews(
  environment: EnvironmentConnection,
  references: readonly TerminalReference[],
  signal: AbortSignal,
  lines?: number,
): Promise<Record<string, string>> {
  if (references.length === 0) return {};
  try {
    const reply = await post(
      environment,
      TERMINAL_PREVIEWS_PATH,
      { references, ...(lines !== undefined && { lines }) },
      signal,
    );
    return terminalPreviewsResponseSchema.parse(await readJson(reply)).previews;
  } catch (error) {
    if (error instanceof EnvironmentError && error.status === 404) return {};
    throw error;
  }
}

/** Read the latest approval status authenticated by the pending Secure channel. */
export function readApprovalStatus(
  environment: EnvironmentConnection,
  signal: AbortSignal,
  waiting: WaitingApproval,
) {
  signal.throwIfAborted();
  return Promise.resolve(environment.approvalStatus?.(waiting));
}

/** Withdraw the approval owned by the pending Secure channel. */
export async function cancelApproval(
  environment: EnvironmentConnection,
  signal: AbortSignal,
  verificationCode: string,
) {
  await environment.cancelApproval?.(signal, verificationCode);
}

/** Trusted device reads the device list, AccessPolicy, and pending approval requests. */
export async function listDevices(environment: EnvironmentConnection, signal: AbortSignal) {
  const reply = await post(environment, "/api/devices", {}, signal);
  return trustedDevicesSchema.parse(await readJson(reply));
}

/** Trusted device approves or denies a new device (approved only when verification codes match). */
export async function decideApproval(
  environment: EnvironmentConnection,
  deviceId: string,
  decision: "approve" | "deny",
  signal: AbortSignal,
) {
  const reply = await post(environment, `/api/approvals/${decision}`, { deviceId }, signal);
  await reply.discard();
}

/** Subscribe to this computer's Inbox stream: yields the updated full Inbox per frame until the stream ends. */
export async function* subscribeInbox(
  environment: EnvironmentConnection,
  signal: AbortSignal,
  resume?: InboxResume,
): AsyncGenerator<TerminalInbox> {
  const data = resume ? { resume: resume.cursor ? { cursor: resume.cursor } : {} } : {};
  const reply = await post(environment, "/api/inbox/stream", data, signal);
  async function* text() {
    const decoder = new TextDecoder();
    for await (const chunk of reply.chunks()) yield decoder.decode(chunk, { stream: true });
    yield decoder.decode();
  }
  let inbox = resume?.snapshot;
  for await (const event of readInboxEvents(text())) {
    inbox = applyInboxEvent(inbox, event);
    resume?.observe(event, inbox);
    yield inbox;
  }
}

/**
 * Record an Inbox mark (read or snooze 1 hour); marks live on that computer and arrive back via the Inbox stream.
 * Lock-screen actions only have a request identity, so `inboxEntryIdentity` maps it to the entry identity.
 */
export async function markInboxEntry(
  environment: EnvironmentConnection,
  entry: InboxEntryIdentity,
  action: InboxMarkAction,
  signal: AbortSignal,
  canSend?: () => boolean,
) {
  const reply = await post(
    environment,
    "/api/inbox/mark",
    { mark: { action, entry: inboxEntryIdentity(entry) } },
    signal,
    canSend,
  );
  await reply.discard();
}

/** Quick reply screen: checks that the request is still valid and reads the last few terminal lines, or returns expiration details. */
export async function previewInboxRequest(
  environment: EnvironmentConnection,
  request: InboxRequest,
  signal: AbortSignal,
) {
  const reply = await post(environment, "/api/inbox/preview", { request }, signal);
  return inboxPreviewSchema.parse(await readJson(reply));
}

/**
 * Quick reply: after verifying the request is still valid, the computer takes control as this device and sends keys or text.
 * Does not auto-retry when outcome is unknown (disconnect/timeout); caller prompts the user to open the terminal to check.
 */
export async function replyInboxRequest(
  environment: EnvironmentConnection,
  request: InboxRequest,
  input: QuickReplyInput,
  signal: AbortSignal,
  canSend?: () => boolean,
) {
  const reply = await post(environment, "/api/inbox/reply", { request, input }, signal, canSend);
  return inboxReplyResultSchema.parse(await readJson(reply));
}

export async function decideOperationApproval(
  environment: EnvironmentConnection,
  requestId: string,
  decision: OperationApprovalDecision,
  canSend: () => boolean,
): Promise<OperationApproval> {
  const reply = await post(
    environment,
    OPERATION_APPROVAL_PATH,
    { approval: { requestId, decision } },
    AbortSignal.timeout(35_000),
    canSend,
  );
  return operationApprovalSchema.parse(await readJson(reply));
}

export async function openInboxItem(
  environment: EnvironmentConnection,
  target: InboxTarget,
  signal: AbortSignal,
) {
  const reply = await post(environment, "/api/inbox/open", target, signal);
  return inboxOpenResponseSchema.parse(await readJson(reply));
}

export async function registerPush(
  environment: EnvironmentConnection,
  registration: PushRegistrationForGateway,
  signal: AbortSignal,
) {
  const reply = await post(environment, "/api/push/register", registration, signal);
  await reply.discard();
}

/** Adapt Bot requests and streams to the Computer's Secure channel. */
export function createMobileBotTransport(environment: EnvironmentConnection): BotApiTransport {
  async function postBot(path: string, body: object, signal: AbortSignal) {
    try {
      return await post(environment, path, body, signal);
    } catch (error) {
      if (error instanceof EnvironmentError) {
        throw botConversationRejection(path, error.status, error.code) ?? error;
      }
      throw error;
    }
  }

  return {
    async postJson(path, body, signal) {
      const effectiveSignal = signal ?? AbortSignal.timeout(25_000);
      const reply = await postBot(path, body, effectiveSignal);
      return readJson(reply);
    },
    async openStream(path, body, signal) {
      const effectiveSignal = signal ?? new AbortController().signal;
      const reply = await postBot(path, body, effectiveSignal);
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            for await (const chunk of reply.chunks()) {
              controller.enqueue(chunk);
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
        cancel() {
          void reply.discard().catch(() => undefined);
        },
      });
      // React Native's Response constructor does not expose a ReadableStream body.
      const response = new Response(null, {
        status: reply.status,
        headers: { "Content-Type": "application/x-ndjson" },
      });
      return Object.defineProperty(response, "body", { value: stream });
    },
  };
}
