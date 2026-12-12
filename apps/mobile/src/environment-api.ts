import {
  approvalStatusSchema,
  trustedDevicesSchema,
  type ProofPurpose,
} from "@sigo/access/contract";
import type { BotApiTransport } from "@sigo/bots/client";
import {
  ENVIRONMENT_STREAM_PATH,
  readEnvironmentStreamEvents,
  type EnvironmentStreamEvent,
} from "@sigo/environment/contract";
import { parseLayoutView, type LayoutView } from "@sigo/layout/client";
import {
  inboxOpenResponseSchema,
  type InboxTarget,
  type PushRegistrationForGateway,
} from "@sigo/notifications/contract";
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
  terminalDirectorySchema,
  type InboxEntryIdentity,
  type InboxMarkAction,
  type InboxRequest,
  type QuickReplyInput,
  type TerminalInbox,
} from "@sigo/terminals/contract";

import {
  EnvironmentError,
  InboxConnectionChanged,
  expectOk,
  readJson,
  type EnvironmentConnection,
  type SessionLease,
} from "./environment/connection.ts";
import { proveDevice } from "./environment/join.ts";

export { EnvironmentError };

async function post(
  environment: EnvironmentConnection,
  path: string,
  body: object,
  signal: AbortSignal,
  beforeSend?: () => void,
) {
  return expectOk(await environment.post(path, body, signal, beforeSend));
}

/**
 * Request with proof of key possession. Joins the environment and retries once if there is no AccessSession
 * (first open, cold start, or expired session). Challenge and proof share the same session lease so
 * concurrent joins elsewhere cannot invalidate the challenge's bound session.
 */
async function postWithDevice(
  environment: EnvironmentConnection,
  path: string,
  purpose: ProofPurpose,
  body: object,
  signal: AbortSignal,
  canSend?: () => boolean,
) {
  function checkConnection() {
    if (canSend?.() === false) throw new InboxConnectionChanged();
  }
  checkConnection();
  const device = await environment.device();
  if (!device) throw new EnvironmentError(401);
  async function attempt(lease: SessionLease) {
    if (!device) throw new EnvironmentError(401);
    checkConnection();
    const proof = await proveDevice(lease.post, device, purpose, signal);
    checkConnection();
    return expectOk(
      await lease.post(path, { ...body, ...proof }, signal, canSend && checkConnection),
    );
  }
  const first = environment.lease();
  try {
    return await attempt(first);
  } catch (error) {
    if (!(error instanceof EnvironmentError) || error.status !== 401) throw error;
  }
  checkConnection();
  await environment.join(signal, first);
  return attempt(environment.lease());
}

/** Environment terminal directory grouped by core. */
export async function listTerminals(environment: EnvironmentConnection, signal: AbortSignal) {
  const reply = await postWithDevice(environment, "/api/terminals", "directory", {}, signal);
  return terminalDirectorySchema.parse(await readJson(reply));
}

/**
 * Subscribe to the unified environment projection stream (`POST /api/environment/stream`, NDJSON):
 * first frame carries a full snapshot with `(generation, revision)`, followed by ordered `delta` / `status` / `heartbeat` events.
 * Reuses the Access `directory` proof; server closes the stream or returns 401/403 when device authorization is revoked.
 */
export async function* subscribeEnvironment(
  environment: EnvironmentConnection,
  signal: AbortSignal,
): AsyncGenerator<EnvironmentStreamEvent> {
  const reply = await postWithDevice(environment, ENVIRONMENT_STREAM_PATH, "directory", {}, signal);
  async function* text() {
    const decoder = new TextDecoder();
    for await (const chunk of reply.chunks()) yield decoder.decode(chunk, { stream: true });
    yield decoder.decode();
  }
  yield* readEnvironmentStreamEvents(text());
}

/** Shared layout and repository projection for a core; stale projections from older Host daemons are discarded (SIGO-201). */
export async function listLayout(
  environment: EnvironmentConnection,
  coreId: string,
  signal: AbortSignal,
): Promise<LayoutView> {
  const reply = await postWithDevice(environment, "/api/layout", "layout-read", { coreId }, signal);
  return parseLayoutView(await readJson(reply));
}

