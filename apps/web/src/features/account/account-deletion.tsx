import { useEndAccountSession } from "@sigo/accounts/headless";
import type { Space } from "@sigo/spaces/contract";
import {
  createSpacesApi,
  spacesLoadProblem,
  useCancelSpaceTransfer,
  useSpaces,
  useSpaceTransfer,
  type SpacesApi,
} from "@sigo/spaces/headless";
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
  SpaceTile,
} from "../../ui/index.ts";
import { spaceFailureMessage } from "../spaces/space-copy.ts";
import { DeleteSpaceDialog } from "../spaces/space-delete-dialog.tsx";
import { spaceTone } from "../spaces/space-switcher.tsx";
import { TransferOwnershipDialog } from "../spaces/space-transfer-dialog.tsx";
import {
  AppleRevokeError,
  deleteAccount,
  OwnedSpacesRequireActionError,
  readAccountBearerToken,
  StaleSessionError,
} from "./account-api.ts";

// Delete account: no dedicated board; placed at the bottom of "My computers" following WebEnvironments list style, using AlertDialog for confirmation.
// Account deletion only touches the cloud: trusted devices on computers remain on each local environment, and the computer shows "Account unlinked" for the user to revoke if desired.
// Multi-member Spaces owned by this account must be transferred (and accepted) or soft-deleted before deletion proceeds (ADR-0052).

function consequence(environments: number | undefined) {
  if (environments === undefined) return "All computers on your account will be unlinked";
  if (environments === 0) return "No computers are linked to your account yet";
  return environments === 1
    ? "1 computer will be unlinked"
    : `${environments} computers will be unlinked`;
}

function soloSpacesNote(soloCount: number) {
  if (soloCount === 0) return "";
  return soloCount === 1
    ? " Your 1 solo Space will also be permanently deleted."
    : ` Your ${soloCount} solo Spaces will also be permanently deleted.`;
}

function browserSpacesApi(service: URL): SpacesApi {
  return createSpacesApi({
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
  if (error instanceof OwnedSpacesRequireActionError) {
    return "Transfer or delete every multi-member Space you own before deleting your account.";
  }
  if (error instanceof StaleSessionError) {
    return "To confirm it's you, please sign out, sign back in, and try deleting your account again.";
  }
  if (error instanceof AppleRevokeError) {
    return "Unable to revoke Apple sign-in authorization right now. Your account was not deleted. Please try again later.";
  }
  return "Failed to delete account. Please try again.";
}

function BlockingSpaceRow({
  api,
  space,
  onTransfer,
}: {
  api: SpacesApi;
  space: Space;
  onTransfer: () => void;
}) {
  const transferQuery = useSpaceTransfer(api, space.id);
  const cancelTransfer = useCancelSpaceTransfer(api);
  const pendingTransfer = transferQuery.data ?? null;
  const cancelFailure = cancelTransfer.isError
    ? spaceFailureMessage(cancelTransfer.error, "transfer")
    : undefined;

  return (
    <li className="flex flex-col gap-2 px-3.5 py-3 not-first:border-t not-first:border-line-hair">
      <div className="flex items-center gap-2.5">
        <SpaceTile name={space.name} tone={spaceTone(space.color)} size="sm" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-body font-medium text-fg">{space.name}</span>
          <span className="text-label text-fg-muted">{space.memberCount} members</span>
        </div>
        {!pendingTransfer && (
          <div className="flex flex-none items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="small"
              aria-label={`Transfer ${space.name}`}
              onClick={onTransfer}
            >
              Transfer…
            </Button>
            <DeleteSpaceDialog api={api} space={space} onDeleted={() => undefined}>
              <Button
                type="button"
                variant="outline"
                size="small"
                className="text-danger"
                aria-label={`Delete ${space.name}`}
              >
                Delete…
              </Button>
            </DeleteSpaceDialog>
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
              choose someone else or delete this Space.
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
              onClick={() => cancelTransfer.mutate({ id: space.id })}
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
  spacesApi: providedSpacesApi,
}: {
  service: URL;
  name: string;
  /** Number of computers on the account; undefined before loaded. */
  environments: number | undefined;
  /** Optional Space API override (used in tests); defaults to browser bearer fetch against `service`. */
  spacesApi?: SpacesApi | undefined;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [transferSpace, setTransferSpace] = useState<Space | undefined>(undefined);
  const spacesApi = providedSpacesApi ?? browserSpacesApi(service);
  const spacesQuery = useSpaces(spacesApi, { enabled: open });
  const spacesUnavailable =
    spacesQuery.isError && spacesLoadProblem(spacesQuery.error) === "unavailable";
  const spacesFailed = spacesQuery.isError && !spacesUnavailable;
  const liveSpaces = spacesUnavailable ? [] : (spacesQuery.data ?? []);
  const blockingSpaces = liveSpaces.filter(
    (space) => space.role === "owner" && space.memberCount > 1,
  );
  const soloSpacesCount = liveSpaces.filter(
    (space) => space.role === "owner" && space.memberCount === 1,
  ).length;
  const removal = useEndAccountSession(
    service.origin,
    () => deleteAccount(service),
    () => navigate({ to: "/login", state: { accountNotice: "account-deleted" } }),
  );
  const canDelete = !spacesQuery.isPending && !spacesFailed && blockingSpaces.length === 0;

  return (
    <section
      aria-labelledby="delete-account-title"
      className="flex flex-col items-start gap-2 border-t border-line pt-5"
    >
      <h2 id="delete-account-title" className="m-0 text-body-lg font-semibold text-fg">
        Delete account
      </h2>
      <p className="m-0 text-body-sm">
        All computers on your account will be unlinked and sign-in records will be deleted. This
        cannot be undone. Trusted devices on your computers are not affected.
      </p>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setTransferSpace(undefined);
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
              {blockingSpaces.length > 0
                ? "Before deleting your account, transfer or delete each Space you own that has other members. Spaces with only you are deleted automatically."
                : `${consequence(environments)}, and no device will be able to open them through this account. Trusted devices on your computers can still access them, and those computers will show "Account unlinked".${soloSpacesNote(soloSpacesCount)} This cannot be undone.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {spacesQuery.isPending && <Skeleton className="h-14 w-full" />}
          {spacesFailed && (
            <div className="flex flex-col items-start gap-2">
              <Alert variant="destructive">
                <AlertDescription>
                  Could not check the Spaces you own. Please try again.
                </AlertDescription>
              </Alert>
              <Button
                type="button"
                variant="secondary"
                size="small"
                onClick={() => void spacesQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          )}
          {!spacesQuery.isPending && !spacesFailed && blockingSpaces.length > 0 && (
            <ul
              aria-label="Spaces to resolve"
              className="ring-hairline m-0 flex list-none flex-col overflow-hidden rounded-card bg-fill-regular p-0 ring-line-hair"
            >
              {blockingSpaces.map((space) => (
                <BlockingSpaceRow
                  key={space.id}
                  api={spacesApi}
                  space={space}
                  onTransfer={() => setTransferSpace(space)}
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
                    if (error instanceof OwnedSpacesRequireActionError) void spacesQuery.refetch();
                  },
                })
              }
            >
              Delete account
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {transferSpace && (
        <TransferOwnershipDialog
          api={spacesApi}
          space={transferSpace}
          open
          onOpenChange={(next) => {
            if (!next) setTransferSpace(undefined);
          }}
        />
      )}
    </section>
  );
}
