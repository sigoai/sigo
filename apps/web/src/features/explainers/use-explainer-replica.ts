import {
  explainerCollection,
  explainerFollowUpInboxCollection,
  explainerPublicRequestCollection,
  openExplainerSyncSession,
  retainExplainerBodies,
} from "@sigo/explainers/client";
import type {
  ExplainerFollowUpInboxItem,
  ExplainerPublicRequest,
  ExplainerSummary,
} from "@sigo/explainers/contract";
import type { SyncStatus } from "@sigo/sync-client";
import { useEffect, useEffectEvent, useState } from "react";

import { createAccountTokenProvider } from "../account/account-credential.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { logSyncProtocolError } from "../environment/sync-protocol-log.ts";
import { canUseWebLease, webAccess, withWebSnapshotLock } from "../security/access-scopes.ts";
import { probeExplainerAvailability, type useExplainerAccess } from "./explainer-availability.ts";

type Access = ReturnType<typeof useExplainerAccess>;

interface ReplicaState {
  lease: Access["lease"];
  accountId: string;
  rows: readonly ExplainerSummary[];
  publicRequests: readonly ExplainerPublicRequest[];
  followUpInbox: readonly ExplainerFollowUpInboxItem[];
  status: SyncStatus;
  loaded: boolean;
}

export function useExplainerReplica(access: Access) {
  const { enabled, lease, origin, accountId } = access;
  const desktopHost = useDesktopHost();
  const [state, setState] = useState<ReplicaState>();
  const checkAccess = useEffectEvent(async () => {
    if (!access.transport) return false;
    const available = await probeExplainerAvailability(access.transport);
    if (available === false) void access.retry();
    return available;
  });

  useEffect(() => {
    if (!enabled || !origin || !lease || !accountId || !canUseWebLease(lease)) return;
    const readToken = createAccountTokenProvider(new URL(origin), desktopHost);
    let cancelled = false;
    const session = openExplainerSyncSession({
      serviceOrigin: origin,
      accountId,
      getToken: async () => {
        if (cancelled || !canUseWebLease(lease)) throw new Error("Explainer access ended");
        return readToken();
      },
      checkAccess: () => (cancelled ? Promise.resolve(undefined) : checkAccess()),
      onProtocolError: (error) => logSyncProtocolError("Explainers", error),
      onAccessRevoked: () => {
        if (!cancelled) void checkAccess();
      },
    });
    const collection = session.getCollection(explainerCollection);
    const publicRequests = session.getCollection(explainerPublicRequestCollection);
    const followUpInbox = session.getCollection(explainerFollowUpInboxCollection);
    let activeIds: ReadonlySet<string> | undefined;
    const publishState = () => {
      if (cancelled || !canUseWebLease(lease)) return;
      const status = session.getStatus();
      const rows = collection.list();
      if (status === "synced") {
        const next = new Set(rows.filter(({ deletedAt }) => deletedAt == null).map(({ id }) => id));
        if (
          !activeIds ||
          next.size !== activeIds.size ||
          [...next].some((id) => !activeIds?.has(id))
        ) {
          activeIds = next;
          void withWebSnapshotLock(origin, async () => {
            if (!cancelled && canUseWebLease(lease) && activeIds === next) {
              await retainExplainerBodies({ origin, accountId }, next);
            }
          }).catch(() => undefined);
        }
      }
      setState({
        lease,
        accountId,
        rows,
        publicRequests: publicRequests.list(),
        followUpInbox: followUpInbox
          .list()
          .toSorted(
            (a, b) => b.updatedAt - a.updatedAt || b.followUpId.localeCompare(a.followUpId),
          ),
        status,
        loaded: session.getScopeKey() !== "" || status === "synced",
      });
    };
    const untrack = webAccess.track(lease, () => {
      cancelled = true;
      session.close();
      setState(undefined);
    });
    const unsubscribe = session.subscribe(publishState);
    const unsubscribeCollection = collection.subscribe(publishState);
    const unsubscribeRequests = publicRequests.subscribe(publishState);
    const unsubscribeFollowUpInbox = followUpInbox.subscribe(publishState);
    void session.localReady.then(publishState).catch(publishState);
    void session.ready.then(publishState).catch(publishState);

    return () => {
      cancelled = true;
      untrack();
      unsubscribe();
      unsubscribeCollection();
      unsubscribeRequests();
      unsubscribeFollowUpInbox();
      session.close();
    };
  }, [accountId, desktopHost, enabled, lease, origin]);

  return enabled && state?.lease === lease && state?.accountId === accountId ? state : undefined;
}
