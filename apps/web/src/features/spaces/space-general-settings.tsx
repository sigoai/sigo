import type { Space, SpaceColor } from "@sigo/spaces/contract";
import { useCancelSpaceTransfer, useSpaceTransfer, type SpacesApi } from "@sigo/spaces/headless";
import { useNavigate } from "@tanstack/react-router";
import { Lock, Users } from "lucide-react";
import { useState, type ComponentProps } from "react";

import { Button, cn, SettingsGroup, SettingsRow, SettingsSection } from "../../ui/index.ts";
import { SPACE_SWATCH } from "./space-color-radios.tsx";
import { SPACE_KEY_HELP, spaceFailureMessage } from "./space-copy.ts";
import { DeleteSpaceDialog } from "./space-delete-dialog.tsx";
import { LeaveSpaceDialog } from "./space-member-dialogs.tsx";
import { OwnerIdentity } from "./space-owner-identity.tsx";
import { TransferOwnershipDialog, WaitingForTransferCard } from "./space-transfer-dialog.tsx";
import { spaceSettingsLink } from "./spaces-links.ts";

// Space settings > General (board DeskWorkspaceGeneral, decision 0074 / 0105). The Owner edits the name, Space key, and
// color in place (`space-owner-identity.tsx`), initiates ownership transfer (`Transfer ownership…`), and deletes the
// Space from the Danger zone. Members read the same page without edit controls and can leave via `Leave Space…`.

function colorName(color: SpaceColor): string {
  return `Color ${color.slice("tile-".length)}`;
}

export function SpaceGeneralSettings({
  api,
  space,
  spaces,
  onDeleted,
  onLeft,
}: {
  api: SpacesApi;
  space: Space;
  spaces: readonly Space[];
  /** Runs after the Owner deleted this Space. */
  onDeleted: () => void;
  /** Runs after a Member or Guest left this Space. */
  onLeft: () => void;
}) {
  const owner = space.role === "owner";
  const [transferOpen, setTransferOpen] = useState(false);
  const transferQuery = useSpaceTransfer(api, space.id, { enabled: owner });
  const cancelTransfer = useCancelSpaceTransfer(api);
  const pendingTransfer = owner ? (transferQuery.data ?? null) : null;
  const cancelFailure = cancelTransfer.isError
    ? spaceFailureMessage(cancelTransfer.error, "transfer")
    : undefined;
  const navigate = useNavigate();
  return (
    <>
      {!owner && (
        <p className="m-0 -mb-1.5 ml-3 flex items-center gap-1.5 text-label text-fg-subtle">
          <Lock aria-hidden="true" className="size-3" />
          Only Space Owners can change the name, key, and color, or delete the Space.
        </p>
      )}
      {owner ? (
        <OwnerIdentity api={api} space={space} spaces={spaces} />
      ) : (
        <MemberIdentity space={space} />
      )}

      <SettingsSection title="Visibility" aria-label="Visibility">
        <SettingsGroup>
          <SettingsRow
            label={space.memberCount > 1 ? `Shared with ${space.memberCount} members` : "Only you"}
            description="Every member sees every Task and its published evidence. A Space whose only member is you is private."
            leading={
              <span
                aria-hidden="true"
                className="grid size-7 place-items-center rounded-capsule bg-fill-strong text-fg-muted"
              >
                <Users className="size-3.5" />
              </span>
            }
          >
            <CapsuleButton onClick={() => void navigate(spaceSettingsLink("members"))}>
              {owner ? "Manage members" : "View members"}
            </CapsuleButton>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Membership" aria-label="Membership">
        <SettingsGroup>
          <SettingsRow
            label={owner ? "Transfer ownership" : "Leave Space"}
            description={
              owner
                ? "To leave, make someone else the Owner first."
                : "You lose access to its Tasks. Your Bots leave with you, and their in-progress work on this Space stops."
            }
          >
            {owner ? (
              <CapsuleButton aria-haspopup="dialog" onClick={() => setTransferOpen(true)}>
                Transfer ownership…
              </CapsuleButton>
            ) : (
              <LeaveSpaceDialog api={api} space={space} onLeft={onLeft}>
                <CapsuleButton className="text-danger">Leave Space…</CapsuleButton>
              </LeaveSpaceDialog>
            )}
          </SettingsRow>
        </SettingsGroup>
        {pendingTransfer && (
          <WaitingForTransferCard
            spaceName={space.name}
            transfer={pendingTransfer}
            canceling={cancelTransfer.isPending}
            error={cancelFailure}
            onCancel={() => cancelTransfer.mutate({ id: space.id })}
          />
        )}
      </SettingsSection>

      {owner && (
        <TransferOwnershipDialog
          api={api}
          space={space}
          open={transferOpen}
          onOpenChange={setTransferOpen}
        />
      )}

      {owner && (
        <SettingsSection title="Danger zone" aria-label="Danger zone">
          <SettingsGroup className="ring-hairline ring-danger ring-inset">
            <SettingsRow
              label="Delete Space"
              description={`Hides ${space.name} from every member at once. You can restore it for 7 days.`}
            >
              <DeleteSpaceDialog api={api} space={space} onDeleted={onDeleted}>
                <CapsuleButton variant="destructive">Delete Space…</CapsuleButton>
              </DeleteSpaceDialog>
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

function MemberIdentity({ space }: { space: Space }) {
  return (
    <SettingsSection title="Space" aria-label="Space">
      <SettingsGroup>
        <SettingsRow label="Name">{space.name}</SettingsRow>
        <SettingsRow label="Space key" description={SPACE_KEY_HELP} className="items-start">
          <span className="font-mono text-label">{space.key}</span>
        </SettingsRow>
        <SettingsRow label="Color">
          <span
            role="img"
            aria-label={colorName(space.color)}
            className="grid size-7 place-items-center"
          >
            <span className={cn("block size-3.5 rounded-tile", SPACE_SWATCH[space.color])} />
          </span>
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}
