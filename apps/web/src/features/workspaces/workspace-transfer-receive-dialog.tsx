import {
  WORKSPACE_ERROR_CODES,
  type Workspace,
  type WorkspaceInboxOwnershipTransferItem,
  type TransferAcceptedNotification,
  type TransferDeclinedNotification,
} from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  useAcceptWorkspaceTransfer,
  useDeclineWorkspaceTransfer,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useState } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  toast,
} from "../../ui/index.ts";
import {
  isStaleTransferError,
  transferPlanLimitBody,
  transferResponseError,
} from "./workspace-transfer.ts";

// Recipient acceptance dialog and sender outcome status dialog for Workspace ownership transfers (board DeskWorkspaceTransfer).

const RECEIVE_CONTENT_CLASS = "gap-3.5 bg-surface-card p-5 sm:max-w-100";
const STATUS_CONTENT_CLASS = "gap-2.5 bg-surface-card px-4 py-3.5 sm:max-w-90";

async function runTransferAccept(options: {
  readonly accept: () => Promise<{ readonly workspace: Workspace }>;
  readonly onAccepted: (workspace: Workspace) => void;
  readonly onLimitReached: () => void;
  readonly onStale: () => void;
}): Promise<void> {
  try {
    const { workspace } = await options.accept();
    toast.success(`You’re now the Owner of ${workspace.name}`);
    options.onAccepted(workspace);
  } catch (error) {
    if (workspaceErrorCode(error) === WORKSPACE_ERROR_CODES.limitReached) {
      options.onLimitReached();
      options.onStale();
    } else if (isStaleTransferError(error)) {
      options.onStale();
    }
  }
}

async function runTransferDecline(options: {
  readonly decline: () => Promise<unknown>;
  readonly onDeclined: () => void;
  readonly onStale: () => void;
}): Promise<void> {
  try {
    await options.decline();
    options.onDeclined();
  } catch (error) {
    if (isStaleTransferError(error)) options.onStale();
  }
}

/**
 * Recipient acceptance dialog opened from an Inbox `Needs you` transfer item (`DeskWorkspaceTransfer` receive / plan-limit).
 */
