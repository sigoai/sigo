import { spaceRestoreUntil, type Space } from "@sigo/spaces/contract";
import { spaceErrorCode, useDeleteSpace, type SpacesApi } from "@sigo/spaces/headless";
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

// Delete Space confirmation (board DeskBoardGeneral state `delete`, decision 0074, ADR-0043). Deleting is reversible for
// 7 days, so there is no type-the-name step; the dialog names the restore deadline instead.

const FAILURES: Record<string, string> = {
  VERSION_CONFLICT: "This Space was changed somewhere else. Check it and try again.",
  ENTITLEMENT_REQUIRED: "Deleting Spaces needs a subscription on this Service.",
  OWNER_ONLY: "Only the Space Owner can delete this Space.",
  NOT_FOUND: "This Space no longer exists.",
};

/** Restore deadline as the board writes it, for example `Dec 16`. */
export function restoreDeadlineLabel(restoreUntil: number): string {
  return new Date(restoreUntil).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function DeleteSpaceDialog({
  api,
  space,
  onDeleted,
  children,
}: {
  api: SpacesApi;
  space: Space;
  /** Runs after the server deleted the Space, to move the view off it. */
  onDeleted: () => void;
  /** The `Delete Space…` button that opens the dialog. */
  children: ReactElement;
}) {
  const remove = useDeleteSpace(api);
  // The deadline is fixed when the dialog opens, so the copy does not change while it is read.
  const [restoreUntil, setRestoreUntil] = useState<number | undefined>(undefined);
  const code = remove.isError ? spaceErrorCode(remove.error) : undefined;
  const failure = remove.isError
    ? ((code && FAILURES[code]) ?? "Could not delete the Space. Try again.")
    : undefined;
  return (
    <AlertDialog
      open={restoreUntil !== undefined}
      onOpenChange={(open) => {
        if (open) {
          setRestoreUntil(spaceRestoreUntil(Date.now()));
          return;
        }
        setRestoreUntil(undefined);
        remove.reset();
      }}
    >
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent className="bg-surface-card sm:max-w-105">
        <AlertDialogHeader className="gap-3">
          <AlertDialogTitle>Delete {space.name}?</AlertDialogTitle>
          <AlertDialogDescription className="flex flex-col gap-3">
            <span>
              {space.memberCount > 1
                ? `${space.name} disappears for all ${space.memberCount} members right away.`
                : `${space.name} disappears right away.`}
            </span>
            <span>
              You can restore it from Recently deleted in the Space switcher until{" "}
              {restoreDeadlineLabel(restoreUntil ?? spaceRestoreUntil(space.updatedAt))}. After
              that, its Tasks, comments, and published evidence are permanently deleted.
            </span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {failure && (
          <Alert variant="destructive">
            <AlertDescription>{failure}</AlertDescription>
          </Alert>
        )}
        {/* Board DeskBoardGeneral: compact capsule buttons at the end of the row, not the default full-width pair. */}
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
              remove.mutate({ id: space.id, version: space.version }, { onSuccess: onDeleted })
            }
          >
            Delete Space
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
