import type { ReactNode } from "react";

import { Button } from "../../ui/index.ts";
import { type RequiredUpdate, useRequiredUpdate } from "./use-required-update.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Shown in place of an empty list when sync stopped before the list could be trusted (ADR-0090):
// "nothing here yet" would be wrong while the Service may hold content this client cannot read.
// The `loadError`, `update-*` and `server-behind` states of the DeskTaskList board.

export type WorkspaceSyncProblemKind = "error" | "upgrade-required" | "service-behind";

/** The reason an empty list cannot be trusted, or undefined while sync works normally. */
export function useWorkspaceSyncProblem(): WorkspaceSyncProblemKind | undefined {
  const { syncStatus } = useWorkspaceTasksSession();
  return syncStatus === "error" ||
    syncStatus === "upgrade-required" ||
    syncStatus === "service-behind"
    ? syncStatus
    : undefined;
}

export function WorkspaceSyncProblem({ kind }: { readonly kind: WorkspaceSyncProblemKind }) {
  const { workspace, session } = useWorkspaceTasksSession();
  const update = useRequiredUpdate();
  return (
    <WorkspaceSyncProblemMessage
      kind={kind}
      workspaceName={workspace.name}
      update={update}
      onRetry={() => session.reconnect()}
    />
  );
}

export function WorkspaceSyncProblemMessage({
  kind,
  workspaceName,
  update,
  onRetry,
}: {
  readonly kind: WorkspaceSyncProblemKind;
  readonly workspaceName: string;
  readonly update: RequiredUpdate;
  readonly onRetry: () => void;
}) {
  switch (kind) {
    case "error":
      return (
        <ProblemMessage
          title={`Could not sync ${workspaceName}`}
          hint="Sigo received data it cannot read. Changes you made are kept on this device."
        >
          <Button type="button" className="mt-4.5" onClick={onRetry}>
            Try again
          </Button>
        </ProblemMessage>
      );
    case "upgrade-required":
      return (
        <ProblemMessage
          title={`Update Sigo to open ${workspaceName}`}
          hint="This version of Sigo can no longer sync. Changes you made are kept on this device, and you can copy them after the update."
        >
          {update.progress && (
            <p
              data-slot="update-progress"
              className="mt-4.5 mb-0 text-body leading-8 text-fg tabular-nums"
            >
              {update.progress}
            </p>
          )}
          {update.action && (
            <Button type="button" variant="primary" className="mt-4.5" onClick={update.action.run}>
              {update.action.label}
            </Button>
          )}
        </ProblemMessage>
      );
    case "service-behind":
      return (
        <ProblemMessage
          title="Your server is being updated"
          hint={`This version of Sigo is newer than your server. ${workspaceName} opens by itself once the server is updated.`}
        />
      );
  }
}

function ProblemMessage({
  title,
  hint,
  children,
}: {
  readonly title: string;
  readonly hint: string;
  readonly children?: ReactNode;
}) {
  return (
    <section
      data-slot="workspace-sync-problem"
      aria-label={title}
      className="flex min-h-0 flex-1 flex-col items-center justify-center px-10 pb-24 text-center"
    >
      <h2 className="m-0 text-title-lg font-semibold text-balance text-fg">{title}</h2>
      <p role="alert" className="mt-1 mb-0 max-w-120 text-body text-balance text-fg-muted">
        {hint}
      </p>
      {children}
    </section>
  );
}
