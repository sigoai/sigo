import {
  EnvironmentUpdateRequired,
  InboxProjectionStore,
  type InboxProjection,
} from "@sigo/environment/client";
import { useInboxProjections } from "@sigo/environment/headless";
import { topicBody } from "@sigo/relay/channel-client";
import {
  MAX_INBOX_SNAPSHOT_BYTES,
  followOfflineInbox,
  readOfflineInbox,
} from "@sigo/terminals/client";
import {
  inboxEntryIdentity,
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  inboxPreviewSchema,
  inboxReplyResultSchema,
  OPERATION_APPROVAL_PATH,
  operationApprovalSchema,
  type OperationApproval,
  type OperationApprovalDecision,
  type ExtendedInboxMarkAction,
  type InboxEntry,
  type InboxRequest,
  type QuickReplyInput,
  type TerminalInbox,
} from "@sigo/terminals/contract";
import { HTTPError } from "ky";

import { pageOrigin } from "../account/page-location.ts";
import { readDesktopBridge } from "../desktop/desktop-workbench.ts";
import { LocalOwnerRequired } from "../environment/channel-port.ts";
import { DAEMON_PROTOCOL } from "../environment/daemon-protocol.ts";
import {
  computerClient,
  ensureLocalProtocolReady,
  type ComputerScope,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { getEnvironmentProjectionStore } from "../environment/environment-projection.ts";
import { RemoteAccessRefused, remoteRefusal } from "../environment/remote-access.ts";
import { webOfflineSnapshot } from "../security/offline-snapshot.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

/** The Worker commits a whole Inbox and cursor before publishing it to consumers. */
async function* followInbox(
  client: EnvironmentClient,
  signal: AbortSignal,
): AsyncGenerator<TerminalInbox> {
  if (DAEMON_PROTOCOL === "proto" && client.target.via === "local" && !readDesktopBridge()) {
    await ensureLocalProtocolReady(signal);
    const { createProtoLoopbackInboxCarrier, openProtoInboxStream, ProtoInboxUnauthorizedError } =
      await import("@sigo/terminals/proto-inbox");
    try {
      yield* openProtoInboxStream(
        (active) => createProtoLoopbackInboxCarrier(new URL(pageOrigin()), active, true),
        signal,
        { early: true },
      );
    } catch (error) {
      if (error instanceof ProtoInboxUnauthorizedError) throw new LocalOwnerRequired();
      throw error;
    }
    return;
  }
  const channel = await client.channel();
  signal.throwIfAborted();
  let next: TerminalInbox | undefined;
  let failure: Error | undefined;
  let wake: (() => void) | undefined;
  let live = false;
  const resume = () => wake?.();
  const stop = channel.followInbox((inbox, access) => {
    if (access.failure === "revoked") failure = new RemoteAccessRefused("device_revoked");
    else if (access.status === "update-required")
      failure = new EnvironmentUpdateRequired("update_daemon");
    else if (live && (!inbox.live || access.status === "offline"))
      failure = new Error("Inbox disconnected.");
    if (inbox.live && inbox.value) {
      live = true;
      next = inbox.value;
    }
    resume();
  });
  signal.addEventListener("abort", resume, { once: true });
  try {
    while (!signal.aborted) {
      if (failure) throw failure;
      if (next) {
        const snapshot = next;
        next = undefined;
        yield snapshot;
      } else
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
    }
  } finally {
    stop();
    signal.removeEventListener("abort", resume);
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
  let snapshot = webOfflineSnapshot(client.access, "inbox", MAX_INBOX_SNAPSHOT_BYTES);
  const store = new InboxProjectionStore({
    async *follow(signal) {
      const display = new AbortController();
      const displaySignal = AbortSignal.any([signal, display.signal]);
      snapshot ??= webOfflineSnapshot(client.access, "inbox", MAX_INBOX_SNAPSHOT_BYTES);
      if (snapshot) {
        void followOfflineInbox(
          snapshot,
          async function* (request) {
            const response = await client.api.post(INBOX_DISPLAY_SUBSCRIPTION_PATH, {
              json: request,
              signal: displaySignal,
              timeout: false,
            });
            if (!response.body) throw new Error("Missing Inbox display stream.");
            yield* topicBody(response.body);
          },
          displaySignal,
        ).catch(() => undefined);
      }
      try {
        yield* followInbox(client, signal);
      } finally {
        display.abort();
      }
    },
    refusalOf(error) {
      return (
        (error instanceof EnvironmentUpdateRequired ? "update-required" : remoteRefusal(error)) ??
        (error instanceof LocalOwnerRequired ? "unauthorized" : undefined) ??
        (error instanceof HTTPError && error.response.status === 403 ? "unauthorized" : undefined)
      );
    },
    graceMs: RELEASE_MS,
  });
  stores.set(projection, store);
  void snapshot?.read().then((saved) => {
    const cached = readOfflineInbox(saved?.value);
    if (cached && !client.access?.signal.aborted) store.hydrate(cached);
  });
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

function inboxState({
  inbox,
  failure,
  refused,
  connected,
}: InboxProjection<TerminalInbox>): InboxState {
  return {
    inbox,
    disconnected: failure !== undefined || refused === "update-required",
    ...(refused === "update-required" && { connection: "update-required" }),
    ...(inbox && !connected && { connection: "recovering" }),
  };
}

/** Inbox for a single computer; returns empty when no computer is selected yet. */
export function useComputerInbox(environmentId: string | undefined, active = true): InboxState {
  const current = useWorkbench();
  const source = environmentId
    ? inboxStore(computerClient(current, environmentId), current.host)
    : undefined;
  const [inbox] = useInboxProjections([source], active);
  return inbox ? inboxState(inbox) : EMPTY_INBOX;
}

/** Sidebar summary across computers in the same order as the input Environment IDs. */
export function useInboxes(
  environmentIds: readonly string[],
  foreground?: string,
): readonly InboxState[] {
  const current = useWorkbench();
  const sources = environmentIds.map((environmentId) =>
    inboxStore(computerClient(current, environmentId), current.host),
  );
  const retained = useInboxProjections(
    sources.map((source, index) =>
      !foreground || environmentIds[index] === foreground ? source : undefined,
    ),
  );
  const snapshots = useInboxProjections(sources, false);
  return snapshots.map((snapshot, index) =>
    inboxState(
      !foreground || environmentIds[index] === foreground
        ? (retained[index] ?? snapshot)
        : snapshot,
    ),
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
  action: ExtendedInboxMarkAction,
  signal?: AbortSignal,
) {
  const client = computerClient(current, entry.reference.environmentId);
  if (DAEMON_PROTOCOL === "proto" && client.target.via === "local" && !readDesktopBridge()) {
    await ensureLocalProtocolReady(signal);
    const { createProtoLoopbackInboxCarrier, requestProtoInboxMark } =
      await import("@sigo/terminals/proto-inbox");
    await requestProtoInboxMark(
      (active) => createProtoLoopbackInboxCarrier(new URL(pageOrigin()), active, false),
      inboxEntryIdentity(entry),
      action,
      signal,
    );
    return;
  }
  await client.api.post("/api/inbox/mark", {
    json: { mark: { action, entry: inboxEntryIdentity(entry) } },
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
  const reply = await client.api
    .post("/api/inbox/reply", { json: { request, input }, ...(signal && { signal }) })
    .json();
  return inboxReplyResultSchema.parse(reply);
}

/** Checks a request without sending: still current, or stale with who handled it and how. */
export async function previewRequest(
  client: EnvironmentClient,
  request: InboxRequest,
  signal?: AbortSignal,
) {
  const preview = await client.api
    .post("/api/inbox/preview", { json: { request }, ...(signal && { signal }) })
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
  const action = { requestId: approval.id, decision };
  return operationApprovalSchema.parse(
    await client.api
      .post(OPERATION_APPROVAL_PATH, {
        json: client.target.via === "local" ? action : { approval: action },
        signal,
      })
      .json(),
  );
}
