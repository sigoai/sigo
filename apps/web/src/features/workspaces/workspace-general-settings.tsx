import type { Workspace, WorkspaceColor } from "@sigo/workspaces/contract";
import {
  useCancelWorkspaceTransfer,
  useWorkspaceTransfer,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useNavigate } from "@tanstack/react-router";
import { Lock, Users } from "lucide-react";
import { useState, type ComponentProps } from "react";

import { Button, cn, SettingsGroup, SettingsRow, SettingsSection } from "../../ui/index.ts";
import { workspaceUrlParts } from "./workspace-address-field.tsx";
import { WORKSPACE_SWATCH } from "./workspace-color-radios.tsx";
import { WORKSPACE_KEY_HELP, workspaceFailureMessage } from "./workspace-copy.ts";
import { DeleteWorkspaceDialog } from "./workspace-delete-dialog.tsx";
import { LeaveWorkspaceDialog } from "./workspace-member-dialogs.tsx";
import { OwnerIdentity } from "./workspace-owner-identity.tsx";
import { TransferOwnershipDialog, WaitingForTransferCard } from "./workspace-transfer-dialog.tsx";
import { workspaceSettingsLink } from "./workspaces-links.ts";

// Workspace settings > General (board DeskWorkspaceGeneral, decision 0074 / 0105). The Owner edits the name, Workspace key, and
// color in place (`workspace-owner-identity.tsx`), initiates ownership transfer (`Transfer ownership…`), and deletes the
// Workspace from the Danger zone. Members read the same page without edit controls and can leave via `Leave Workspace…`.

function colorName(color: WorkspaceColor): string {
  return `Color ${color.slice("tile-".length)}`;
}

export function WorkspaceGeneralSettings({
  api,
  workspace,
  workspaces,
  onDeleted,
  onLeft,
}: {
  api: WorkspacesApi;
  workspace: Workspace;
  workspaces: readonly Workspace[];
  /** Runs after the Owner deleted this Workspace. */
  onDeleted: () => void;
  /** Runs after a Member or Guest left this Workspace. */
  onLeft: () => void;
}) {
  const owner = workspace.role === "owner";
  const [transferOpen, setTransferOpen] = useState(false);
  const transferQuery = useWorkspaceTransfer(api, workspace.id, { enabled: owner });
  const cancelTransfer = useCancelWorkspaceTransfer(api);
  const pendingTransfer = owner ? (transferQuery.data ?? null) : null;
  const cancelFailure = cancelTransfer.isError
    ? workspaceFailureMessage(cancelTransfer.error, "transfer")
    : undefined;
  const navigate = useNavigate();
  return (
    <>
      {!owner && (
        <p className="m-0 -mb-1.5 ml-3 flex items-center gap-1.5 text-label text-fg-subtle">
          <Lock aria-hidden="true" className="size-3" />
          Only Workspace Owners can change the name, key, URL, and color, or delete the Workspace.
        </p>
      )}
      {owner ? (
        <OwnerIdentity api={api} workspace={workspace} workspaces={workspaces} />
      ) : (
        <MemberIdentity workspace={workspace} origin={api.origin} />
      )}

      <SettingsSection title="Visibility" aria-label="Visibility">
        <SettingsGroup>
          <SettingsRow
            label={
              workspace.memberCount > 1
                ? `Shared with ${workspace.memberCount} members`
                : "Only you"
            }
            description="Every member sees every Task and its published evidence. A Workspace whose only member is you is private."
            leading={
              <span
                aria-hidden="true"
                className="grid size-7 place-items-center rounded-capsule bg-fill-strong text-fg-muted"
              >
                <Users className="size-3.5" />
              </span>
            }
          >
            <CapsuleButton onClick={() => void navigate(workspaceSettingsLink("members"))}>
              {owner ? "Manage members" : "View members"}
            </CapsuleButton>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Membership" aria-label="Membership">
        <SettingsGroup>
          <SettingsRow
            label={owner ? "Transfer ownership" : "Leave Workspace"}
            description={
              owner
                ? "To leave, make someone else the Owner first."
                : "You lose access to its Tasks. Your Bots leave with you, and their in-progress work on this Workspace stops."
            }
          >
            {owner ? (
              <CapsuleButton aria-haspopup="dialog" onClick={() => setTransferOpen(true)}>
                Transfer ownership…
              </CapsuleButton>
            ) : (
              <LeaveWorkspaceDialog api={api} workspace={workspace} onLeft={onLeft}>
                <CapsuleButton className="text-danger">Leave Workspace…</CapsuleButton>
              </LeaveWorkspaceDialog>
            )}
          </SettingsRow>
        </SettingsGroup>
        {pendingTransfer && (
          <WaitingForTransferCard
            workspaceName={workspace.name}
            transfer={pendingTransfer}
            canceling={cancelTransfer.isPending}
            error={cancelFailure}
            onCancel={() => cancelTransfer.mutate({ id: workspace.id })}
          />
        )}
      </SettingsSection>

      {owner && (
        <TransferOwnershipDialog
          api={api}
          workspace={workspace}
          open={transferOpen}
          onOpenChange={setTransferOpen}
        />
      )}

      {owner && (
        <SettingsSection title="Danger zone" aria-label="Danger zone">
          <SettingsGroup className="ring-hairline ring-danger ring-inset">
            <SettingsRow
              label="Delete Workspace"
              description={`Hides ${workspace.name} from every member at once. You can restore it for 7 days.`}
            >
              <DeleteWorkspaceDialog api={api} workspace={workspace} onDeleted={onDeleted}>
                <CapsuleButton variant="destructive">Delete Workspace…</CapsuleButton>
              </DeleteWorkspaceDialog>
            </SettingsRow>
          </SettingsGroup>
        </SettingsSection>
      )}
    </>
  );
}

function CapsuleButton({
  variant = "secondary",
  className,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      size="small"
      variant={variant}
      className={cn(
        "h-7 rounded-capsule px-3 font-medium",
        variant === "secondary" && "bg-fill-strong",
        className,
      )}
      {...props}
    />
  );
}

function MemberIdentity({ workspace, origin }: { workspace: Workspace; origin: string }) {
  const { prefix, suffix } = workspaceUrlParts(origin);
  return (
    <SettingsSection title="Workspace" aria-label="Workspace">
      <SettingsGroup>
        <SettingsRow label="Name">{workspace.name}</SettingsRow>
        <SettingsRow label="Workspace key" description={WORKSPACE_KEY_HELP} className="items-start">
          <span className="font-mono text-label">{workspace.key}</span>
        </SettingsRow>
        <SettingsRow label="Workspace URL">
          <span className="text-label break-all">
            {prefix}
            {workspace.address}
            {suffix}
          </span>
        </SettingsRow>
        <SettingsRow label="Color">
          <span
            role="img"
            aria-label={colorName(workspace.color)}
            className="grid size-7 place-items-center"
          >
            <span
              className={cn("block size-3.5 rounded-tile", WORKSPACE_SWATCH[workspace.color])}
            />
          </span>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}
