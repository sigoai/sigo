import { CloudAlert } from "lucide-react";

import { Button } from "../../ui/index.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Shown in place of an empty list when sync stopped before the list could be trusted (ADR-0090):
// "nothing here yet" would be wrong while the Service may hold content this client cannot read.
// Same layout as the `loadError` state of the DeskTaskList board.

const COPY = {
  error: {
    title: (workspaceName: string) => `Could not sync ${workspaceName}`,
    hint: "Sigo received data it cannot read. Changes you made are kept on this device.",
  },
  "upgrade-required": {
    title: (workspaceName: string) => `Update Sigo to open ${workspaceName}`,
    hint: "This version of Sigo can no longer sync. Changes you made are kept on this device.",
  },
} as const;

export type WorkspaceSyncProblemKind = keyof typeof COPY;

/** The reason an empty list cannot be trusted, or undefined while sync works normally. */
export function useWorkspaceSyncProblem(): WorkspaceSyncProblemKind | undefined {
  const { syncStatus } = useWorkspaceTasksSession();
  return syncStatus === "error" || syncStatus === "upgrade-required" ? syncStatus : undefined;
}

export function WorkspaceSyncProblem({ kind }: { readonly kind: WorkspaceSyncProblemKind }) {
  const { workspace, session } = useWorkspaceTasksSession();
  const { title, hint } = COPY[kind];
  return (
    <section
      data-slot="workspace-sync-problem"
      aria-label={title(workspace.name)}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3.5 px-10 pb-24 text-center"
    >
      <span
        aria-hidden="true"
        className="flex size-10 items-center justify-center rounded-capsule bg-fill-regular text-fg-muted [&_svg]:size-5"
      >
        <CloudAlert />
      </span>
      <div className="flex max-w-100 flex-col gap-1.5">
        <h2 className="m-0 text-title-lg font-semibold text-fg">{title(workspace.name)}</h2>
        <p role="alert" className="m-0 text-body text-fg-muted">
          {hint}
        </p>
      </div>
      {kind === "error" && (
        <Button type="button" className="mt-1" onClick={() => session.reconnect()}>
          Try again
        </Button>
      )}
    </section>
  );
}
