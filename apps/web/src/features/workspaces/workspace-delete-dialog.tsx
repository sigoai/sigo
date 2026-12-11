import { workspaceRestoreUntil, type Workspace } from "@sigo/workspaces/contract";
import { useDeleteWorkspace, type WorkspacesApi } from "@sigo/workspaces/headless";
import { useState, type ReactElement } from "react";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
} from "../../ui/index.ts";
import { workspaceFailureMessage } from "./workspace-copy.ts";

// Delete Workspace confirmation (board DeskWorkspaceGeneral state `delete`, decision 0074, ADR-0045). Deleting is reversible for
// 7 days, so there is no type-the-name step; the dialog names the restore deadline instead.

/** Restore deadline as the board writes it, for example `Dec 16`. */
export function restoreDeadlineLabel(restoreUntil: number): string {
  return new Date(restoreUntil).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function DeleteWorkspaceDialog({
  api,
  workspace,
  onDeleted,
  children,
}: {
  api: WorkspacesApi;
  workspace: Workspace;
  /** Runs after the server deleted the Workspace, to move the view off it. */
  onDeleted: () => void;
  /** The `Delete Workspace…` button that opens the dialog. */
  children: ReactElement;
}) {
  const remove = useDeleteWorkspace(api);
  // The deadline is fixed when the dialog opens, so the copy does not change while it is read.
  const [restoreUntil, setRestoreUntil] = useState<number | undefined>(undefined);
  const failure = remove.isError ? workspaceFailureMessage(remove.error, "delete") : undefined;
  return (
    <AlertDialog
      open={restoreUntil !== undefined}
      onOpenChange={(open) => {
        if (open) {
          setRestoreUntil(workspaceRestoreUntil(Date.now()));
          return;
        }
        setRestoreUntil(undefined);
        remove.reset();
      }}
    >
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent className="bg-surface-card sm:max-w-105">
        <AlertDialogHeader className="gap-3">
          <AlertDialogTitle>Delete {workspace.name}?</AlertDialogTitle>
          <AlertDialogDescription className="flex flex-col gap-3">
            <span>
              {workspace.memberCount > 1
                ? `${workspace.name} disappears for all ${workspace.memberCount} members right away.`
                : `${workspace.name} disappears right away.`}
            </span>
            <span>
              You can restore it from Recently deleted in the Workspace switcher until{" "}
              {restoreDeadlineLabel(restoreUntil ?? workspaceRestoreUntil(workspace.updatedAt))}.
              After that, its Tasks, comments, and published evidence are permanently deleted.
            </span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failure && (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
        {/* Board DeskWorkspaceGeneral: compact capsule buttons at the end of the row, not the default full-width pair. */}
        <AlertDialogFooter className="mt-1 [&>button]:h-7 [&>button]:flex-none [&>button]:px-3 [&>button]:text-label [&>button]:leading-none">
          <AlertDialogCancel disabled={remove.isPending} className="bg-fill-strong font-medium">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="font-semibold"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(
                { id: workspace.id, version: workspace.version },
                { onSuccess: onDeleted },
              )
            }
          >
            Delete Workspace
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
