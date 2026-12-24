import { environmentTopic, type EnvironmentSnapshotEvent } from "@sigo/environment/client";
import { environmentStreamEventSchema } from "@sigo/environment/contract";
import { layoutsTopic, parseLayoutViews, type LayoutView } from "@sigo/layout/client";
import { measureTopic, TopicReader } from "@sigo/relay/channel-client";
import {
  decideProtoOperationApproval,
  followOfflineInbox,
  markProtoInbox,
  previewProtoInbox,
  replyProtoInbox,
  streamProtoInboxDisplay,
  streamProtoInboxEvents,
  terminalPreviewsTopic,
  type InboxResume,
} from "@sigo/terminals/client";
import {
  applyInboxEvent,
  inboxEntryIdentity,
  terminalPreviewsResponseSchema,
  type ExtendedInboxMarkAction,
  type InboxEntryIdentity,
  type InboxRequest,
  type OperationApproval,
  type OperationApprovalDecision,
  type QuickReplySend,
  type TerminalInbox,
  type TerminalReference,
} from "@sigo/terminals/contract";

import {
  EnvironmentError,
  InboxConnectionChanged,
  type EnvironmentConnection,
  type WaitingApproval,
} from "./environment/connection.ts";

export { EnvironmentError };

/** Client for an Inbox write that must not leave once its initiating connection changed. */
function inboxWriteRpc(environment: EnvironmentConnection, canSend: (() => boolean) | undefined) {
  if (!canSend) return environment.rpc;
  const beforeSend = () => {
    if (!canSend()) throw new InboxConnectionChanged();
  };
  beforeSend();
  return environment.guardedRpc(beforeSend);
}

/**
 * Subscribe to the unified Environment projection. Every event is the whole projection; the channel
 * manager applies `delta` and `status` events. The verified channel closes when device
 * authorization is revoked.
 */
export async function* subscribeEnvironment(
  environment: EnvironmentConnection,
  signal: AbortSignal,
  reader = new TopicReader<EnvironmentSnapshotEvent>(),
  cachedSeed?: NonNullable<typeof reader.seed>,
): AsyncGenerator<EnvironmentSnapshotEvent> {
  const updates = reader.readStates(
    environment.topic(environmentTopic, signal, reader.seed ?? cachedSeed),
    (value) => {
      const event = environmentStreamEventSchema.parse(value);
      if (event.kind !== "snapshot") throw new Error("Invalid Environment topic publication.");
      return event;
    },
    signal,
    true,
  );
  async function* withIncarnation() {
    for await (const event of updates) {
      if (!reader.cursor) throw new Error("Invalid Environment topic publication.");
      yield { ...event, incarnation: reader.cursor.generation };
    }
  }
  const events = withIncarnation();
  const environmentId = environment.access?.scope.environmentId;
  if (__DEV__ && environmentId) {
    const timing = measureTopic(environmentId, "environment");
    for await (const event of events) {
      timing.snapshot();
      if (event.localCore.freshness === "fresh") timing.live();
      yield event;
    }
  } else yield* events;
}

export function subscribeLayouts(
  environment: EnvironmentConnection,
  coreIds: readonly string[],
  reader: TopicReader<Record<string, LayoutView>>,
  signal: AbortSignal,
  cachedSeed?: NonNullable<typeof reader.seed>,
) {
  return reader.readStates(
    environment.topic(layoutsTopic(coreIds), signal, reader.seed ?? cachedSeed),
    parseLayoutViews,
    signal,
  );
}

export function subscribeTerminalPreviews(
  environment: EnvironmentConnection,
  references: readonly TerminalReference[],
  lines: number,
  reader: TopicReader<Record<string, string>>,
  signal: AbortSignal,
) {
  return reader.readStates(
    environment.topic(
      terminalPreviewsTopic({ references: [...references], lines }),
      signal,
      reader.seed,
    ),
    (value) => terminalPreviewsResponseSchema.parse({ previews: value }).previews,
    signal,
  );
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

/** Subscribe to this computer's Inbox stream: yields the updated full Inbox per frame until the stream ends. */
export async function* subscribeInbox(
  { rpc }: Pick<EnvironmentConnection, "rpc">,
  signal: AbortSignal,
  resume?: InboxResume,
): AsyncGenerator<TerminalInbox> {
  let inbox = resume?.snapshot;
  const events = streamProtoInboxEvents(rpc, signal, {
    enableResume: resume !== undefined,
    ...(resume?.cursor && { resumeCursor: resume.cursor }),
  });
  for await (const event of events) {
    inbox = applyInboxEvent(inbox, event);
    resume?.observe(event, inbox);
    yield inbox;
  }
}

export function syncOfflineInbox(
  { rpc }: Pick<EnvironmentConnection, "rpc">,
  cache: Parameters<typeof followOfflineInbox>[0],
  signal: AbortSignal,
) {
  return followOfflineInbox(
    cache,
    (cursor) => streamProtoInboxDisplay(rpc, cursor, signal),
    signal,
  );
}

/**
 * Record an Inbox mark (read or snooze 1 hour); marks live on that computer and arrive back via the Inbox stream.
 * Lock-screen actions only have a request identity, so `inboxEntryIdentity` maps it to the entry identity.
 */
export async function markInboxEntry(
  environment: EnvironmentConnection,
  entry: InboxEntryIdentity,
  action: ExtendedInboxMarkAction,
  signal: AbortSignal,
  canSend?: () => boolean,
): Promise<void> {
  await markProtoInbox(
    inboxWriteRpc(environment, canSend),
    inboxEntryIdentity(entry),
    action,
    signal,
  );
}

/** Quick reply screen: checks that the request is still valid and reads the last few terminal lines, or returns expiration details. */
export function previewInboxRequest(
  { rpc }: Pick<EnvironmentConnection, "rpc">,
  request: InboxRequest,
  signal: AbortSignal,
) {
  return previewProtoInbox(rpc, request, signal);
}

/**
 * Quick reply: after verifying the request is still valid, the computer takes control as this device and sends keys or text.
 * Does not auto-retry when outcome is unknown (disconnect/timeout); caller prompts the user to open the terminal to check.
 */
export async function replyInboxRequest(
  environment: EnvironmentConnection,
  request: InboxRequest,
  input: QuickReplySend,
  signal: AbortSignal,
  canSend?: () => boolean,
  /** Names the question that was on screen (`promptIdentity`). */
  question?: string,
) {
  return replyProtoInbox(inboxWriteRpc(environment, canSend), request, input, signal, question);
}

export async function decideOperationApproval(
  environment: EnvironmentConnection,
  requestId: string,
  decision: OperationApprovalDecision,
  canSend: () => boolean,
): Promise<OperationApproval> {
  return decideProtoOperationApproval(
    inboxWriteRpc(environment, canSend),
    requestId,
    decision,
    AbortSignal.timeout(35_000),
  );
}
