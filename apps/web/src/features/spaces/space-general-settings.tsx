import { isValidSpaceKey, type Space, type SpaceColor } from "@sigo/spaces/contract";
import { spaceErrorCode, useUpdateSpace, type SpacesApi } from "@sigo/spaces/headless";
import { Info, Lock, Users } from "lucide-react";
import { useId, useState, type ComponentProps, type KeyboardEvent } from "react";

import { Button, cn, Input, SettingsGroup, SettingsRow, SettingsSection } from "../../ui/index.ts";
import { SPACE_SWATCH, SpaceColorRadios } from "./space-color-radios.tsx";
import { DeleteSpaceDialog } from "./space-delete-dialog.tsx";

// Space settings > General (board DeskBoardGeneral, decision 0074). The Owner edits the name, Space key, and color in
// place: text fields save on Enter or when they lose focus, a color saves on click, and each save carries the version
// last seen so a concurrent change answers VERSION_CONFLICT and the page shows the latest values instead of overwriting
// them. Members read the same page without edit controls. The Owner deletes the Space from the Danger zone.
// Transitional: Members and Leave Space have no API yet, so those buttons render disabled.

const FAILURES: Record<string, string> = {
  ENTITLEMENT_REQUIRED: "Changing Spaces needs a subscription on this Service.",
  OWNER_ONLY: "Only the Space Owner can change this Space.",
  NOT_FOUND: "This Space no longer exists.",
};

type Notice = { kind: "conflict" } | { kind: "failure"; message: string };
type Change = Partial<Pick<Space, "name" | "key" | "color">>;

function colorName(color: SpaceColor): string {
  return `Color ${color.slice("tile-".length)}`;
}

export function SpaceGeneralSettings({
  api,
  space,
  spaces,
  onDeleted,
}: {
  api: SpacesApi;
  space: Space;
  spaces: readonly Space[];
  /** Runs after the Owner deleted this Space. */
  onDeleted: () => void;
}) {
  const owner = space.role === "owner";
  const leaveReason = useId();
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
            <CapsuleButton disabled>{owner ? "Manage members" : "View members"}</CapsuleButton>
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
            <CapsuleButton disabled {...(owner && { "aria-describedby": leaveReason })}>
              Leave Space…
            </CapsuleButton>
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
        <SettingsRow
          label="Space key"
          description="2–5 letters, A–Z. Tasks show the new key, for example PAY-41 becomes PMT-41. Links and mentions with old numbers keep working."
          className="items-start"
        >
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

/** Drafts for the text fields, reset to the server's values whenever a new version of the Space arrives. */
function useDrafts(space: Space) {
  const [synced, setSynced] = useState(space.version);
  const [name, setName] = useState(space.name);
  const [key, setKey] = useState(space.key);
  if (synced !== space.version) {
    setSynced(space.version);
    setName(space.name);
    setKey(space.key);
  }
  return { name, setName, key, setKey };
}

/** Runs `commit` on Enter, except while an IME composition is in progress. */
function onEnter(commit: () => void) {
  return (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    commit();
  };
}

function OwnerIdentity({
  api,
  space,
  spaces,
}: {
  api: SpacesApi;
  space: Space;
  spaces: readonly Space[];
}) {
  const update = useUpdateSpace(api);
  const drafts = useDrafts(space);
  const [serverTaken, setServerTaken] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  const otherKeys = new Set(
    spaces.filter(({ id, role }) => id !== space.id && role === "owner").map(({ key }) => key),
  );
  const key = drafts.key;
  const keyInvalid = key !== space.key && !isValidSpaceKey(key);
  const keyTaken = !keyInvalid && key !== space.key && (otherKeys.has(key) || key === serverTaken);
  const saving = update.isPending;

  async function save(change: Change) {
    const unchanged =
      (change.name ?? space.name) === space.name &&
      (change.key ?? space.key) === space.key &&
      (change.color ?? space.color) === space.color;
    if (unchanged) return;
    setNotice(undefined);
    try {
      await update.mutateAsync({ id: space.id, version: space.version, ...change });
    } catch (error) {
      const code = spaceErrorCode(error);
      if (code === "SPACE_KEY_TAKEN" && change.key) setServerTaken(change.key);
      else if (code === "VERSION_CONFLICT") setNotice({ kind: "conflict" });
      else {
        const message = (code && FAILURES[code]) ?? "Could not save the change. Try again.";
        setNotice({ kind: "failure", message });
      }
    }
  }

  function commitName() {
    const name = drafts.name.trim();
    if (name === "") drafts.setName(space.name);
    else void save({ name });
  }

  function commitKey() {
    if (isValidSpaceKey(key) && !keyTaken) void save({ key });
  }

  let keyError: string | undefined;
  if (keyInvalid) keyError = "Use 2–5 letters, A–Z.";
  else if (keyTaken) keyError = `You already use ${key} for another Space or as a former key.`;

  return (
    <SettingsSection title="Space" aria-label="Space" aria-busy={saving}>
      {notice && (
        <p role="alert" className="m-0 ml-3 text-label text-danger">
          {notice.kind === "conflict"
            ? "This Space was changed somewhere else. Showing the latest values."
            : notice.message}
        </p>
      )}
      <SettingsGroup>
        <SettingsRow label="Name" htmlFor="space-settings-name">
          <Input
            id="space-settings-name"
            aria-label="Space name"
            maxLength={64}
            value={drafts.name}
            readOnly={saving}
            onChange={(event) => drafts.setName(event.target.value)}
            onBlur={commitName}
            onKeyDown={onEnter(commitName)}
            className="h-7 w-60 rounded-capsule bg-surface-card px-2.5 text-body"
          />
        </SettingsRow>
        <SettingsRow
          label="Space key"
          htmlFor="space-settings-key"
          className="min-h-16.5 items-start"
          description={
            <>
              <span className="block">
                2–5 letters, A–Z. Tasks show the new key, for example PAY-41 becomes PMT-41. Links
                and mentions with old numbers keep working.
              </span>
              {keyError && (
                <span role="alert" className="block text-danger">
                  {keyError}
                </span>
              )}
            </>
          }
        >
          <Input
            id="space-settings-key"
            aria-label="Space key"
            aria-invalid={keyError ? true : undefined}
            autoCapitalize="characters"
            spellCheck={false}
            value={key}
            readOnly={saving}
            destructive={Boolean(keyError)}
            onChange={(event) => {
              drafts.setKey(event.target.value.toUpperCase());
              setServerTaken(undefined);
            }}
            onBlur={commitKey}
            onKeyDown={onEnter(commitKey)}
            className="h-7 w-24 rounded-capsule bg-surface-card px-2.5 font-mono text-label tracking-wide"
          />
        </SettingsRow>
        <SettingsRow label="Color">
          <SpaceColorRadios
            aria-label="Space color"
            value={space.color}
            disabled={saving}
            onChange={(color) => void save({ color })}
          />
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}
