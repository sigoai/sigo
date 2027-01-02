import {
  defaultWorkspaceColor,
  WORKSPACE_ERROR_CODES,
  suggestWorkspaceKey,
  workspaceAddressFrom,
  type Workspace,
  type WorkspaceColor,
} from "@sigo/workspaces/contract";
import {
  workspaceErrorCode,
  useCreateWorkspace,
  type WorkspacesApi,
} from "@sigo/workspaces/headless";
import { useNavigate } from "@tanstack/react-router";
import { Lock, X } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";

import {
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
  LimitNotice,
  Spinner,
} from "../../ui/index.ts";
import { settingsLink } from "../settings/settings-links.ts";
import { useWorkspaceAddress, WorkspaceAddressField } from "./workspace-address-field.tsx";
import { WorkspaceColorRadios } from "./workspace-color-radios.tsx";
import {
  ownedWorkspaceKeys,
  WORKSPACE_KEY_RULE,
  workspaceFailureMessage,
  workspaceKeyProblem,
  workspaceKeyProblemMessage,
} from "./workspace-copy.ts";

// New Workspace dialog (board DeskNewWorkspace, decision 0087): Name, a Workspace key suggested from the name until edited, and the
// first unused Workspace color. The server stays authoritative for key conflicts (deleted Workspaces and former keys included).

export function NewWorkspaceDialog({
  api,
  workspaces,
  open,
  onOpenChange,
  onCreated,
}: {
  api: WorkspacesApi;
  /** Workspaces the Account already belongs to: drives the key suggestion, the local conflict check, and the default color. */
  workspaces: readonly Workspace[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (workspace: Workspace) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <NewWorkspaceForm
          api={api}
          workspaces={workspaces}
          onCancel={() => onOpenChange(false)}
          onCreated={onCreated}
        />
      )}
    </Dialog>
  );
}