/** Pending device polls status using the token from `/api/grant` (not an AccessSession yet, so no proof is attached). */
export async function readApprovalStatus(environment: EnvironmentConnection, signal: AbortSignal) {
  const reply = await post(environment, "/api/approval", {}, signal);
  return approvalStatusSchema.parse(await readJson(reply));
}

/** "Cancel" on the waiting screen: asks the environment to withdraw the pending approval request for this token. */
export async function cancelApproval(environment: EnvironmentConnection, signal: AbortSignal) {
  await (await post(environment, "/api/logout", {}, signal)).discard();
}

/** Trusted device reads the device list, AccessPolicy, and pending approval requests. */
export async function listDevices(environment: EnvironmentConnection, signal: AbortSignal) {
  const reply = await postWithDevice(environment, "/api/devices", "devices", {}, signal);
  return trustedDevicesSchema.parse(await readJson(reply));
}

/** Trusted device approves or denies a new device (approved only when verification codes match). */
export async function decideApproval(
  environment: EnvironmentConnection,
  deviceId: string,
  decision: "approve" | "deny",
  signal: AbortSignal,
) {
  const device = await environment.device();
  if (!device) throw new EnvironmentError(401);
  let lease = environment.lease();
  const prove = () => proveDevice(lease.post, device, decision, signal);
  const proof = await prove().catch(async (error: unknown) => {
    if (!(error instanceof EnvironmentError) || error.status !== 401) throw error;
    // Renew a rejected challenge first. The decision itself is sent once.
    await environment.join(signal, lease);
    lease = environment.lease();
    return prove();
  });
  const reply = await expectOk(
    await lease.post(`/api/approvals/${decision}`, { deviceId, ...proof }, signal),
  );
  await reply.discard();
}

/** Subscribe to this computer's Inbox stream: yields the updated full Inbox per frame until the stream ends. */
export async function* subscribeInbox(
  environment: EnvironmentConnection,
  signal: AbortSignal,
  resume?: InboxResume,
): AsyncGenerator<TerminalInbox> {
  const data = resume ? { resume: resume.cursor ? { cursor: resume.cursor } : {} } : {};
  const reply = await postWithDevice(environment, "/api/inbox/stream", "inbox", data, signal);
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
  const reply = await postWithDevice(
    environment,
    "/api/inbox/mark",
    "inbox",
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
  const reply = await postWithDevice(
    environment,
    "/api/inbox/preview",
    "inbox",
    { request },
    signal,
  );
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
  const reply = await postWithDevice(
    environment,
    "/api/inbox/reply",
    "inbox",
    { request, input },
    signal,
    canSend,
  );
  return inboxReplyResultSchema.parse(await readJson(reply));
}

export async function decideOperationApproval(
  environment: EnvironmentConnection,
  requestId: string,
  decision: OperationApprovalDecision,
  canSend: () => boolean,
): Promise<OperationApproval> {
  const reply = await postWithDevice(
    environment,
    OPERATION_APPROVAL_PATH,
    "operation-approval",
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
  const reply = await postWithDevice(environment, "/api/inbox/open", "inbox", target, signal);
  return inboxOpenResponseSchema.parse(await readJson(reply));
}

export async function registerPush(
  environment: EnvironmentConnection,
  registration: PushRegistrationForGateway,
  signal: AbortSignal,
) {
  const reply = await postWithDevice(
    environment,
    "/api/push/register",
    "push-register",
    registration,
    signal,
  );
  await reply.discard();
}

/**
 * Create a `@sigo/bots/client` transport backed by mobile's E2E encrypted Relay connection.
 * Uses the `bots` DPoP proof purpose with automatic 401 session re-join via `postWithDevice`.
 */
export function createMobileBotTransport(environment: EnvironmentConnection): BotApiTransport {
  return {
    async postJson(path, body, signal) {
      const effectiveSignal = signal ?? AbortSignal.timeout(25_000);
      const reply = await postWithDevice(environment, path, "bots", body, effectiveSignal);
      return readJson(reply);
    },
    async openStream(path, body, signal) {
      const effectiveSignal = signal ?? new AbortController().signal;
      const reply = await postWithDevice(environment, path, "bots", body, effectiveSignal);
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
