import type { Space, SpaceColor } from "@sigo/spaces/contract";
import type { SpacesApi } from "@sigo/spaces/headless";
import { useNavigate } from "@tanstack/react-router";
import { Info, Lock, Users } from "lucide-react";
import { useId, type ComponentProps } from "react";

import { Button, cn, SettingsGroup, SettingsRow, SettingsSection } from "../../ui/index.ts";
import { SPACE_SWATCH } from "./space-color-radios.tsx";
import { SPACE_KEY_HELP } from "./space-copy.ts";
import { DeleteSpaceDialog } from "./space-delete-dialog.tsx";
import { LeaveSpaceDialog } from "./space-member-dialogs.tsx";
import { OwnerIdentity } from "./space-owner-identity.tsx";
import { spaceSettingsLink } from "./spaces-links.ts";

// Space settings > General (board DeskBoardGeneral, decision 0074). The Owner edits the name, Space key, and color in
// place (`space-owner-identity.tsx`). Members read the same page without edit controls and can leave via `Leave Space…`.
// The Owner deletes the Space from the Danger zone. `Manage members` / `View members` open the Members page.
// Transitional: the Owner's `Transfer ownership…` button replaces the disabled `Leave Space…` note in SIGO-591.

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
  const leaveReason = useId();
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
            label="Leave Space"
            description={
              owner
                ? "You’re the Owner of this Space. The Owner can’t leave."
                : "You lose access to its Tasks. Your Bots leave with you, and their in-progress work on this Space stops."
            }
          >
            {owner ? (
              <CapsuleButton disabled aria-describedby={leaveReason}>
                Leave Space…
              </CapsuleButton>
            ) : (
              <LeaveSpaceDialog api={api} space={space} onLeft={onLeft}>
                <CapsuleButton className="text-danger">Leave Space…</CapsuleButton>
              </LeaveSpaceDialog>
            )}
          </SettingsRow>
        </SettingsGroup>
        {owner && (
          <p
            id={leaveReason}
            role="note"
            className="m-0 ml-3 flex items-center gap-1.5 text-label text-fg-muted"
          >
            <Info aria-hidden="true" className="size-3" />
            To stop using this Space, delete it below. Transferring ownership isn’t available yet.
          </p>
        )}
      </SettingsSection>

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
