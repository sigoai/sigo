import { CloudAlert, CloudOff, CloudUpload } from "lucide-react";

import { Button } from "../../ui/index.ts";
import { type RequiredUpdate, useRequiredUpdate } from "./use-required-update.ts";
import { useOptionalWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

const STATUS_PRESENTATION = {
  error: { prefix: "Sync stopped", icon: CloudAlert },
  "upgrade-required": { prefix: "Update required", icon: CloudAlert },
  "service-behind": { prefix: "Your server is being updated", icon: CloudAlert },
  offline: { prefix: "Offline", icon: CloudOff },
  pending: { prefix: undefined, icon: CloudUpload },
} as const;

export function WorkspaceOfflineStatus() {
  const ctx = useOptionalWorkspaceTasksSession();
  const update = useRequiredUpdate();
  if (!ctx) return null;
  const { isOffline, pendingCount, syncStatus } = ctx;
  const state =
    syncStatus === "error" || syncStatus === "upgrade-required" || syncStatus === "service-behind"
      ? syncStatus
      : isOffline
        ? "offline"
        : "pending";
  return <WorkspaceSyncStatus state={state} pendingCount={pendingCount} update={update} />;
}

export function WorkspaceSyncStatus({
  state,
  pendingCount,
  update,
}: {
  readonly state: keyof typeof STATUS_PRESENTATION;
  readonly pendingCount: number;
  readonly update: RequiredUpdate;
}) {
  if (state === "pending" && pendingCount <= 0) return null;
  const needsUpdate = state === "upgrade-required";
  const pendingLabel = `${String(pendingCount)} ${pendingCount === 1 ? "change" : "changes"} pending`;
  const { prefix, icon: Icon } = STATUS_PRESENTATION[state];
  const label = [
    (needsUpdate ? update.progress : undefined) ?? prefix,
    ...(pendingCount > 0 ? [pendingLabel] : []),
  ]
    .filter((part) => part !== undefined)
    .join(" \u00B7 ");

  return (
    <>
      <span
        role="status"
        data-slot="workspace-offline-status"
        data-state={state}
        className="inline-flex flex-none items-center gap-1.5 pr-2 text-label text-fg-subtle tabular-nums"
      >
        <Icon aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
        <span>{label}</span>
      </span>
      {needsUpdate && update.action && (
        <Button type="button" size="small" onClick={update.action.run}>
          {update.action.label}
        </Button>
      )}
    </>
  );
}
