import type { WorkspaceMutationRejection, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { useEffect, useState } from "react";

import type { TaskToastNotice } from "./workspace-tasks-sync-helpers.ts";

function downloadEdits(edits: readonly WorkspaceMutationRejection[]): void {
  const values = edits.map(({ mutationId, payload }) => ({ mutationId, values: payload }));
  const blob = new Blob([JSON.stringify(values, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "sigo-offline-task-edits.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function useOfflineTaskEditRecovery(session: WorkspaceSyncSession | null) {
  const [archive, setArchive] = useState<{
    readonly session: WorkspaceSyncSession;
    readonly edits: readonly WorkspaceMutationRejection[];
  } | null>(null);
  const [dismissed, setDismissed] = useState<{
    session: WorkspaceSyncSession;
    count: number;
  } | null>(null);

  useEffect(() => {
    if (!session?.listArchivedMutations) return;
    let cancelled = false;
    let request = 0;
    function read() {
      const current = ++request;
      void session
        ?.listArchivedMutations?.()
        .then((entries) => {
          if (!cancelled && session && current === request) {
            setArchive({ session, edits: entries.filter(({ type }) => type === "tasks.update") });
          }
        })
        .catch(() => {
          // A closed or unavailable replica can be read on the next session open.
        });
    }
    void session.localReady.then(read);
    const unsubscribe = session.onMutationRejected(read);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [session]);

  const edits = archive?.session === session ? archive.edits : [];
  const canRecover =
    edits.length > 0 && (dismissed?.session !== session || dismissed.count !== edits.length);
  const notice: TaskToastNotice | null = canRecover
    ? {
        id: -1,
        kind: "rejected",
        message:
          edits.length === 1
            ? "An offline Task edit needs review"
            : "Offline Task edits need review",
        detail: "Download the original values to reapply them.",
        undoable: false,
        action: { label: "Download edits", onSelect: () => downloadEdits(edits) },
      }
    : null;
  return {
    notice,
    dismiss: () => {
      if (session) setDismissed({ session, count: edits.length });
    },
  };
}
