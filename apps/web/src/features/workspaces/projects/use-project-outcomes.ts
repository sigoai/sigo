import { SyncMutationNotQueuedError, SyncUpgradeRequiredError } from "@sigo/sync-client";
import { mutateOutcomeOptimistically } from "@sigo/workspaces/client";
import {
  MARK_MET_MUTATION,
  REOPEN_OUTCOME_MUTATION,
  type ProjectOutcome,
} from "@sigo/workspaces/contract";
import { useState } from "react";

import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";

type Command = Parameters<typeof mutateOutcomeOptimistically>[1];

export function useProjectOutcomes(
  outcomes: readonly ProjectOutcome[],
  focusOutcome?: (id: string) => void,
) {
  const { canMutate, session, showInfoToast, currentAccountId, recordWorkspaceUndo } =
    useWorkspaceTasksSession();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const noteId = canMutate
    ? Array.from(drafts.keys()).findLast((id) =>
        outcomes.some((row) => row.id === id && row.metAt === null),
      )
    : undefined;
  const note = outcomes.find((row) => row.id === noteId);

  function removeDraft(id: string) {
    setDrafts((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }

  function send(command: Command, onQueued?: () => void) {
    if (!canMutate) return;
    const handle = mutateOutcomeOptimistically(session, command, onQueued);
    if (!handle) {
      showInfoToast("The outcomes changed. Choose the position again.");
      return;
    }
    if (!onQueued) {
      void handle.confirmed.catch((reason: unknown) => {
        if (reason instanceof SyncMutationNotQueuedError) {
          showInfoToast("Sigo could not save this outcome on this device. Try again.");
        } else if (reason instanceof SyncUpgradeRequiredError) {
          showInfoToast("Update Sigo before changing this outcome.");
        }
      });
    }
    return handle;
  }

  function mark(
    input: Pick<ProjectOutcome, "projectId" | "id">,
    type: typeof MARK_MET_MUTATION | typeof REOPEN_OUTCOME_MUTATION,
  ) {
    if (!currentAccountId) return;
    const markMet = () => {
      send({ type: MARK_MET_MUTATION, input, accountId: currentAccountId });
      removeDraft(input.id);
    };
    if (type === MARK_MET_MUTATION) return markMet();
    const handle = send({ type, input });
    if (!handle) return;
    setDrafts((current) => new Map(current).set(input.id, ""));
    recordWorkspaceUndo(handle.mutationId, "Outcome opened again", () => {
      markMet();
      focusOutcome?.(input.id);
    });
  }

  return {
    send,
    mark,
    note,
    noteDraft: {
      value: (noteId && drafts.get(noteId)) ?? "",
      change: (value: string) => {
        if (noteId) setDrafts((current) => new Map(current).set(noteId, value));
      },
    },
    dismissNote: () => {
      if (noteId) removeDraft(noteId);
    },
  };
}