export function ReceiveTransferDialog({
  api,
  item,
  open,
  onOpenChange,
  onAccepted,
  onUpgrade,
  onStale,
}: {
  readonly api: WorkspacesApi;
  readonly item: WorkspaceInboxOwnershipTransferItem;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onAccepted: (workspace: Workspace) => void;
  readonly onUpgrade: () => void;
  readonly onStale: () => void;
}) {
  const acceptTransfer = useAcceptWorkspaceTransfer(api);
  const declineTransfer = useDeclineWorkspaceTransfer(api);
  const [limitHit, setLimitHit] = useState(false);
  const planBlocked = !item.canOwn || limitHit;
  const busy = acceptTransfer.isPending || declineTransfer.isPending;

  const failure =
    !planBlocked && acceptTransfer.isError
      ? transferResponseError(acceptTransfer.error, "accept")
      : declineTransfer.isError
        ? transferResponseError(declineTransfer.error, "decline")
        : undefined;

  function handleOpenChange(next: boolean) {
    if (!next) {
      acceptTransfer.reset();
      declineTransfer.reset();
      setLimitHit(false);
    }
    onOpenChange(next);
  }

  function handleAccept() {
    void runTransferAccept({
      accept: () => acceptTransfer.mutateAsync({ id: item.workspace.id, transferId: item.id }),
      onAccepted: (workspace) => {
        handleOpenChange(false);
        onAccepted(workspace);
      },
      onLimitReached: () => setLimitHit(true),
      onStale,
    });
  }

  function handleDecline() {
    void runTransferDecline({
      decline: () => declineTransfer.mutateAsync({ id: item.workspace.id, transferId: item.id }),
      onDeclined: () => handleOpenChange(false),
      onStale,
    });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        data-slot="workspace-transfer-receive-dialog"
        showCloseButton={false}
        className={planBlocked ? STATUS_CONTENT_CLASS : RECEIVE_CONTENT_CLASS}
      >
        {planBlocked ? (
          <>
            <DialogHeader className="gap-1">
              <DialogTitle className="text-body font-semibold">
                {item.workspace.name} doesn’t fit your plan
              </DialogTitle>
              <DialogDescription className="text-label text-fg-muted">
                {transferPlanLimitBody(item.ownedWorkspaceCount)}
              </DialogDescription>
            </DialogHeader>
            {failure && (
              <Alert variant="destructive">
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            )}
            <DialogFooter className="mt-0.5 flex-row justify-end gap-2 [&>button]:flex-none">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={busy}
                loading={declineTransfer.isPending}
                className="h-6.5 rounded-capsule bg-fill-strong px-3 text-label font-medium text-fg"
                onClick={handleDecline}
              >
                Decline
              </Button>
              <Button
                type="button"
                size="small"
                variant="primary"
                disabled={busy}
                className="h-6.5 rounded-capsule px-3 text-label font-semibold"
                onClick={() => {
                  handleOpenChange(false);
                  onUpgrade();
                }}
              >
                Upgrade to accept
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader className="gap-1.5">
              <DialogTitle>Become the Owner of {item.workspace.name}?</DialogTitle>
              <DialogDescription className="text-body text-fg-muted">
                {item.fromName} wants to make you the Owner. {item.workspace.name} will run on your
                plan, and {item.fromName} stays on as a Member.
              </DialogDescription>
            </DialogHeader>

            <ul className="m-0 list-none overflow-hidden rounded-card bg-fill-regular p-0">
              <li className="flex min-h-9 items-center gap-3 px-3.5 text-body">
                <span className="flex-1 text-fg-muted">Workspaces you own</span>
                <span className="font-medium text-fg tabular-nums">
                  {item.ownedWorkspaceCount} → {item.ownedWorkspaceCount + 1}
                </span>
              </li>
            </ul>

            <p className="m-0 text-label text-fg-muted">
              Fits your plan: on Free, you can own 1 Workspace. Workspaces you own have no limit on
              Pro.
            </p>

            {failure && (
              <Alert variant="destructive">
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            )}

            <DialogFooter className="mt-0.5 flex-row justify-end gap-2 [&>button]:flex-none">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={busy}
                loading={declineTransfer.isPending}
                className="h-7.5 rounded-capsule bg-fill-strong px-3.5 text-body font-medium text-fg"
                onClick={handleDecline}
              >
                Decline
              </Button>
              <Button
                type="button"
                size="small"
                variant="primary"
                disabled={busy}
                loading={acceptTransfer.isPending}
                className="h-7.5 rounded-capsule px-3.5 text-body font-semibold"
                onClick={handleAccept}
              >
                Accept
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Sender follow-up status dialog opened from an Inbox `Done` transfer outcome notification (`DeskWorkspaceTransfer` followUps).
 */
export function TransferOutcomeDialog({
  notification,
  open,
  onOpenChange,
}: {
  readonly notification: TransferAcceptedNotification | TransferDeclinedNotification;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const accepted = notification.kind === "transfer_accepted";
  const title = accepted
    ? `${notification.actorName} is now the Owner of ${notification.workspace.name}`
    : `${notification.actorName} declined`;
  const body = accepted
    ? `${notification.workspace.name} runs on ${notification.actorName}’s plan. You’re a Member and keep your access.`
    : `You’re still the Owner of ${notification.workspace.name}. You can ask another member any time.`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-slot="workspace-transfer-outcome-dialog"
        showCloseButton={false}
        className={STATUS_CONTENT_CLASS}
      >
        <DialogHeader className="gap-1">
          <DialogTitle className="text-body font-semibold">{title}</DialogTitle>
          <DialogDescription className="text-label text-fg-muted">{body}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-0.5 flex-row justify-end [&>button]:flex-none">
          <Button
            type="button"
            size="small"
            variant="secondary"
            className="h-6.5 rounded-capsule bg-fill-strong px-3 text-label font-medium text-fg"
            onClick={() => onOpenChange(false)}
          >
            OK
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
