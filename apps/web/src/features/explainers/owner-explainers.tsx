import type { ExplainerSummary } from "@sigo/explainers/contract";
import { createContext, use, useState, type ReactNode } from "react";

import { useExplainerAccess } from "./explainer-availability.ts";
import { useExplainerReplica } from "./use-explainer-replica.ts";

type Access = ReturnType<typeof useExplainerAccess>;
type Replica = ReturnType<typeof useExplainerReplica>;

interface OwnerExplainers {
  access: Access;
  replica: Replica;
  unread: ReadonlyMap<string, number>;
  ready: readonly ExplainerSummary[];
  dismiss(item: ExplainerSummary): void;
  read(id: string, version: number): void;
}

const Context = createContext<OwnerExplainers | null>(null);
const emptyUnread: ReadonlyMap<string, number> = new Map();

export function useOwnerExplainers() {
  return use(Context);
}

export function OwnerExplainersProvider({ children }: { children: ReactNode }) {
  const access = useExplainerAccess();
  const replica = useExplainerReplica(access);
  const [scope, setScope] = useState({ lease: access.lease, account: access.accountId });
  const [rows, setRows] = useState<NonNullable<Replica>["rows"]>();
  const [unread, setUnread] = useState(emptyUnread);
  const [dismissed, setDismissed] = useState(emptyUnread);
  const sameScope = scope.lease === access.lease && scope.account === access.accountId;

  if (!sameScope || !access.enabled) {
    if (!sameScope) setScope({ lease: access.lease, account: access.accountId });
    if (rows) setRows(undefined);
    if (unread.size) setUnread(emptyUnread);
    if (dismissed.size) setDismissed(emptyUnread);
  } else if (replica?.status === "synced" && replica.rows !== rows) {
    setRows(replica.rows);
    if (rows) {
      const previous = new Map(rows.map(({ id, version }) => [id, version]));
      const current = new Map<string, number>();
      for (const { id, version, deletedAt, publicationTerminal } of replica.rows) {
        if (deletedAt != null || !publicationTerminal) continue;
        if ((previous.get(id) ?? 0) < version || unread.get(id) === version)
          current.set(id, version);
      }
      setUnread(current);
      if (dismissed.size) {
        setDismissed(
          new Map([...dismissed].filter(([id, version]) => current.get(id) === version)),
        );
      }
    }
  }

  const currentUnread = sameScope && access.enabled ? unread : emptyUnread;
  const ready = (replica?.rows ?? []).filter(
    ({ id, version, deletedAt }) =>
      deletedAt == null && currentUnread.get(id) === version && dismissed.get(id) !== version,
  );
  return (
    <Context
      value={{
        access,
        replica,
        unread: currentUnread,
        ready,
        dismiss: ({ id, version }) => setDismissed((current) => new Map(current).set(id, version)),
        read: (id, version) =>
          setUnread((current) => {
            if (current.get(id) !== version) return current;
            const next = new Map(current);
            next.delete(id);
            return next;
          }),
      }}
    >
      {children}
    </Context>
  );
}
