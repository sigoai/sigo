import { workspacesLoadProblem } from "@sigo/workspaces/headless";
import { CircleAlert, Layers, WifiOff } from "lucide-react";
import type { ReactNode } from "react";

import { Button, Skeleton } from "../../ui/index.ts";

// What the Workspaces card shows while no Workspace is open (DeskTaskList states noWorkspaces / loading / unavailable / offline /
// loadError): skeleton rows while the list loads, otherwise one icon, a title, a sentence and at most one action.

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
  isError,
  error,
  online,
  isSuccess,
}: {
  readonly hasActiveWorkspace: boolean;
  readonly paused: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly online: boolean;
  readonly isSuccess: boolean;
}): WorkspacesStatusKind | undefined {
  if (hasActiveWorkspace) return undefined;
  if (paused) return "offline";
  if (isError) return workspacesErrorStatus(error, online);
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

const COPY: Record<WorkspacesStatusKind, { title: string; hint: string; icon: ReactNode }> = {
  noWorkspaces: {
    title: "Create your first Workspace",
    hint: "A Workspace holds the Tasks, Documents and Designs you share with people and Bots. Only you can see it until you invite someone.",
    icon: <Layers />,
  },
  unavailable: {
    title: "Workspaces are not available on this Service",
    hint: "This Service does not offer Workspaces yet. Bots, Spaces and Inbox work as usual.",
    icon: <Layers />,
  },
  offline: {
    title: "You are offline",
    hint: "Workspaces load again when your connection is back.",
    icon: <WifiOff />,
  },
  loadError: {
    title: "Could not load Workspaces",
    hint: "Something went wrong on the Service. Try again in a moment.",
    icon: <CircleAlert />,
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
  const { title, hint, icon } = COPY[kind];
  return (
    <section
      data-slot="workspaces-status"
      aria-label={title}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3.5 px-10 pb-24 text-center"
    >
      <span
        aria-hidden="true"
        className="flex size-10 items-center justify-center rounded-capsule bg-fill-regular text-fg-muted [&_svg]:size-5"
      >
        {icon}
      </span>
      <div className="flex max-w-100 flex-col gap-1.5">
        <h2 className="m-0 text-title-lg font-semibold text-fg">{title}</h2>
        <p
          role={kind === "noWorkspaces" ? undefined : "alert"}
          className="m-0 text-body text-fg-muted"
        >
          {hint}
        </p>
      </div>
      {kind === "noWorkspaces" && (
        <Button type="button" variant="primary" className="mt-1" onClick={onNewWorkspace}>
          New Workspace
        </Button>
      )}
      {(kind === "offline" || kind === "loadError") && (
        <Button type="button" className="mt-1" loading={retrying} onClick={onRetry}>
          Try again
        </Button>
      )}
    </section>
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
