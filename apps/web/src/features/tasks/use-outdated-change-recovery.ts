import {
  isOutdatedWorkspaceChange,
  type WorkspaceMutationRejection,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/client";
import { useEffect, useState } from "react";

import { refusedTaskComment } from "./refused-task-comments.ts";
import type { TaskToastNotice } from "./workspace-tasks-sync-helpers.ts";

async function copyChanges(changes: readonly WorkspaceMutationRejection[]): Promise<boolean> {
  const values = changes.map(({ type, payload }) => ({ type, values: payload }));
  try {
    await navigator.clipboard.writeText(JSON.stringify(values, null, 2));
    return true;
  } catch {
    // The browser refused clipboard access; the notice stays open for another try.
    return false;
  }
}

/** Offers the content of queued changes that an older version of Sigo made and never synced. */
export function useOutdatedChangeRecovery(session: WorkspaceSyncSession | null) {
  const [archive, setArchive] = useState<{
    readonly session: WorkspaceSyncSession;
    readonly edits: readonly WorkspaceMutationRejection[];
  } | null>(null);
  const [dismissed, setDismissed] = useState<{
    session: WorkspaceSyncSession;
    count: number;
  } | null>(null);

  const [copied, setCopied] = useState<readonly WorkspaceMutationRejection[] | null>(null);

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
            // The text of a comment goes back to its field instead.
            const edits = entries.filter(
              (entry) => isOutdatedWorkspaceChange(entry) && !refusedTaskComment(entry),
            );
            setArchive({ session, edits });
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
            ? "A change was not synced"
            : `${String(edits.length)} changes were not synced`,
        detail:
          edits.length === 1
            ? "It was made with an older version of Sigo. Copy it to make it again."
            : "They were made with an older version of Sigo. Copy them to make them again.",
        undoable: false,
        action: {
          label: copied === edits ? "Copied" : "Copy",
          onSelect: () => {
            void copyChanges(edits).then((done) => {
              if (done) setCopied(edits);
            });
          },
        },
      }
    : null;
  return {
    notice,
    dismiss: () => {
      if (session) setDismissed({ session, count: edits.length });
    },
  };
}
