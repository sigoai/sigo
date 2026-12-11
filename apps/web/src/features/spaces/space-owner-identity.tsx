import { SPACE_ERROR_CODES, type Space } from "@sigo/spaces/contract";
import { spaceErrorCode, useUpdateSpace, type SpacesApi } from "@sigo/spaces/headless";
import { useState, type KeyboardEvent } from "react";

import { Input, SettingsGroup, SettingsRow, SettingsSection } from "../../ui/index.ts";
import { SpaceColorRadios } from "./space-color-radios.tsx";
import {
  ownedSpaceKeys,
  SPACE_KEY_HELP,
  spaceFailureMessage,
  spaceKeyProblem,
  spaceKeyProblemMessage,
} from "./space-copy.ts";

// The Owner's editable name, Space key, and color in Space settings > General (board DeskWorkspaceGeneral). Text fields
// save on Enter or when they lose focus, a color saves on click, and each save sends only the changed field with the
// version last seen, so a concurrent change answers VERSION_CONFLICT and the page shows the latest values instead of
// overwriting them.

type Notice = { kind: "conflict" } | { kind: "failure"; message: string };
type Change = Partial<Pick<Space, "name" | "key" | "color">>;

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

/** Saves one change at the version last seen and tracks what the page should say about the outcome. */
function useSaveSpace(api: SpacesApi, space: Space) {
  const update = useUpdateSpace(api);
  const [serverTaken, setServerTaken] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);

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
      if (code === SPACE_ERROR_CODES.keyTaken && change.key) setServerTaken(change.key);
      else if (code === SPACE_ERROR_CODES.versionConflict) setNotice({ kind: "conflict" });
      else setNotice({ kind: "failure", message: spaceFailureMessage(error, "change") });
    }
  }

  return { save, saving: update.isPending, serverTaken, setServerTaken, notice };
}

/** Runs `commit` on Enter, except while an IME composition is in progress. */
function onEnter(commit: () => void) {
  return (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    commit();
  };
}

export function OwnerIdentity({
  api,
  space,
  spaces,
}: {
  api: SpacesApi;
  space: Space;
  spaces: readonly Space[];
}) {
  const { save, saving, serverTaken, setServerTaken, notice } = useSaveSpace(api, space);
  const drafts = useDrafts(space);
  const key = drafts.key;
  const keyProblem =
    key === space.key
      ? undefined
      : spaceKeyProblem(key, ownedSpaceKeys(spaces, space.id), serverTaken);

  function commitName() {
    const name = drafts.name.trim();
    if (name === "") drafts.setName(space.name);
    else void save({ name });
  }

  function commitKey() {
    if (!keyProblem) void save({ key });
  }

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
        <SpaceKeyRow
          value={key}
          error={keyProblem && spaceKeyProblemMessage(keyProblem, key)}
          saving={saving}
          onChange={(next) => {
            drafts.setKey(next);
            setServerTaken(undefined);
          }}
          onCommit={commitKey}
        />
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

function SpaceKeyRow({
  value,
  error,
  saving,
  onChange,
  onCommit,
}: {
  value: string;
  error: string | undefined;
  saving: boolean;
  onChange: (key: string) => void;
  onCommit: () => void;
}) {
  return (
    <SettingsRow
      label="Space key"
      htmlFor="space-settings-key"
      className="min-h-16.5 items-start"
      description={
        <>
          <span className="block">{SPACE_KEY_HELP}</span>
          {error && (
            <span role="alert" className="block text-danger">
              {error}
            </span>
          )}
        </>
      }
    >
      <Input
        id="space-settings-key"
        aria-label="Space key"
        aria-invalid={error ? true : undefined}
        autoCapitalize="characters"
        spellCheck={false}
        value={value}
        readOnly={saving}
        destructive={Boolean(error)}
        onChange={(event) => onChange(event.target.value.toUpperCase())}
        onBlur={onCommit}
        onKeyDown={onEnter(onCommit)}
        className="h-7 w-24 rounded-capsule bg-surface-card px-2.5 font-mono text-label tracking-wide"
      />
    </SettingsRow>
  );
}
