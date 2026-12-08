import {
  applyInboxEvent,
  inboxEntryIdentity,
  readInboxEvents,
  terminalInboxSchema,
  type InboxEntry,
  type InboxMarkAction,
  type TerminalInbox,
} from "@sigo/terminals/contract";
import { useSyncExternalStore } from "react";

import {
  computerClient,
  environmentKey,
  type ComputerScope,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { isEnvironmentSignedOut } from "../environment/environment-projection.ts";
import {
  localProjectionStreams,
  subscribeProjectionStreams,
} from "../environment/local-projection-streams.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

/** Re-subscribe interval after the stream disconnects. */
const RESUBSCRIBE_MS = 3000;

/** On cold start the Inbox joins a missing session itself (coalesced with the directory join) instead of waiting a resubscribe round; never after sign-out. */
function inboxJoin(client: EnvironmentClient) {
  return { join: !isEnvironmentSignedOut(client) };
}

/** Subscribes to a computer's Inbox stream (NDJSON): includes device proof via Relay, or uses desktop protocol / same-origin `/api` locally. */
async function* inboxEvents(client: EnvironmentClient, signal: AbortSignal) {
  const { proof, lease } = await workbenchProof(client, "inbox", signal, inboxJoin(client));
  const response = await lease.api.post("/api/inbox/stream", {
    json: proof,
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
  yield* readInboxEvents(chunks());
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Continuously follows the Inbox stream: after stream end or failure (core disconnect, session expiry), waits briefly and restarts from a fresh snapshot. */
async function followInbox(
  client: EnvironmentClient,
  signal: AbortSignal,
  update: (inbox: TerminalInbox) => void,
  fail: () => void,
) {
  while (!signal.aborted) {
    let inbox: TerminalInbox | undefined;
    // When multiple workbenches share the local HTTP connection pool, read only the latest snapshot per cycle to yield the connection to Host.
    const snapshotOnly = client.target.via === "local" && !localProjectionStreams();
    const cycle = new AbortController();
    const reading = AbortSignal.any([signal, cycle.signal]);
    const stop =
      client.target.via === "local" ? subscribeProjectionStreams(() => cycle.abort()) : undefined;
    try {
      if (snapshotOnly) {
        const { proof, lease } = await workbenchProof(client, "inbox", reading, inboxJoin(client));
        inbox = terminalInboxSchema.parse(
          await lease.api.post("/api/inbox", { json: proof, signal: reading }).json(),
        );
        update(inbox);
      } else {
        for await (const event of inboxEvents(client, reading)) {
          inbox = applyInboxEvent(inbox, event);
          update(inbox);
        }
      }
    } catch {
      // When connection conditions change, the next cycle automatically switches to the new subscription mode.
    } finally {
      stop?.();
    }
    if (signal.aborted) return;
    if (cycle.signal.aborted) continue;
    if (!snapshotOnly || !inbox) fail();
    await pause(RESUBSCRIBE_MS, signal);
  }
}

export interface InboxState {
  inbox: TerminalInbox | undefined;
  /** Most recent subscription disconnected and is reconnecting; existing Inbox stays visible until a new snapshot arrives. */
  disconnected: boolean;
}

// One Inbox subscription per computer, shared across the sidebar summary, tab bar status dots, and Cmd+K:
// starts streaming when the first consumer mounts, and delays teardown briefly after the last consumer unmounts
// so re-renders that swap the subscription callback do not drop and reconnect the stream.
const EMPTY_INBOX: InboxState = { inbox: undefined, disconnected: false };
/** Delay before stopping this computer's stream after the last consumer unmounts. */
const RELEASE_MS = 2_000;

interface InboxStore {
  state: InboxState;
  listeners: Set<() => void>;
  controller: AbortController | undefined;
  release: ReturnType<typeof setTimeout> | undefined;
}

const stores = new Map<string, InboxStore>();

function inboxStore(client: EnvironmentClient): InboxStore {
  const key = environmentKey(client.target);
  let store = stores.get(key);
  if (!store) {
    store = { state: EMPTY_INBOX, listeners: new Set(), controller: undefined, release: undefined };
    stores.set(key, store);
  }
  return store;
}

function setInboxState(store: InboxStore, next: (current: InboxState) => InboxState) {
  store.state = next(store.state);
  for (const listener of store.listeners) listener();
}

function subscribeInbox(client: EnvironmentClient, listener: () => void) {
  const store = inboxStore(client);
  store.listeners.add(listener);
  clearTimeout(store.release);
  store.release = undefined;
  if (!store.controller) {
    const controller = new AbortController();
    store.controller = controller;
    void followInbox(
      client,
      controller.signal,
      (inbox) => {
        if (!controller.signal.aborted)
          setInboxState(store, () => ({ inbox, disconnected: false }));
      },
      () => {
        if (!controller.signal.aborted)
          setInboxState(store, (current) => ({ ...current, disconnected: true }));
      },
    );
  }
  return () => {
    store.listeners.delete(listener);
    if (store.listeners.size || !store.controller) return;
    clearTimeout(store.release);
    store.release = setTimeout(() => {
      if (store.listeners.size) return;
      store.controller?.abort();
      store.controller = undefined;
      store.release = undefined;
      store.state = EMPTY_INBOX;
    }, RELEASE_MS);
  };
}

/** Inbox for a single computer; returns empty when no computer is selected yet. */
export function useComputerInbox(environmentId: string | undefined): InboxState {
  const current = useWorkbench();
  const client = environmentId ? computerClient(current, environmentId) : undefined;
  return useSyncExternalStore(
    (listener) => (client ? subscribeInbox(client, listener) : () => undefined),
    () => (client ? inboxStore(client).state : EMPTY_INBOX),
  );
}

// Snapshots across multiple computers: returns the same array reference when no computer's state changed so
// useSyncExternalStore avoids unnecessary re-renders. Cached per computer set since sidebar and Cmd+K may subscribe to different sets.
const snapshots = new Map<string, readonly InboxState[]>();

function inboxSnapshot(clients: readonly EnvironmentClient[]): readonly InboxState[] {
  const key = clients.map(({ target }) => environmentKey(target)).join("\n");
  const states = clients.map((client) => inboxStore(client).state);
  const last = snapshots.get(key);
  if (last && last.every((state, index) => state === states[index])) return last;
  snapshots.set(key, states);
  return states;
}

/** Sidebar summary across computers: Inbox state for each computer in the same order as the input Environment IDs. */
export function useInboxes(environmentIds: readonly string[]): readonly InboxState[] {
  const current = useWorkbench();
  const clients = environmentIds.map((environmentId) => computerClient(current, environmentId));
  return useSyncExternalStore(
    (listener) => {
      const stops = clients.map((client) => subscribeInbox(client, listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    () => inboxSnapshot(clients),
  );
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
