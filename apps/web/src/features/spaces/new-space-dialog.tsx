import {
  defaultSpaceColor,
  SPACE_ERROR_CODES,
  suggestSpaceKey,
  type Space,
  type SpaceColor,
} from "@sigo/spaces/contract";
import { spaceErrorCode, useCreateSpace, type SpacesApi } from "@sigo/spaces/headless";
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
import { SpaceColorRadios } from "./space-color-radios.tsx";
import {
  ownedSpaceKeys,
  SPACE_KEY_RULE,
  spaceFailureMessage,
  spaceKeyProblem,
  spaceKeyProblemMessage,
} from "./space-copy.ts";

// New Space dialog (board DeskNewWorkspace, decision 0087): Name, a Space key suggested from the name until edited, and the
// first unused Space color. The server stays authoritative for key conflicts (deleted Spaces and former keys included).

export function NewSpaceDialog({
  api,
  spaces,
  open,
  onOpenChange,
  onCreated,
}: {
  api: SpacesApi;
  /** Spaces the Account already belongs to: drives the key suggestion, the local conflict check, and the default color. */
  spaces: readonly Space[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (space: Space) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <NewSpaceForm
          api={api}
          spaces={spaces}
          onCancel={() => onOpenChange(false)}
          onCreated={onCreated}
        />
      )}
    </Dialog>
  );
}

function NewSpaceForm({
  api,
  spaces,
  onCancel,
  onCreated,
}: {
  api: SpacesApi;
  spaces: readonly Space[];
  onCancel: () => void;
  onCreated: (space: Space) => void;
}) {
  const navigate = useNavigate();
  const create = useCreateSpace(api);
  const nameInput = useRef<HTMLInputElement>(null);
  const ownedKeys = ownedSpaceKeys(spaces);
  const usedColors = spaces.map(({ color }) => color);
  const [name, setName] = useState("");
  const [typedKey, setTypedKey] = useState<string | undefined>(undefined);
  const [color, setColor] = useState<SpaceColor>(() => defaultSpaceColor(usedColors));
  const [serverTaken, setServerTaken] = useState<string | undefined>(undefined);
  const [limitReached, setLimitReached] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const key = typedKey ?? suggestSpaceKey(name, ownedKeys);
  const submitting = create.isPending;
  const keyProblem = spaceKeyProblem(key, ownedKeys, serverTaken);
  // An empty key is not an error yet; it only keeps Create disabled.
  const keyError = key !== "" && keyProblem !== undefined;
  const canCreate = name.trim() !== "" && !keyProblem && !submitting;
  const keyHelp =
    keyError && keyProblem
      ? spaceKeyProblemMessage(keyProblem, key)
      : `${SPACE_KEY_RULE} Unique among your Spaces. You can change it later.`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canCreate) return;
    setFailure(undefined);
    setLimitReached(false);
    try {
      onCreated(await create.mutateAsync({ name, key, color }));
    } catch (error) {
      const code = spaceErrorCode(error);
      if (code === SPACE_ERROR_CODES.keyTaken) setServerTaken(key);
      else if (code === SPACE_ERROR_CODES.limitReached) setLimitReached(true);
      else setFailure(spaceFailureMessage(error, "create"));
    }
  }

  function openPlan() {
    onCancel();
    void navigate(settingsLink("plan"));
  }

  return (
    <DialogContent
      data-slot="new-space-dialog"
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
        <header data-slot="new-space-header" className="flex items-center gap-2 pt-3.5 pr-3.5 pl-5">
          <DialogTitle className="flex-1 text-body-lg font-semibold text-fg">New Space</DialogTitle>
          <DialogDescription className="sr-only">
            Create a Space with a name, a Space key, and a color. Only you can see it until you
            invite people.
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
              aria-label="Space name"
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
              <label htmlFor="new-space-key" className="text-body font-medium text-fg">
                Space key
              </label>
              {typedKey === undefined && key !== "" && (
                <span className="text-label text-fg-subtle">Suggested from the name</span>
              )}
            </span>
            <span className="flex items-center gap-2.5">
              <Input
                id="new-space-key"
                aria-describedby="new-space-key-help"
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
              id="new-space-key-help"
              role={keyError ? "alert" : "note"}
              className={cn("text-label", keyError ? "text-danger" : "text-fg-subtle")}
            >
              {keyHelp}
            </span>
          </div>

          <ColorField value={color} used={usedColors} disabled={submitting} onChange={setColor} />
          {limitReached && (
            <LimitNotice kind="spaces" onComparePlans={openPlan} onUpgrade={openPlan} />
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
          <Button type="submit" variant="accent" disabled={!canCreate} className="h-7.5">
            {submitting && <Spinner className="size-3" />}
            {submitting ? "Creating…" : "Create Space"}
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
  value: SpaceColor;
  used: readonly string[];
  disabled: boolean;
  onChange: (color: SpaceColor) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span id="new-space-color" className="text-body font-medium text-fg">
        Color
      </span>
      <SpaceColorRadios
        aria-labelledby="new-space-color"
        value={value}
        disabled={disabled}
        onChange={onChange}
        name={(tile, index) => `Color ${index + 1}${used.includes(tile) ? "" : ", unused"}`}
      />
    </div>
  );
}
