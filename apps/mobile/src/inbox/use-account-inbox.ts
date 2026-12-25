import { AccountInboxStore, type AccountComputer } from "@sigo/environment/client";
import { useAccountInbox as useInbox } from "@sigo/environment/headless";
import { InboxResume, MAX_INBOX_SNAPSHOT_BYTES, readOfflineInbox } from "@sigo/terminals/client";
import { useEffect, useState } from "react";

import { refusalMessages } from "../account/computer-screen.tsx";
import { subscribeInbox, syncOfflineInbox } from "../environment-api.ts";
import { AccessRefused, ApprovalPending } from "../environment/join.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { clearStalePresented } from "../push-notifications.ts";
import { mobileOfflineSnapshot } from "../security/offline-snapshot.ts";
import { removeInboxSnapshot } from "../storage/inbox-snapshot-cache.ts";
import type { ComputerInbox } from "./account-inbox-feed.ts";
import { accountInboxesStore } from "./account-inboxes-store.ts";

/** Inputs for notification reconciliation: which computers are connected and which Needs you requests each still holds. */
function pendingRequestsKey(inboxes: readonly ComputerInbox[]) {
  return JSON.stringify(
    inboxes
      .filter(({ connected, inbox }) => connected && inbox)
      .map(({ computer, inbox }) => [
        computer.id,
        inbox?.entries.flatMap(({ request }) => (request ? [request] : [])),
      ]),
  );
}

const APPROVAL_REQUIRED =
  "This computer requires new-device approval. Open it in Computers and follow the instructions to approve on the computer.";

function refusalOf(error: unknown): string | undefined {
  if (error instanceof AccessRefused) return refusalMessages[error.reason];
  if (error instanceof ApprovalPending) return APPROVAL_REQUIRED;
  return undefined;
}

/**
 * One Inbox stream per computer under the account (via Relay), merged on mobile. `computers` comes from the "My computers" query:
 * subscribes when online, stops when offline while keeping last entries, and pauses all streams when `active` is false (backgrounded).
 * Remounted per service by the caller rather than reacting to `service` changes here.
 */
export function useAccountInbox(
  service: URL,
  computers: readonly AccountComputer[] | undefined,
  active: boolean,
  liveIds?: ReadonlySet<string>,
) {
  const [feed] = useState(() => {
    const resumes = new WeakMap<ReturnType<typeof relayConnectionFor>, InboxResume>();
    const snapshots = new Map<string, NonNullable<ReturnType<typeof mobileOfflineSnapshot>>>();
    function snapshot(environmentId: string) {
      const existing = snapshots.get(environmentId);
      if (existing) return existing;
      const storage = mobileOfflineSnapshot(
        relayConnectionFor(service, environmentId).access,
        "inbox",
        MAX_INBOX_SNAPSHOT_BYTES,
      );
      if (storage) snapshots.set(environmentId, storage);
      return storage;
    }
    return new AccountInboxStore(
      async function* (environmentId, signal) {
        const connection = relayConnectionFor(service, environmentId);
        const resume = resumes.get(connection) ?? new InboxResume();
        resumes.set(connection, resume);
        const cache = snapshot(environmentId);
        const display = new AbortController();
        const displaySignal = AbortSignal.any([signal, display.signal]);
        if (cache) void syncOfflineInbox(connection, cache, displaySignal).catch(() => undefined);
        try {
          yield* subscribeInbox(connection, signal, resume);
        } finally {
          display.abort();
        }
      },
      refusalOf,
      undefined,
      {
        async load(environmentId) {
          const storage = snapshot(environmentId);
          if (!storage) return undefined;
          removeInboxSnapshot({ origin: service.origin, environmentId });
          return readOfflineInbox((await storage.read())?.value);
        },
        save: () => undefined,
        remove(environmentId) {
          snapshot(environmentId)?.remove();
          snapshots.delete(environmentId);
        },
      },
    );
  });
  useEffect(() => {
    if (!active) return;
    feed.resume();
    return () => feed.suspend();
  }, [feed, active]);
  // React Query's structural sharing preserves array identity across unchanged refetches, so sync runs only when the computer list actually changes.
  useEffect(() => {
    if (computers) feed.sync(computers, liveIds);
  }, [feed, computers, liveIds]);
  const inboxes = useInbox(feed);
  // A refused Inbox stays closed. The channel owns the approval, so its return to live reopens it.
  useEffect(() => {
    if (!active) return;
    const stops = inboxes
      .filter(({ refused }) => refused === APPROVAL_REQUIRED)
      .map(({ computer: { id } }) =>
        relayConnectionFor(service, id).observeLive(() => feed.retry(id)),
      );
    return () => {
      for (const stop of stops) stop();
    };
  }, [service, feed, inboxes, active]);
  useEffect(() => {
    // Replace the array so Zustand preserves its iterable shape.
    accountInboxesStore.setState(inboxes, true);
    return () => {
      accountInboxesStore.setState([], true);
    };
  }, [inboxes]);
  // Reconcile presented notifications against Inbox on app open: clear requests from Notification Center if the connected computer no longer has them.
  // Re-run only when connected computers or their Needs you requests change, avoiding per-frame decryption.
  const reconcileKey = active ? pendingRequestsKey(inboxes) : undefined;
  useEffect(() => {
    if (reconcileKey === undefined) return;
    void clearStalePresented(service, feed.snapshot()).catch(() => undefined);
  }, [service, feed, reconcileKey]);
  return { feed, inboxes, retry: (environmentId: string) => feed.retry(environmentId) };
}
