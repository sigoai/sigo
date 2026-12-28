import { workspacesLoadProblem } from "@sigo/workspaces/headless";

import { Button, EmptyPage, Skeleton } from "../../ui/index.ts";

// What the Workspaces card shows while no Workspace is open (DeskTaskList states noWorkspaces / loading / unavailable / offline /
// loadError): skeleton rows while the list loads, otherwise an empty page: a title, a line and at most one action, with a picture only when there is no Workspace.

export type WorkspacesStatusKind = "noWorkspaces" | "unavailable" | "offline" | "loadError";

/**
 * Status for a failed Workspace list: offline when the request failed while the browser was offline, otherwise by what the
 * Service answered. (A list requested while offline never fails: React Query pauses it, which the view also shows as
 * offline.)
 */
export function workspacesErrorStatus(error: unknown, online: boolean): WorkspacesStatusKind {
  const problem = workspacesLoadProblem(error);
  if (problem === "unavailable") return "unavailable";
  return problem === "unreachable" && !online ? "offline" : "loadError";
}

export function resolveWorkspacesViewStatus({
  hasActiveWorkspace,
  paused,
  failure,
  online,
  isSuccess,
}: {
  readonly hasActiveWorkspace: boolean;
  readonly paused: boolean;
  /** Why the list could not be read. */
  readonly failure: Error | null;
  readonly online: boolean;
  readonly isSuccess: boolean;
}): WorkspacesStatusKind | undefined {
  if (hasActiveWorkspace) return undefined;
  if (paused) return "offline";
  if (failure) return workspacesErrorStatus(failure, online);
  return isSuccess ? "noWorkspaces" : undefined;
}

export function applyWorkspaceRoleOverride<
  T extends { readonly id: string; readonly role: string; readonly membersCanInvite: boolean },
>(
  base: T | undefined,
  override: { readonly workspaceId: string; readonly role: T["role"] } | undefined,
) {
  if (!base || !override || override.workspaceId !== base.id || override.role === base.role) {
    return base;
  }
  return {
    ...base,
    role: override.role,
    canInvite: override.role === "owner" || (override.role === "member" && base.membersCanInvite),
  };
}

const COPY: Record<WorkspacesStatusKind, { title: string; hint: string }> = {
  noWorkspaces: {
    title: "One place for your team’s work",
    hint: "A Workspace keeps your Tasks, Documents and Designs together.",
  },
  unavailable: {
    title: "Workspaces are not available on this Service",
    hint: "This Service does not offer Workspaces yet. Bots, Spaces and Inbox work as usual.",
  },
  offline: {
    title: "You are offline",
    hint: "Workspaces load again when your connection is back.",
  },
  loadError: {
    title: "Could not load Workspaces",
    hint: "Something went wrong on the Service. Try again in a moment.",
  },
};

export function WorkspacesStatus({
  kind,
  retrying,
  onRetry,
  onNewWorkspace,
}: {
  kind: WorkspacesStatusKind;
  retrying: boolean;
  onRetry: () => void;
  onNewWorkspace: () => void;
}) {
  const { title, hint } = COPY[kind];
  const isEmpty = kind === "noWorkspaces";
  return (
    <EmptyPage
      data-slot="workspaces-status"
      {...(isEmpty && { art: "tasks" as const })}
      title={title}
      detail={hint}
      alert={!isEmpty}
    >
      {isEmpty && (
        <Button type="button" variant="primary" onClick={onNewWorkspace}>
          New Workspace
        </Button>
      )}
      {(kind === "offline" || kind === "loadError") && (
        <Button type="button" loading={retrying} onClick={onRetry}>
          Try again
        </Button>
      )}
    </EmptyPage>
  );
}

const SKELETON_WIDTHS = ["w-[62%]", "w-[48%]", "w-[70%]", "w-[40%]", "w-[56%]", "w-[44%]"];

/** Skeleton rows in the shape of the Task list, so the card does not jump when the list arrives. */
export function WorkspacesLoading() {
  return (
    <section
      aria-label="Loading Workspaces"
      aria-busy="true"
      className="flex min-h-0 w-full flex-1 flex-col gap-3.5 self-stretch px-4 py-5"
    >
      {SKELETON_WIDTHS.map((width) => (
        <div key={width} className="flex items-center gap-2.5">
          <Skeleton className="size-3.5 flex-none rounded-capsule" />
          <Skeleton className={`h-2.5 rounded-capsule ${width}`} />
        </div>
      ))}
    </section>
  );
}
