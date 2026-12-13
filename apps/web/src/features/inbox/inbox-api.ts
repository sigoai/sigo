import { InboxProjectionStore, type InboxProjection } from "@sigo/environment/client";
import { useInboxProjections } from "@sigo/environment/headless";
import { InboxResume } from "@sigo/terminals/client";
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
  terminalInboxSchema,
  type InboxEntry,
  type InboxMarkAction,
  type InboxRequest,
  type QuickReplyInput,
  type TerminalInbox,
} from "@sigo/terminals/contract";
import { HTTPError } from "ky";

import {
  computerClient,
  type ComputerScope,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { getEnvironmentProjectionStore } from "../environment/environment-projection.ts";
import {
  localProjectionStreams,
  subscribeProjectionStreams,
} from "../environment/local-projection-streams.ts";
import { remoteRefusal } from "../environment/remote-access.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

/** Subscribes to a computer's Inbox stream (NDJSON): includes device proof via Relay, or uses desktop protocol / same-origin `/api` locally. */
async function* followInbox(
  client: EnvironmentClient,
  signal: AbortSignal,
  resume: InboxResume,
): AsyncGenerator<TerminalInbox> {
  const { proof, lease } = await workbenchProof(client, "inbox", signal, { join: true });
  if (client.target.via === "local" && !localProjectionStreams()) {
    yield terminalInboxSchema.parse(
      await lease.api.post("/api/inbox", { json: proof, signal }).json(),
    );
    return;
  }
  const response = await lease.api.post("/api/inbox/stream", {
    json: { ...proof, resume: resume.cursor ? { cursor: resume.cursor } : {} },
    signal,
  });
  if (!response.body) throw new Error("Missing inbox stream.");
  const reader = response.body.pipeThrough(new TextDecoderStream(), { signal: signal }).getReader();
  async function* chunks() {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  let inbox = resume.snapshot;
  for await (const event of readInboxEvents(chunks())) {
    inbox = applyInboxEvent(inbox, event);
    resume.observe(event, inbox);
    yield inbox;
  }
}

export interface InboxState {
  inbox: TerminalInbox | undefined;
  disconnected: boolean;
  connection?: "recovering" | "update-required";
}

const EMPTY_INBOX: InboxState = { inbox: undefined, disconnected: false };
const RELEASE_MS = 2_000;
const stores = new WeakMap<
  ReturnType<typeof getEnvironmentProjectionStore>,
  InboxProjectionStore<TerminalInbox>
>();

function inboxStore(client: EnvironmentClient, host: boolean): InboxProjectionStore<TerminalInbox> {
  const projection = getEnvironmentProjectionStore(client, host);
  const existing = stores.get(projection);
  if (existing) return existing;
  const local = client.target.via === "local";
  const resume = new InboxResume();
  const store = new InboxProjectionStore({
    follow: (signal) => followInbox(client, signal, resume),
    ...(local && {
      snapshotOnly: () => !localProjectionStreams(),
      subscribeMode: subscribeProjectionStreams,
    }),
    refusalOf(error) {
      return (
        remoteRefusal(error) ??
        (error instanceof HTTPError && error.response.status === 403 ? "unauthorized" : undefined)
      );
    },
    graceMs: RELEASE_MS,
  });
  stores.set(projection, store);
  let blocked = false;
  function syncAccess() {
    const status = projection.getSnapshot().status;
    const denied =
      status === "disconnected" || status === "refused" || status === "local_unauthorized";
    if (denied === blocked) return;
    blocked = denied;
    if (denied) store.block();
    else store.unblock();
  }
  projection.view.subscribe(syncAccess);
  syncAccess();
  return store;
}

function inboxState({ inbox, failure }: InboxProjection<TerminalInbox>): InboxState {
  return { inbox, disconnected: failure !== undefined };
}

/** Inbox for a single computer; returns empty when no computer is selected yet. */
export function useComputerInbox(environmentId: string | undefined): InboxState {
  const current = useWorkbench();
  const source = environmentId
    ? inboxStore(computerClient(current, environmentId), current.host)
    : undefined;
  const [inbox] = useInboxProjections([source]);
  return inbox ? inboxState(inbox) : EMPTY_INBOX;
}

/** Sidebar summary across computers in the same order as the input Environment IDs. */
export function useInboxes(
  environmentIds: readonly string[],
  selected?: InboxState,
): readonly InboxState[] {
  const current = useWorkbench();
  const sources = environmentIds.map((environmentId) =>
    selected && environmentId === current.environmentId
      ? undefined
      : inboxStore(computerClient(current, environmentId), current.host),
  );
  return useInboxProjections(sources).map((projection, index) =>
    selected && environmentIds[index] === current.environmentId ? selected : inboxState(projection),
  );
}

/**
 * Last Inbox snapshot per computer without following any stream: the Command palette reads what earlier
 * authorized reads left behind and never starts a request (ADR-0065).
 */
export function useInboxSnapshots(environmentIds: readonly string[]): readonly InboxState[] {
  const current = useWorkbench();
  const sources = environmentIds.map((environmentId) =>
    inboxStore(computerClient(current, environmentId), current.host),
  );
  return useInboxProjections(sources, false).map(inboxState);
}

/**
 * Records an Inbox mark (read, remind in 1 hour, mute, unmute). Marks are stored on the Environment and arrive
 * back through the Inbox stream so all Trusted devices stay consistent; no optimistic local edit, caller surfaces errors.
 */
export async function markInbox(
  current: ComputerScope,
  entry: InboxEntry,
  action: InboxMarkAction,
  signal?: AbortSignal,
) {
  const client = computerClient(current, entry.reference.environmentId);
  const { proof, lease } = await workbenchProof(client, "inbox", signal);
  await lease.api.post("/api/inbox/mark", {
    json: { ...proof, mark: { action, entry: inboxEntryIdentity(entry) } },
    ...(signal && { signal }),
  });
}

/**
 * Quick reply (ADR-0007): the computer checks the request is still current, then takes control as this device and sends
 * the input; a stale request sends nothing and says who handled it. Never retried: an unknown outcome is the caller's to show.
 */
export async function replyToRequest(
  client: EnvironmentClient,
  request: InboxRequest,
  input: QuickReplyInput,
  signal?: AbortSignal,
) {
  const { proof, lease } = await workbenchProof(client, "inbox", signal);
  const reply = await lease.api
    .post("/api/inbox/reply", { json: { ...proof, request, input }, ...(signal && { signal }) })
    .json();
  return inboxReplyResultSchema.parse(reply);
}

/** Checks a request without sending: still current, or stale with who handled it and how. */
export async function previewRequest(
  client: EnvironmentClient,
  request: InboxRequest,
  signal?: AbortSignal,
) {
  const { proof, lease } = await workbenchProof(client, "inbox", signal);
  const preview = await lease.api
    .post("/api/inbox/preview", { json: { ...proof, request }, ...(signal && { signal }) })
    .json();
  return inboxPreviewSchema.parse(preview);
}

export async function decideOperationApproval(
  current: ComputerScope,
  approval: OperationApproval,
  decision: OperationApprovalDecision,
): Promise<OperationApproval> {
  const client = computerClient(current, approval.terminal.environmentId);
  const signal = AbortSignal.timeout(35_000);
  const { proof, lease } = await workbenchProof(client, "operation-approval", signal);
  const action = { requestId: approval.id, decision };
  return operationApprovalSchema.parse(
    await lease.api
      .post(OPERATION_APPROVAL_PATH, {
        json: client.target.via === "local" ? action : { ...proof, approval: action },
        signal,
      })
      .json(),
  );
}
