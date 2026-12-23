import type {
  Workspace,
  WorkspaceMember,
  WorkspaceOwnershipTransfer,
} from "@sigo/workspaces/contract";
import {
  useCancelWorkspaceTransfer,
  useCreateWorkspaceTransfer,
  useWorkspaceMembers,
  useWorkspaceTransfer,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useState, type KeyboardEvent } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../ui/index.ts";
import { workspaceFailureMessage } from "./workspace-copy.ts";
import {
  initialTransferTargetId,
  orderTransferCandidates,
  transferCandidateSubtitle,
} from "./workspace-transfer.ts";

// Sender ownership transfer dialog and waiting status card (board DeskWorkspaceTransfer states `send` & `Waiting for …`).

const MODAL_CONTENT_CLASS = "gap-3.5 bg-surface-card p-5 sm:max-w-105";
const STATUS_CONTENT_CLASS = "gap-2.5 bg-surface-card px-4 py-3.5 sm:max-w-90";

export function WaitingForTransferCard({
  workspaceName,
  transfer,
  canceling,
  error,
  onCancel,
}: {
  readonly workspaceName: string;
  readonly transfer: WorkspaceOwnershipTransfer;
  readonly canceling: boolean;
  readonly error?: string | undefined;
  readonly onCancel: () => void;
}) {
  return (
    <section
      role="status"
      aria-label={`Waiting for ${transfer.toName}`}
      className="ring-hairline flex flex-col gap-2.5 rounded-panel bg-surface-card px-4 py-3.5 ring-line-hair"
    >
      <div className="flex flex-col gap-1">
        <span className="text-body font-semibold text-fg">Waiting for {transfer.toName}</span>
        <span className="text-label text-fg-muted">
          You asked {transfer.toName} to take over {workspaceName}. Nothing changes until they
          accept.
        </span>
      </div>
      {error && (
        <p role="alert" className="m-0 text-label text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="small"
          variant="secondary"
          loading={canceling}
          className="h-6.5 rounded-capsule bg-fill-strong px-3 text-label font-medium text-fg"
          onClick={onCancel}
        >
          Cancel request
        </Button>
      </div>
    </section>
  );
}

/**
 * Recipient picker + waiting dialog for initiating a Workspace ownership transfer (`DeskWorkspaceTransfer` send / waiting).
 */
export function TransferOwnershipDialog({
  api,
  workspace,
  members: providedMembers,
  initialTargetAccountId,
  open,
  onOpenChange,
}: {
  readonly api: WorkspacesApi;
  readonly workspace: Workspace;
  /** Existing member list when already loaded (e.g. from Members settings); fetched on demand otherwise. */
  readonly members?: readonly WorkspaceMember[] | undefined;
  /** Member pre-selected when opened from a Member row's `Make Owner…` action. */
  readonly initialTargetAccountId?: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const membersQuery = useWorkspaceMembers(api, workspace.id, {
    enabled: open && providedMembers === undefined,
  });
  const transferQuery = useWorkspaceTransfer(api, workspace.id, { enabled: open });
  const createTransfer = useCreateWorkspaceTransfer(api);
  const cancelTransfer = useCancelWorkspaceTransfer(api);

  const members = providedMembers ?? membersQuery.data ?? [];
  const candidates = orderTransferCandidates(members);
  const eligible = candidates.filter((member) => member.role === "member");
  const [chosenId, setChosenId] = useState<string | undefined>(initialTargetAccountId);
  const selectedId =
    chosenId && eligible.some((member) => member.accountId === chosenId)
      ? chosenId
      : initialTransferTargetId(candidates, initialTargetAccountId);
  const selected = eligible.find((member) => member.accountId === selectedId);
  const pendingTransfer = transferQuery.data ?? null;
  const now = Math.max(membersQuery.dataUpdatedAt, transferQuery.dataUpdatedAt, 1);

  const createFailure = createTransfer.isError
    ? workspaceFailureMessage(createTransfer.error, "transfer")
    : undefined;
  const cancelFailure = cancelTransfer.isError
    ? workspaceFailureMessage(cancelTransfer.error, "transfer")
    : undefined;

  function moveSelection(delta: 1 | -1) {
    if (eligible.length === 0) return;
    const index = eligible.findIndex((member) => member.accountId === selectedId);
    const nextIndex = index === -1 ? 0 : (index + delta + eligible.length) % eligible.length;
    const next = eligible[nextIndex];
    if (next) setChosenId(next.accountId);
  }

  function handleRadioKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      moveSelection(1);
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      moveSelection(-1);
    }
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      createTransfer.reset();
      cancelTransfer.reset();
      setChosenId(initialTargetAccountId);
    }
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        data-slot="workspace-transfer-send-dialog"
        showCloseButton={false}
        className={pendingTransfer ? STATUS_CONTENT_CLASS : MODAL_CONTENT_CLASS}
      >
        {pendingTransfer ? (
          <>
            <DialogHeader className="gap-1">
              <DialogTitle className="text-body font-semibold">
                Waiting for {pendingTransfer.toName}
              </DialogTitle>
              <DialogDescription className="text-label text-fg-muted">
                You asked {pendingTransfer.toName} to take over {workspace.name}. Nothing changes
                until they accept.
              </DialogDescription>
            </DialogHeader>
            {cancelFailure && (
              <Alert variant="destructive">
                <AlertDescription>{cancelFailure}</AlertDescription>
              </Alert>
            )}
            <DialogFooter className="mt-0.5 flex-row justify-end gap-2 [&>button]:flex-none">
              <Button
                type="button"
                size="small"
                variant="secondary"
                loading={cancelTransfer.isPending}
                className="h-7 rounded-capsule bg-fill-strong px-3 text-label font-medium text-fg"
                onClick={() =>
                  cancelTransfer.mutate(
                    { id: workspace.id },
                    { onSuccess: () => handleOpenChange(false) },
                  )
                }
              >
                Cancel request
              </Button>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={cancelTransfer.isPending}
                className="h-7 rounded-capsule bg-fill-regular px-3 text-label font-medium text-fg"
                onClick={() => handleOpenChange(false)}
              >
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className="gap-1.5">
              <DialogTitle>Transfer {workspace.name}</DialogTitle>
              <DialogDescription className="text-body text-fg-muted">
                Pick the member who becomes its Owner. {workspace.name} will run on their plan, and
                you stay on as a Member.
              </DialogDescription>
            </DialogHeader>

            {membersQuery.isPending && providedMembers === undefined ? (
              <p role="status" className="m-0 text-label text-fg-subtle">
                Loading members…
              </p>
            ) : candidates.length === 0 ? (
              <p
                role="status"
                className="m-0 rounded-card bg-fill-regular p-3.5 text-label text-fg-muted"
              >
                Invite a Member to {workspace.name} before transferring ownership.
              </p>
            ) : (
              <div
                role="radiogroup"
                aria-label="New Owner"
                onKeyDown={handleRadioKeyDown}
                className="overflow-hidden rounded-card bg-fill-regular"
              >
                {candidates.map((member) => {
                  const disabled = member.role !== "member";
                  const checked = !disabled && member.accountId === selectedId;
                  const subtitle = transferCandidateSubtitle(member, now);
                  return (
                    <div
                      key={member.accountId}
                      role="radio"
                      aria-checked={checked}
                      aria-disabled={disabled || undefined}
                      tabIndex={checked ? 0 : -1}
                      onClick={() => {
                        if (!disabled) setChosenId(member.accountId);
                      }}
                      onKeyDown={(event) => {
                        if ((event.key === " " || event.key === "Enter") && !disabled) {
                          event.preventDefault();
                          setChosenId(member.accountId);
                        }
                      }}
                      className={cn(
                        "flex min-h-13 items-center gap-3 px-3.5 outline-none not-first:border-t not-first:border-line-hair focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset",
                        disabled
                          ? "cursor-not-allowed opacity-55"
                          : "cursor-pointer hover:bg-fill-hover",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "grid size-4 flex-none place-items-center rounded-capsule",
                          checked ? "bg-accent" : "ring-1.5 ring-line-well ring-inset",
                        )}
                      >
                        {checked && <span className="size-1.5 rounded-capsule bg-fg-on-accent" />}
                      </span>
                      <span
                        aria-hidden="true"
                        className="grid size-7 flex-none place-items-center rounded-capsule bg-fill-strong text-label font-semibold text-fg"
                      >
                        {member.name.slice(0, 1).toLocaleUpperCase()}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-px">
                        <span className="truncate text-body font-medium text-fg">
                          {member.name}
                        </span>
                        <span className="truncate text-label text-fg-muted">{subtitle}</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {selected && (
              <p className="m-0 text-label text-fg-muted">
                {selected.name} gets a request. Nothing changes until they accept, and nothing in
                the Workspace moves.
              </p>
            )}

            {createFailure && (
              <Alert variant="destructive">
                <AlertDescription>{createFailure}</AlertDescription>
              </Alert>
            )}

            <DialogFooter className="mt-0.5 flex-row justify-end gap-2 [&>button]:flex-none">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={createTransfer.isPending}
                className="h-7.5 rounded-capsule bg-fill-strong px-3.5 text-body font-medium text-fg"
                onClick={() => handleOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="small"
                variant="primary"
                disabled={!selected || createTransfer.isPending}
                loading={createTransfer.isPending}
                className="h-7.5 rounded-capsule px-3.5 text-body font-semibold"
                onClick={() => {
                  if (!selected) return;
                  createTransfer.mutate({ id: workspace.id, toAccountId: selected.accountId });
                }}
              >
                Send request
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
