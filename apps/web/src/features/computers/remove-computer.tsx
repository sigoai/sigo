import type { DesktopRemoveEnvironmentResult } from "@sigo/accounts/contract";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
} from "../../ui/index.ts";

// Remove an offline computer from My computers (decision 0103, boards DeskDevices and WebEnvironments): shared by the
// Desktop Settings list and the Web My computers page. The caller supplies the request; the confirm dialog and its
// failure copy live here so both clients say the same thing.

/** A computer the account can remove: its listed link generation guards the request. */
export interface RemovableComputer {
  id: string;
  name: string;
  generation: string;
}

/** Outcome of a removal request; `signed_out` means the Account session ended first. */
export type RemoveComputerOutcome = DesktopRemoveEnvironmentResult;

type RemoveError = "failed" | Exclude<RemoveComputerOutcome, "removed" | "signed_out">;

/** Offline computers other than this one, listed with a generation, can be removed; online ones sign out on the computer. */
export function removableComputer(environment: {
  id: string;
  name: string;
  online: boolean;
  generation?: string | undefined;
  self?: boolean;
}): RemovableComputer | undefined {
  if (environment.online || environment.self || !environment.generation) return;
  return { id: environment.id, name: environment.name, generation: environment.generation };
}

export interface ComputerRemoval {
  target: RemovableComputer | undefined;
  pending: boolean;
  error: RemoveError | undefined;
  start: (computer: RemovableComputer) => void;
  confirm: () => void;
  cancel: () => void;
}

/**
 * Confirm-then-remove flow: a stale list or a pending disconnect keeps the dialog open and never retries on its own.
 * Without a remover (an older Desktop build) nothing can start, so callers offer no Remove.
 */
export function useComputerRemoval(
  remove: ((computer: RemovableComputer) => Promise<RemoveComputerOutcome>) | undefined,
  refresh: () => Promise<unknown>,
): ComputerRemoval {
  const [target, setTarget] = useState<RemovableComputer>();
  const mutation = useMutation({
    mutationFn: async (computer: RemovableComputer) => {
      if (!remove) throw new Error("Removing computers is unavailable.");
      return remove(computer);
    },
    retry: false,
    networkMode: "always",
    onSuccess: (outcome) => {
      if (outcome === "removed" || outcome === "signed_out") setTarget(undefined);
    },
    onSettled: refresh,
  });
  const outcome = mutation.data;
  const error: RemoveError | undefined = mutation.isError
    ? "failed"
    : outcome === "link_changed" || outcome === "unlink_pending"
      ? outcome
      : undefined;
  return {
    target,
    pending: mutation.isPending,
    error,
    start: (computer) => {
      mutation.reset();
      setTarget(computer);
    },
    confirm: () => {
      if (target) mutation.mutate(target);
    },
    cancel: () => {
      setTarget(undefined);
      mutation.reset();
    },
  };
}

function errorText(error: RemoveError, name: string) {
  switch (error) {
    case "link_changed":
      return `${name} signed in again since this list loaded. Close this, check My computers, then try again.`;
    case "unlink_pending":
      return `Sigo is still disconnecting ${name}. Try again in a moment.`;
    case "failed":
      return "Could not remove the computer. Check your network and try again.";
  }
}

const ERROR_ICON = (
  <svg
    width={14}
    height={14}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    aria-hidden="true"
    className="mt-0.5 flex-none"
  >
    <circle cx="8" cy="8" r="6.2" />
    <path d="M8 4.8v3.6M8 11v.1" />
  </svg>
);

/** "Remove <name>?" alert dialog stacked over Settings or the page, same pattern as token revoke (decision 0100). */
export function RemoveComputerDialog({ removal }: { removal: ComputerRemoval }) {
  const { target, pending, error } = removal;
  if (!target) return null;
  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && removal.cancel()}>
      <AlertDialogContent className="gap-3.5 bg-surface-card p-5 sm:max-w-100">
        <AlertDialogHeader className="gap-3.5">
          <AlertDialogTitle className="m-0 text-body-lg font-semibold">
            Remove {target.name}?
          </AlertDialogTitle>
          <AlertDialogDescription className="text-body leading-5 text-fg-muted">
            It leaves My computers and frees a slot. To add it back, sign in on that computer again.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="m-0 flex gap-2 text-body-sm text-danger">
            {ERROR_ICON}
            <span>{errorText(error, target.name)}</span>
          </p>
        )}
        <AlertDialogFooter className="mt-1 [&>button]:h-7 [&>button]:flex-none [&>button]:px-3 [&>button]:text-label [&>button]:leading-none">
          <AlertDialogCancel disabled={pending} className="bg-fill-strong font-medium">
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            className="font-semibold"
            loading={pending}
            onClick={removal.confirm}
          >
            Remove computer
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
