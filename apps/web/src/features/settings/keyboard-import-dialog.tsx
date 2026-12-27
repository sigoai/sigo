import {
  isShortcutId,
  MAXIMUM_KEYBOARD_BACKUP_BYTES,
  parseKeyboardPreferencesBackup,
  shortcutTriggerLabel,
  type KeyboardPreferences,
  type KeyboardPreferencesBackup,
} from "@sigo/keymap";
import { useEffect, useId, useRef, useState } from "react";

import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Kbd,
} from "../../ui/index.ts";
import { isKeyboardLayoutPending } from "../keyboard/keyboard-layout.ts";
import { shortcutCommandTitle } from "../keyboard/shortcut-commands.ts";
import { bindingIssueLabel, sameShortcutEnvironment } from "../keyboard/shortcut-configuration.ts";
import { readShortcutConfiguration, useShortcutConfiguration } from "../keyboard/shortcuts.ts";
import {
  canIdentifyOptionSides,
  useOptionSideCapability,
} from "../keyboard/terminal-option-keys.ts";
import { inspectKeyboardBackup, keyboardPreferenceSaveError } from "./keyboard-backup-plan.ts";
import { SettingsField } from "./settings-field.tsx";
import {
  applyKeyboardPreferencesBackup,
  canCoordinateKeyboardPreferences,
  readKeyboardPreferencesSnapshot,
} from "./terminal-keyboard-preferences.ts";

type Draft = {
  backup: KeyboardPreferencesBackup;
  excluded: ReadonlySet<string>;
  approved: ReadonlySet<string>;
};

const readError = {
  size: "File exceeds 32 KiB. Choose a smaller keyboard configuration.",
  version: "This keyboard configuration version is not supported; a v3 backup is required.",
  entries: "File exceeds 64 bindings. Reduce the entries and try again.",
  invalid: "File format does not match a keyboard backup or contains duplicate actions.",
};

const issueLabels = {
  ...bindingIssueLabel,
  "unknown-action": "Unknown action; disabled.",
  "unsupported-action": "This action is not supported on the current host; disabled.",
};

const platformLabels = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  other: "Other platform",
};
const hostLabels = { web: "Browser", desktop: "Desktop app" };
const optionLabels = {
  native: "Both sides native",
  leftAlt: "Left side only as Alt",
  rightAlt: "Right side only as Alt",
  bothAlt: "Both sides as Alt",
};

