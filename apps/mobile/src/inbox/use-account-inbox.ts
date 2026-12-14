import { AccountInboxStore, type AccountComputer } from "@sigo/environment/client";
import { useAccountInbox as useInbox } from "@sigo/environment/headless";
import { InboxResume } from "@sigo/terminals/client";
import { useEffect, useState } from "react";

import { refusalMessages } from "../account/computer-screen.tsx";
import { subscribeInbox } from "../environment-api.ts";
import { AccessRefused, ApprovalPending } from "../environment/join.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { clearStalePresented } from "../push-notifications.ts";
import { createMobileInboxSnapshotCache } from "../security/access-scopes.ts";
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

function refusalOf(error: unknown): string | undefined {
  if (error instanceof AccessRefused) return refusalMessages[error.reason];
  if (error instanceof ApprovalPending)
    return "This computer requires new-device approval. Open it in Spaces and follow the instructions to approve on the computer.";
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
    return new AccountInboxStore(
      (environmentId, signal) => {
        const connection = relayConnectionFor(service, environmentId);
        const resume = resumes.get(connection) ?? new InboxResume();
        resumes.set(connection, resume);
        return subscribeInbox(connection, signal, resume);
      },
      refusalOf,
      undefined,
      createMobileInboxSnapshotCache(service.origin),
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
