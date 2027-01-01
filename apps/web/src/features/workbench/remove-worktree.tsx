import { WorktreeRemovalRefusal, WorktreeService } from "@sigo/daemon-protocol";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { toast } from "../../ui/index.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import type { PlacedSpace } from "../environment/use-computer-places.ts";
import { CloseDialog } from "./close-dialog.tsx";
import type { CoreLayout } from "./core-layout.ts";

export function RemoveWorktree({
  client,
  space,
  layout,
  onClose,
}: {
  client: EnvironmentClient;
  space: PlacedSpace;
  layout: CoreLayout;
  onClose: () => void;
}) {
  const { coreId, spaceId } = space;
  const [busy, setBusy] = useState(false);
  const check = useQuery({
    queryKey: queryKeys.environment(
      environmentKey(client.target),
      "check-worktree",
      coreId,
      spaceId,
    ),
    queryFn: ({ signal }) =>
      client.connectedRpc.unary(
        WorktreeService.method.removeWorktree,
        { coreId, spaceId, checkOnly: true },
        { signal },
      ),
    retry: false,
    gcTime: 0,
  });
  const state = check.data;
  const removable = state?.path && state.refusal === WorktreeRemovalRefusal.UNSPECIFIED;
  function remove() {
    if (!state || !removable || busy) return;
    const { version } = layout.store.getState().layout;
    setBusy(true);
    void client.connectedRpc
      .unary(WorktreeService.method.removeWorktree, {
        coreId,
        spaceId,
        checkOnly: false,
        discardChanges: state.changedFiles > 0,
        expectedPath: state.path,
      })
      .then(
        async ({ removed }) => {
          if (!removed) {
            toast.error("The worktree changed. Check the folder before removing it again.");
            return;
          }
          try {
            await layout.endSpace(spaceId, version);
            toast.success(`Removed ${space.name}.`);
          } catch {
            toast.error("The worktree is gone. Close the remaining tabs in its Space.");
          }
        },
        () => {
          toast.error("Could not confirm removal. Check the worktree before trying again.");
        },
      )
      .finally(onClose);
  }
  if (!state || !removable) {
    return (
      <CloseDialog
        title="Remove worktree"
        action="Remove worktree"
        disabled
        question={
          check.isPending
            ? "Checking the worktree…"
            : "The computer cannot remove this worktree. Check the folder and try again."
        }
        onAnswer={onClose}
      />
    );
  }
  const changes = state.changedFiles > 0 ? `, ${state.changedFiles} uncommitted files` : "";
  const programs = space.terminals.length ? ` and ${space.terminals.length} terminals` : "";
  const branch = state.branch ? ` The branch ${state.branch} stays.` : "";
  return (
    <CloseDialog
      title={`Remove ${space.name}?`}
      action="Remove worktree"
      question={`This deletes ${state.path}${changes}${programs}.${branch}`}
      busy={busy}
      onAnswer={(yes) => (yes ? remove() : onClose())}
    />
  );
}