export function KeyboardImportDialog({
  host,
  onOpen,
  onApplied,
}: {
  host: KeyboardPreferences["host"];
  onOpen: () => void;
  onApplied: () => void;
}) {
  const [snapshot, setSnapshot] = useState<ReturnType<typeof readKeyboardPreferencesSnapshot>>();
  const [draft, setDraft] = useState<Draft>();
  const [feedback, setFeedback] = useState<{
    error?: string;
    reading?: true;
    stale?: true;
    saving?: true;
  }>();
  const request = useRef(0);
  const dialogRoot = useRef<HTMLDivElement>(null);
  const fileInput = useId();
  const configuration = useShortcutConfiguration();
  const optionSidesAvailable = useOptionSideCapability(host);
  const target = snapshot?.current;
  const preview =
    draft &&
    inspectKeyboardBackup(configuration, draft.backup, draft.excluded, draft.approved, {
      terminalExit: target?.terminalExit,
      optionSidesAvailable,
    });

  useEffect(() => {
    return () => {
      request.current += 1;
    };
  }, []);

  function changeOpen(open: boolean) {
    request.current += 1;
    setDraft(undefined);
    setFeedback(undefined);
    if (open) onOpen();
    setSnapshot(open ? readKeyboardPreferencesSnapshot(host) : undefined);
  }

  async function readFile(file: File) {
    const generation = ++request.current;
    setDraft(undefined);
    if (file.size > MAXIMUM_KEYBOARD_BACKUP_BYTES) {
      setFeedback({ error: readError.size });
      return;
    }
    setFeedback({ reading: true });
    try {
      const raw = await file.text();
      if (generation !== request.current) return;
      const parsed = parseKeyboardPreferencesBackup(raw);
      if (parsed.status === "ready") {
        setFeedback(undefined);
        setDraft({ backup: parsed.value, excluded: new Set(), approved: new Set() });
      } else {
        setFeedback({ error: readError[parsed.status] });
      }
    } catch {
      if (generation === request.current)
        setFeedback({ error: "Could not read file. Select a file and try again." });
    }
  }

  function changeChoice(action: string, field: "excluded" | "approved", checked: boolean) {
    setDraft((current) => {
      if (!current) return current;
      const selection = new Set(current[field]);
      if (checked) selection.add(action);
      else selection.delete(action);
      return { ...current, [field]: selection };
    });
  }

  async function apply() {
    if (!snapshot || !preview?.canApply || feedback?.saving) return;
    setFeedback({ saving: true });
    const result = await applyKeyboardPreferencesBackup(snapshot, preview.fields, () => {
      if (!dialogRoot.current?.isConnected) return false;
      const current = readShortcutConfiguration();
      return (
        !isKeyboardLayoutPending() &&
        sameShortcutEnvironment(configuration.environment, current.environment) &&
        current.supported.size === configuration.supported.size &&
        Array.from(current.supported).every((id) => configuration.supported.has(id)) &&
        canIdentifyOptionSides(host) === optionSidesAvailable
      );
    });
    if (!dialogRoot.current?.isConnected) return;
    if (result === "saved") {
      changeOpen(false);
      onApplied();
    } else {
      setFeedback({
        error: keyboardPreferenceSaveError[result],
        ...((result === "changed" || result === "preview-changed") && { stale: true }),
      });
    }
  }

  const option = preview?.fields.optionMode;
  return (
    <Dialog
      open={snapshot !== undefined}
      onOpenChange={(open) => {
        if (!feedback?.saving) changeOpen(open);
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={!canCoordinateKeyboardPreferences()}
        >
          Import…
        </Button>
      </DialogTrigger>
      <DialogContent
        data-workbench-settings=""
        ref={dialogRoot}
        size="lg"
        anchor="top"
        showCloseButton={false}
        className="max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)_auto]"
      >
        <DialogHeader>
          <DialogTitle>Import keyboard configuration</DialogTitle>
          <DialogDescription>
            Confirming replaces custom bindings for this device and host and applies compatible
            keyboard preferences.
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
          <SettingsField label="Keyboard configuration file" htmlFor={fileInput}>
            <Input
              id={fileInput}
              type="file"
              accept=".json,application/json"
              disabled={feedback?.saving}
              className="h-7.5 px-2.5 text-body"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void readFile(file);
              }}
            />
          </SettingsField>
          {feedback?.reading && (
            <p role="status" className="m-0 text-label leading-4.5">
              Reading configuration…
            </p>
          )}
          {feedback?.error && (
            <Alert variant="destructive">
              <AlertDescription>{feedback.error}</AlertDescription>
            </Alert>
          )}
          {snapshot?.stored.status === "invalid" && (
            <Alert variant="destructive">
              <AlertDescription>
                Use Restore defaults to fix the corrupted configuration before applying.
              </AlertDescription>
            </Alert>
          )}
          {snapshot?.stored.status === "unavailable" && (
            <Alert variant="destructive">
              <AlertDescription>
                Could not read local settings. Restore storage access, then reopen Import.
              </AlertDescription>
            </Alert>
          )}
          {target && draft && preview && (
            <section
              aria-label="Import preview"
              className="flex flex-col gap-2 text-label leading-4.5"
            >
              <p className="m-0">
                Source {hostLabels[draft.backup.host]} · {platformLabels[draft.backup.platform]}
                {" → "}
                Current {hostLabels[target.host]} · {platformLabels[target.platform]}
              </p>
              <p className="m-0">
                Copy on select will be {preview.fields.autoCopy ? "on" : "off"}.{" "}
                {target.terminalExit
                  ? "Local exit calibration is preserved."
                  : target.host === "web" &&
                    "You can test and save an exit combination in Shortcuts settings."}
              </p>
              {option !== undefined ? (
                <p className="m-0">Option key will be set to "{optionLabels[option]}".</p>
              ) : preview.optionUnavailable ? (
                <p className="m-0">
                  The current host has not yet identified left and right Option. Keeping current
                  setting.
                </p>
              ) : (
                (target.platform === "macos" || draft.backup.optionMode !== undefined) && (
                  <p className="m-0">
                    {draft.backup.optionMode === undefined
                      ? "Backup does not specify Option key. Keeping current setting."
                      : "This Option setting does not apply to this migration. Keeping current setting."}
                  </p>
                )
              )}
              {preview.rows.length > 0 ? (
                <ul className="m-0 list-none divide-y divide-line-hair p-0">
                  {preview.rows.map((row) => (
                    <ImportRow
                      key={row.entry.action}
                      row={row}
                      apple={configuration.environment.apple}
                      approved={draft.approved.has(row.entry.action)}
                      saving={feedback?.saving ?? false}
                      onChange={changeChoice}
                    />
                  ))}
                </ul>
              ) : (
                <p className="m-0 text-fg-muted">
                  No custom bindings. Applying uses this device's default bindings.
                </p>
              )}
              {!preview.canApply && (
                <p role="status" className="m-0 text-fg-muted">
                  {preview.rows.every(({ excluded }) => excluded)
                    ? "No importable actions. Choose another file."
                    : "Resolve conflicts and confirm program input overrides before applying."}
                </p>
              )}
            </section>
          )}
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={feedback?.saving}>
              Cancel
            </Button>
          </DialogClose>
          <Button
            type="button"
            disabled={
              !preview?.canApply ||
              feedback?.stale ||
              snapshot?.stored.status === "invalid" ||
              snapshot?.stored.status === "unavailable"
            }
            loading={feedback?.saving ?? false}
            onClick={() => void apply()}
          >
            Apply configuration
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportRow({
  row,
  apple,
  approved,
  saving,
  onChange,
}: {
  row: ReturnType<typeof inspectKeyboardBackup>["rows"][number];
  apple: boolean | undefined;
  approved: boolean;
  saving: boolean;
  onChange: (action: string, field: "excluded" | "approved", checked: boolean) => void;
}) {
  const { entry, issue, excluded, conflicts } = row;
  const { action } = entry;
  const name = isShortcutId(action) ? shortcutCommandTitle(action) : action;
  const triggers =
    entry.kind === "bind"
      ? [entry.trigger, ...(entry.aliases ?? [])]
      : entry.kind === "terminal"
        ? entry.triggers
        : [];
  const labels = new Set(triggers.map((trigger) => shortcutTriggerLabel(trigger, apple ?? false)));
  return (
    <li className="flex flex-col gap-1 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{name}</span>
        <span className="text-fg-muted">
          {entry.scope === "terminal" ? "Terminal input" : "Workbench"}
        </span>
        {entry.kind === "disabled" && <span>Disabled</span>}
        {entry.kind === "unbound" && <span>Unbound</span>}
        {entry.kind === "terminal" && <span>Pass to terminal</span>}
        {entry.kind === "bind" && entry.keepDefault && <span>Keep default binding</span>}
        {[...labels].map((label) => (
          <Kbd key={label}>{label}</Kbd>
        ))}
      </div>
      {issue && <p className="m-0 text-fg-muted">{issueLabels[issue]}</p>}
      {conflicts && (
        <p className="m-0 text-fg-muted">
          Conflicting actions: {conflicts.map((id) => shortcutCommandTitle(id)).join(", ")}
        </p>
      )}
      {(!excluded || !issue) && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            disabled={saving}
            checked={!excluded}
            onChange={(event) => onChange(action, "excluded", !event.currentTarget.checked)}
          />
          Import {name}
        </label>
      )}
      {!excluded && (issue === "confirm-program-input" || approved) && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            disabled={saving}
            checked={approved}
            onChange={(event) => onChange(action, "approved", event.currentTarget.checked)}
          />
          Confirm {name} may override program input
        </label>
      )}
    </li>
  );
}
