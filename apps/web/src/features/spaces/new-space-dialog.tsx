import {
  defaultSpaceColor,
  isValidSpaceKey,
  SPACE_COLORS,
  suggestSpaceKey,
  type Space,
  type SpaceColor,
} from "@sigo/spaces/contract";
import { spaceErrorCode, useCreateSpace, type SpacesApi } from "@sigo/spaces/headless";
import { Lock, X } from "lucide-react";
import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
  Spinner,
} from "../../ui/index.ts";

// New Space dialog (board DeskNewSpace, decision 0087): Name, a Space key suggested from the name until edited, and the
// first unused Space color. The server stays authoritative for key conflicts (deleted Spaces and former keys included).

const SWATCH = {
  "tile-1": "bg-fg-on-tile-1",
  "tile-2": "bg-fg-on-tile-2",
  "tile-3": "bg-fg-on-tile-3",
  "tile-4": "bg-fg-on-tile-4",
} satisfies Record<SpaceColor, string>;

const FAILURES: Record<string, string> = {
  SPACE_LIMIT_REACHED: "You have reached the limit of 100 Spaces. Delete one to create another.",
  ENTITLEMENT_REQUIRED: "Creating Spaces needs a subscription on this Service.",
};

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
  const create = useCreateSpace(api);
  const nameInput = useRef<HTMLInputElement>(null);
  const ownedKeys = new Set(spaces.filter(({ role }) => role === "owner").map(({ key }) => key));
  const usedColors = spaces.map(({ color }) => color);
  const [name, setName] = useState("");
  const [typedKey, setTypedKey] = useState<string | undefined>(undefined);
  const [color, setColor] = useState<SpaceColor>(() => defaultSpaceColor(usedColors));
  const [serverTaken, setServerTaken] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const key = typedKey ?? suggestSpaceKey(name, ownedKeys);
  const submitting = create.isPending;
  const keyInvalid = key !== "" && !isValidSpaceKey(key);
  const keyTaken = !keyInvalid && (ownedKeys.has(key) || key === serverTaken);
  const keyError = keyInvalid || keyTaken;
  const canCreate = name.trim() !== "" && isValidSpaceKey(key) && !keyTaken && !submitting;
  let keyHelp = "2–5 letters, A–Z. Unique among your Spaces. You can change it later.";
  if (keyInvalid) keyHelp = "Use 2–5 letters, A–Z.";
  else if (keyTaken) keyHelp = `You already use ${key} for another Space or as a former key.`;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canCreate) return;
    setFailure(undefined);
    try {
      onCreated(await create.mutateAsync({ name, key, color }));
    } catch (error) {
      const code = spaceErrorCode(error);
      if (code === "SPACE_KEY_TAKEN") setServerTaken(key);
      else setFailure((code && FAILURES[code]) ?? "Could not create the Space. Try again.");
    }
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
          <button
            type="button"
            aria-label="Close"
            disabled={submitting}
            onClick={onCancel}
            className="grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle transition-colors outline-none hover:bg-fill-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-not-allowed"
          >
            <X aria-hidden="true" className="size-3" />
          </button>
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

/** Four Space tile tones as a radio group with roving focus and arrow-key selection. */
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
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const index = SPACE_COLORS.indexOf(value);
    const next = SPACE_COLORS[(index + step + SPACE_COLORS.length) % SPACE_COLORS.length];
    if (!next) return;
    onChange(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-color="${next}"]`)?.focus();
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span id="new-space-color" className="text-body font-medium text-fg">
        Color
      </span>
      <div
        role="radiogroup"
        aria-labelledby="new-space-color"
        className="flex gap-1"
        onKeyDown={onKeyDown}
      >
        {SPACE_COLORS.map((tile, index) => {
          const checked = tile === value;
          return (
            <button
              key={tile}
              type="button"
              role="radio"
              data-color={tile}
              aria-checked={checked}
              aria-label={`Color ${index + 1}${used.includes(tile) ? "" : ", unused"}`}
              tabIndex={checked ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange(tile)}
              className={cn(
                "grid size-7 cursor-pointer place-items-center rounded-capsule border-0 p-0 outline-none focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-not-allowed",
                checked ? "bg-fill-selected ring-2 ring-line-control ring-inset" : "bg-transparent",
              )}
            >
              <span
                aria-hidden="true"
                className={cn("block size-3.5 rounded-tile", SWATCH[tile])}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
