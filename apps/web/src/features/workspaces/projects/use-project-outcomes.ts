import { mutateOutcomeOptimistically } from "@sigo/workspaces/client";
import {
  MARK_MET_MUTATION,
  REOPEN_OUTCOME_MUTATION,
  type ProjectOutcome,
} from "@sigo/workspaces/contract";
import { useState } from "react";

import { useWorkspaceTasksSession } from "../../tasks/workspace-tasks-sync-context.tsx";

type Command = Parameters<typeof mutateOutcomeOptimistically>[1];

export function useProjectOutcomes(outcomes: readonly ProjectOutcome[]) {
  const { canMutate, session, showInfoToast, currentAccountId, recordWorkspaceUndo } =
    useWorkspaceTasksSession();
  const [noteId, setNoteId] = useState<string | null>(null);
  const note = canMutate
    ? outcomes.find((row) => row.id === noteId && row.metAt === null)
    : undefined;

  function send(command: Command) {
    if (!canMutate) return;
    const handle = mutateOutcomeOptimistically(session, command);
    if (!handle) {
      showInfoToast("The outcomes changed. Choose the position again.");
      return;
    }
    void handle.confirmed.catch(() => undefined);
    return handle;
  }

  function mark(
    input: Pick<ProjectOutcome, "projectId" | "id">,
    type: typeof MARK_MET_MUTATION | typeof REOPEN_OUTCOME_MUTATION,
  ) {
    if (!currentAccountId) return;
    const markMet = () => {
      send({ type: MARK_MET_MUTATION, input, accountId: currentAccountId });
      setNoteId((current) => (current === input.id ? null : current));
    };
    if (type === MARK_MET_MUTATION) return markMet();
    const handle = send({ type, input });
    if (!handle) return;
    setNoteId(input.id);
    recordWorkspaceUndo(handle.mutationId, "Outcome opened again", markMet);
  }

  return { send, mark, note, dismissNote: () => setNoteId(null) };
}
