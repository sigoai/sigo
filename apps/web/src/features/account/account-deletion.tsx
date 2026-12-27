import { useEndAccountSession } from "@sigo/accounts/headless";
import type { Workspace } from "@sigo/workspaces/contract";
import {
  createWorkspacesApi,
  workspacesLoadProblem,
  useCancelWorkspaceTransfer,
  useWorkspaces,
  useWorkspaceTransfer,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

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
  Skeleton,
  InitialTile,
} from "../../ui/index.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { workspaceFailureMessage } from "../workspaces/workspace-copy.ts";
import { DeleteWorkspaceDialog } from "../workspaces/workspace-delete-dialog.tsx";
import { workspaceTone } from "../workspaces/workspace-switcher.tsx";
import { TransferOwnershipDialog } from "../workspaces/workspace-transfer-dialog.tsx";
import {
  AppleRevokeError,
  deleteAccount,
  OwnedWorkspacesRequireActionError,
  readAccountBearerToken,
  StaleSessionError,
} from "./account-api.ts";

// Delete account: no dedicated board; placed at the bottom of "My computers" following WebEnvironments list style, using AlertDialog for confirmation.
// Account deletion only touches the cloud: trusted devices on computers remain on each local environment, and the computer shows "Account unlinked" for the user to revoke if desired.
// Multi-member Workspaces owned by this account must be transferred (and accepted) or soft-deleted before deletion proceeds (ADR-0052).

function consequence(environments: number | undefined) {
  if (environments === undefined) return "All computers on your account will be unlinked";
  if (environments === 0) return "No computers are linked to your account yet";
  return environments === 1
    ? "1 computer will be unlinked"
    : `${environments} computers will be unlinked`;
}

function soloWorkspacesNote(soloCount: number) {
  if (soloCount === 0) return "";
  return soloCount === 1
    ? " Your 1 solo Workspace will also be permanently deleted."
    : ` Your ${soloCount} solo Workspaces will also be permanently deleted.`;
}

function browserWorkspacesApi(service: URL): WorkspacesApi {
  return createWorkspacesApi({
    origin: service.origin,
    fetch: (request) => {
      const token = readAccountBearerToken(service);
      const headers = new Headers(request.headers);
      if (token) headers.set("Authorization", `Bearer ${token}`);
      return fetch(new Request(request, { headers }));
    },
  });
}

function deletionErrorMessage(error: unknown): string {
  if (error instanceof OwnedWorkspacesRequireActionError) {
    return "Transfer or delete every multi-member Workspace you own before deleting your account.";
  }
  if (error instanceof StaleSessionError) {
    return "To confirm it's you, please sign out, sign back in, and try deleting your account again.";
  }
  if (error instanceof AppleRevokeError) {
    return "Unable to revoke Apple sign-in authorization right now. Your account was not deleted. Please try again later.";
  }
  return "Failed to delete account. Please try again.";
}

