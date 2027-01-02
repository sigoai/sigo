import { WORKSPACE_ERROR_CODES, type Workspace } from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  useUpdateWorkspace,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useState, type KeyboardEvent } from "react";

import { Input, SettingsGroup, SettingsRow, SettingsSection } from "../../ui/index.ts";
import { useWorkspaceAddress, WorkspaceAddressField } from "./workspace-address-field.tsx";
import { WorkspaceColorRadios } from "./workspace-color-radios.tsx";
import {
  ownedWorkspaceKeys,
  WORKSPACE_KEY_HELP,
  workspaceFailureMessage,
  workspaceKeyProblem,
  workspaceKeyProblemMessage,
} from "./workspace-copy.ts";

// The Owner's editable name, Workspace key, URL, and color in Workspace settings > General (board DeskWorkspaceGeneral). Text fields
// save on Enter or when they lose focus, a color saves on click, and each save sends only the changed field with the
// version last seen, so a concurrent change answers VERSION_CONFLICT and the page shows the latest values instead of
// overwriting them.

type Notice = { kind: "conflict" } | { kind: "failure"; message: string };
type Change = Partial<Pick<Workspace, "name" | "key" | "color" | "address">>;

/** Drafts for the text fields, reset to the server's values whenever a new version of the Workspace arrives. */
function useDrafts(workspace: Workspace) {
  const [synced, setSynced] = useState(workspace.version);
  const [name, setName] = useState(workspace.name);
  const [key, setKey] = useState(workspace.key);
  if (synced !== workspace.version) {
    setSynced(workspace.version);
    setName(workspace.name);
    setKey(workspace.key);
  }
  return { name, setName, key, setKey };
}

/** Saves one change at the version last seen and tracks what the page should say about the outcome. */
function useSaveWorkspace(api: WorkspacesApi, workspace: Workspace) {
  const update = useUpdateWorkspace(api);
  const address = useWorkspaceAddress(api, workspace.address, workspace);
  const [serverTaken, setServerTaken] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);

  async function save(change: Change) {
    const unchanged =
      (change.name ?? workspace.name) === workspace.name &&
      (change.address ?? workspace.address) === workspace.address &&
      (change.key ?? workspace.key) === workspace.key &&
      (change.color ?? workspace.color) === workspace.color;
    if (unchanged) return;
    setNotice(undefined);
    try {
      await update.mutateAsync({ id: workspace.id, version: workspace.version, ...change });
    } catch (error) {
      const code = workspaceErrorCode(error);
      if (code === WORKSPACE_ERROR_CODES.addressTaken) address.reportConflict(error);
      else if (code === WORKSPACE_ERROR_CODES.keyTaken && change.key) setServerTaken(change.key);
      else if (code === WORKSPACE_ERROR_CODES.versionConflict) setNotice({ kind: "conflict" });
      else setNotice({ kind: "failure", message: workspaceFailureMessage(error, "change") });
    }
  }

  return { address, save, saving: update.isPending, serverTaken, setServerTaken, notice };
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
  workspace,
  workspaces,
}: {
  api: WorkspacesApi;
  workspace: Workspace;
  workspaces: readonly Workspace[];
}) {
  const { address, save, saving, serverTaken, setServerTaken, notice } = useSaveWorkspace(
    api,
    workspace,
  );
  const drafts = useDrafts(workspace);
  const key = drafts.key;
  const keyProblem =
    key === workspace.key
      ? undefined
      : workspaceKeyProblem(key, ownedWorkspaceKeys(workspaces, workspace.id), serverTaken);

  function commitName() {
    const name = drafts.name.trim();
    if (name === "") drafts.setName(workspace.name);
    else void save({ name });
  }

  function commitKey() {
    if (!keyProblem) void save({ key });
  }

  return (
    <SettingsSection title="Workspace" aria-label="Workspace" aria-busy={saving}>
      {notice && (
        <p role="alert" className="m-0 ml-3 text-label text-danger">
          {notice.kind === "conflict"
            ? "This Workspace was changed somewhere else. Showing the latest values."
            : notice.message}
        </p>
      )}
      <SettingsGroup>
        <SettingsRow label="Name" htmlFor="workspace-settings-name">
          <Input
            id="workspace-settings-name"
            aria-label="Workspace name"
            maxLength={64}
            value={drafts.name}
            readOnly={saving}
            onChange={(event) => drafts.setName(event.target.value)}
            onBlur={commitName}
            onKeyDown={onEnter(commitName)}
            className="h-7 w-60 rounded-capsule bg-surface-card px-2.5 text-body"
          />
        </SettingsRow>
        <WorkspaceKeyRow
          value={key}
          error={keyProblem && workspaceKeyProblemMessage(keyProblem, key)}
          saving={saving}
          onChange={(next) => {
            drafts.setKey(next);
            setServerTaken(undefined);
          }}
          onCommit={commitKey}
        />
        <div className="px-3 py-2">
          <WorkspaceAddressField
            api={api}
            address={address}
            disabled={saving}
            onCommit={() => void save({ address: address.value })}
          />
        </div>
        <SettingsRow label="Color">
          <WorkspaceColorRadios
            aria-label="Workspace color"
            value={workspace.color}
            disabled={saving}
            onChange={(color) => void save({ color })}
          />
        </SettingsRow>
      </SettingsGroup>
    </SettingsSection>
  );
}

function WorkspaceKeyRow({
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
      label="Workspace key"
      htmlFor="workspace-settings-key"
      className="min-h-16.5 items-start"
      description={
        <>
          <span className="block">{WORKSPACE_KEY_HELP}</span>
          {error && (
            <span role="alert" className="block text-danger">
              {error}
            </span>
          )}
        </>
      }
    >
      <Input
        id="workspace-settings-key"
        aria-label="Workspace key"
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