function NewWorkspaceForm({
  api,
  workspaces,
  onCancel,
  onCreated,
}: {
  api: WorkspacesApi;
  workspaces: readonly Workspace[];
  onCancel: () => void;
  onCreated: (workspace: Workspace) => void;
}) {
  const navigate = useNavigate();
  const create = useCreateWorkspace(api);
  const nameInput = useRef<HTMLInputElement>(null);
  const ownedKeys = ownedWorkspaceKeys(workspaces);
  const usedColors = workspaces.map(({ color }) => color);
  const [name, setName] = useState("");
  const [typedKey, setTypedKey] = useState<string | undefined>(undefined);
  const [color, setColor] = useState<WorkspaceColor>(() => defaultWorkspaceColor(usedColors));
  const [serverTaken, setServerTaken] = useState<string | undefined>(undefined);
  const [limitReached, setLimitReached] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const key = typedKey ?? suggestWorkspaceKey(name, ownedKeys);
  const address = useWorkspaceAddress(api, workspaceAddressFrom(name, key) ?? "");
  const submitting = create.isPending;
  const keyProblem = workspaceKeyProblem(key, ownedKeys, serverTaken);
  // An empty key is not an error yet; it only keeps Create disabled.
  const keyError = key !== "" && keyProblem !== undefined;
  const canCreate = name.trim() !== "" && !keyProblem && !submitting && address.ready;
  const keyHelp =
    keyError && keyProblem
      ? workspaceKeyProblemMessage(keyProblem, key)
      : `${WORKSPACE_KEY_RULE} Unique among your Workspaces. You can change it later.`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canCreate) return;
    setFailure(undefined);
    setLimitReached(false);
    try {
      onCreated(await create.mutateAsync({ name, key, color, address: address.value }));
    } catch (error) {
      const code = workspaceErrorCode(error);
      if (code === WORKSPACE_ERROR_CODES.addressTaken) address.reportConflict(error);
      else if (code === WORKSPACE_ERROR_CODES.keyTaken) setServerTaken(key);
      else if (code === WORKSPACE_ERROR_CODES.limitReached) setLimitReached(true);
      else setFailure(workspaceFailureMessage(error, "create"));
    }
  }

  function openPlan() {
    onCancel();
    void navigate(settingsLink("plan"));
  }

  return (
    <DialogContent
      data-slot="new-workspace-dialog"
      anchor="top"
      showCloseButton={false}
      aria-busy={submitting}
      onOpenAutoFocus={(event) => {
        // Name is focused on open (decision 0087), not the first focusable element (Close).
        event.preventDefault();
        nameInput.current?.focus();
      }}
      onEscapeKeyDown={(event) => submitting && event.preventDefault()}
      onPointerDownOutside={(event) => submitting && event.preventDefault()}
      className="gap-0 overflow-hidden p-0"
    >
      <form
        onSubmit={(event) => void submit(event)}
        className="mt-0 flex w-full max-w-none min-w-0 flex-col gap-0"
      >
        <header
          data-slot="new-workspace-header"
          className="flex items-center gap-2 pt-3.5 pr-3.5 pl-5"
        >
          <DialogTitle className="flex-1 text-body-lg font-semibold text-fg">
            New Workspace
          </DialogTitle>
          <DialogDescription className="sr-only">
            Create a Workspace with a name, a Workspace key, a URL, and a color. Only you can see it
            until you invite people.
          </DialogDescription>
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="small"
              iconOnly
              aria-label="Close"
              disabled={submitting}
              className="size-7 text-fg-subtle"
            >
              <X aria-hidden="true" className="size-3" />
            </Button>
          </DialogClose>
        </header>

        <div className="flex flex-col gap-4 px-5 pt-4 pb-5">
          <label className="flex flex-col gap-1.5">
            <span className="text-body font-medium text-fg">Name</span>
            <Input
              aria-label="Workspace name"
              ref={nameInput}
              aria-required="true"
              maxLength={64}
              placeholder="e.g. Mobile app"
              value={name}
              disabled={submitting}
              onChange={(event) => setName(event.target.value)}
              className="h-8 bg-surface-card px-2.5 text-body"
            />
          </label>

          <div className="flex flex-col gap-1.5">
            <span className="flex items-baseline gap-2">
              <label htmlFor="new-workspace-key" className="text-body font-medium text-fg">
                Workspace key
              </label>
              {typedKey === undefined && key !== "" && (
                <span className="text-label text-fg-subtle">Suggested from the name</span>
              )}
            </span>
            <span className="flex items-center gap-2.5">
              <Input
                id="new-workspace-key"
                aria-describedby="new-workspace-key-help"
                aria-invalid={keyError || undefined}
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="KEY"
                value={key}
                destructive={keyError}
                disabled={submitting}
                onChange={(event) => {
                  setTypedKey(event.target.value.toUpperCase());
                  setServerTaken(undefined);
                }}
                className="h-8 w-24 flex-none bg-surface-card px-2.5 font-mono text-label tracking-wide"
              />
              {key !== "" && !keyError && (
                <span className="text-label text-fg-subtle">
                  Tasks: {key}-1, {key}-2
                </span>
              )}
            </span>
            <span
              id="new-workspace-key-help"
              role={keyError ? "alert" : "note"}
              className={cn("text-label", keyError ? "text-danger" : "text-fg-subtle")}
            >
              {keyHelp}
            </span>
          </div>

          <WorkspaceAddressField api={api} address={address} disabled={submitting} />
          <ColorField value={color} used={usedColors} disabled={submitting} onChange={setColor} />
          {limitReached && (
            <LimitNotice kind="workspaces" onComparePlans={openPlan} onUpgrade={openPlan} />
          )}
          {failure && (
            <p role="alert" className="text-label text-danger">
              {failure}
            </p>
          )}
        </div>

        <footer className="flex items-center gap-2 border-t border-line-hair pt-3 pr-3.5 pb-3.5 pl-5">
          <span className="flex flex-1 items-center gap-1.5 text-label text-fg-subtle">
            <Lock aria-hidden="true" className="size-3" />
            Only you until you invite people
          </span>
          <Button
            type="button"
            variant="secondary"
            disabled={submitting}
            onClick={onCancel}
            className="h-7.5"
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!canCreate} className="h-7.5">
            {submitting && <Spinner className="size-3" />}
            {submitting ? "Creating…" : "Create Workspace"}
          </Button>
        </footer>
      </form>
    </DialogContent>
  );
}

function ColorField({
  value,
  used,
  disabled,
  onChange,
}: {
  value: WorkspaceColor;
  used: readonly string[];
  disabled: boolean;
  onChange: (color: WorkspaceColor) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span id="new-workspace-color" className="text-body font-medium text-fg">
        Color
      </span>
      <WorkspaceColorRadios
        aria-labelledby="new-workspace-color"
        value={value}
        disabled={disabled}
        onChange={onChange}
        name={(tile, index) => `Color ${index + 1}${used.includes(tile) ? "" : ", unused"}`}
      />
    </div>
  );
}