function BlockingWorkspaceRow({
  api,
  workspace,
  onTransfer,
}: {
  api: WorkspacesApi;
  workspace: Workspace;
  onTransfer: () => void;
}) {
  const transferQuery = useWorkspaceTransfer(api, workspace.id);
  const cancelTransfer = useCancelWorkspaceTransfer(api);
  const pendingTransfer = transferQuery.data ?? null;
  const cancelFailure = cancelTransfer.isError
    ? workspaceFailureMessage(cancelTransfer.error, "transfer")
    : undefined;

  return (
    <li className="flex flex-col gap-2 px-3.5 py-3 not-first:border-t not-first:border-line-hair">
      <div className="flex items-center gap-2.5">
        <InitialTile name={workspace.name} tone={workspaceTone(workspace.color)} size="sm" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-body font-medium text-fg">{workspace.name}</span>
          <span className="text-label text-fg-muted">{workspace.memberCount} members</span>
        </div>
        {!pendingTransfer && (
          <div className="flex flex-none items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="small"
              aria-label={`Transfer ${workspace.name}`}
              onClick={onTransfer}
            >
              Transfer…
            </Button>
            <DeleteWorkspaceDialog api={api} workspace={workspace} onDeleted={() => undefined}>
              <Button
                type="button"
                variant="outline"
                size="small"
                className="text-danger"
                aria-label={`Delete ${workspace.name}`}
              >
                Delete…
              </Button>
            </DeleteWorkspaceDialog>
          </div>
        )}
      </div>
      {pendingTransfer && (
        <div className="flex flex-col gap-2 rounded-inner bg-surface-card px-3 py-2.5">
          <div className="flex flex-col gap-0.5">
            <span role="status" className="text-label font-medium text-status-attention">
              Waiting for {pendingTransfer.toName} to accept.
            </span>
            <span className="text-label text-fg-muted">
              Wait for {pendingTransfer.toName} to accept this transfer, or cancel the transfer to
              choose someone else or delete this Workspace.
            </span>
          </div>
          {cancelFailure && (
            <p role="alert" className="m-0 text-label text-danger">
              {cancelFailure}
            </p>
          )}
          <div className="flex justify-end">
            <Button
              type="button"
              variant="secondary"
              size="small"
              loading={cancelTransfer.isPending}
              onClick={() => cancelTransfer.mutate({ id: workspace.id })}
            >
              Cancel transfer
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}

export function DeleteAccountSection({
  service,
  name,
  environments,
  workspacesApi: providedWorkspacesApi,
}: {
  service: URL;
  name: string;
  /** Number of computers on the account; undefined before loaded. */
  environments: number | undefined;
  /** Optional Workspace API override (used in tests); defaults to browser bearer fetch against `service`. */
  workspacesApi?: WorkspacesApi | undefined;
}) {
  const navigate = useNavigate();
  const desktopHost = useDesktopHost();
  const [open, setOpen] = useState(false);
  const [transferWorkspace, setTransferWorkspace] = useState<Workspace | undefined>(undefined);
  const workspacesApi =
    providedWorkspacesApi ??
    (desktopHost
      ? createWorkspacesApi({
          origin: service.origin,
          fetch: desktopHost.authenticatedFetch(service),
        })
      : browserWorkspacesApi(service));
  const workspacesQuery = useWorkspaces(workspacesApi, { enabled: open });
  const workspacesUnavailable =
    workspacesQuery.isError && workspacesLoadProblem(workspacesQuery.error) === "unavailable";
  const workspacesFailed = workspacesQuery.isError && !workspacesUnavailable;
  const liveWorkspaces = workspacesUnavailable ? [] : (workspacesQuery.data ?? []);
  const blockingWorkspaces = liveWorkspaces.filter(
    (workspace) => workspace.role === "owner" && workspace.memberCount > 1,
  );
  const soloWorkspacesCount = liveWorkspaces.filter(
    (workspace) => workspace.role === "owner" && workspace.memberCount === 1,
  ).length;
  const removal = useEndAccountSession(
    service.origin,
    () => deleteAccount(service, desktopHost),
    () => {
      if (!desktopHost)
        void navigate({ to: "/login", state: { accountNotice: "account-deleted" } });
    },
  );
  const canDelete =
    !workspacesQuery.isPending && !workspacesFailed && blockingWorkspaces.length === 0;

  return (
    <section
      aria-labelledby="delete-account-title"
      className="flex flex-col items-start gap-2 border-t border-line pt-5"
    >
      <h2 id="delete-account-title" className="m-0 text-body-lg font-semibold text-fg">
        Delete account
      </h2>
      <p className="m-0 text-label leading-4.5">
        All computers on your account will be unlinked and sign-in records will be deleted. This
        cannot be undone. Trusted devices on your computers are not affected.
      </p>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setTransferWorkspace(undefined);
            removal.reset();
          }
        }}
      >
        <AlertDialogTrigger asChild>
          <Button type="button" variant="outline" size="small" className="text-danger">
            Delete account…
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete account {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {blockingWorkspaces.length > 0
                ? "Before deleting your account, transfer or delete each Workspace you own that has other members. Workspaces with only you are deleted automatically."
                : `${consequence(environments)}, and no device will be able to open them through this account. Trusted devices on your computers can still access them, and those computers will show "Account unlinked".${soloWorkspacesNote(soloWorkspacesCount)} This cannot be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {workspacesQuery.isPending && <Skeleton className="h-14 w-full" />}
          {workspacesFailed && (
            <div className="flex flex-col items-start gap-2">
              <Alert variant="destructive">
                <AlertDescription>
                  Could not check the Workspaces you own. Please try again.
                </AlertDescription>
              </Alert>
              <Button
                type="button"
                variant="secondary"
                size="small"
                onClick={() => void workspacesQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          )}
          {!workspacesQuery.isPending && !workspacesFailed && blockingWorkspaces.length > 0 && (
            <ul
              aria-label="Workspaces to resolve"
              className="ring-hairline m-0 flex list-none flex-col overflow-hidden rounded-card bg-fill-regular p-0 ring-line-hair"
            >
              {blockingWorkspaces.map((workspace) => (
                <BlockingWorkspaceRow
                  key={workspace.id}
                  api={workspacesApi}
                  workspace={workspace}
                  onTransfer={() => setTransferWorkspace(workspace)}
                />
              ))}
            </ul>
          )}
          {removal.isError && (
            <Alert variant="destructive">
              <AlertDescription>{deletionErrorMessage(removal.error)}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removal.isPending}>Cancel</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={!canDelete}
              loading={removal.isPending}
              onClick={() =>
                removal.mutate(undefined, {
                  onError: (error) => {
                    if (error instanceof OwnedWorkspacesRequireActionError)
                      void workspacesQuery.refetch();
                  },
                })
              }
            >
              Delete account
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {transferWorkspace && (
        <TransferOwnershipDialog
          api={workspacesApi}
          workspace={transferWorkspace}
          open
          onOpenChange={(next) => {
            if (!next) setTransferWorkspace(undefined);
          }}
        />
      )}
    </section>
  );
}
