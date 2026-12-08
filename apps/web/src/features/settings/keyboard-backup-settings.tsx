import {
  parseKeyboardPreferencesBackup,
  terminalExitLabel,
  type KeyboardPreferences,
} from "@sigo/keymap";
import { useState } from "react";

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
  SettingsGroup,
  SettingsSection,
} from "../../ui/index.ts";
import { downloadFile } from "../../ui/lib/csv.ts";
import {
  createKeyboardPreferencesBackup,
  keyboardPreferenceSaveError,
} from "./keyboard-backup-plan.ts";
import { KeyboardImportDialog } from "./keyboard-import-dialog.tsx";
import {
  canCoordinateKeyboardPreferences,
  readKeyboardPreferencesSnapshot,
  restoreKeyboardPreferences,
  useShortcutPreferenceStatus,
} from "./terminal-keyboard-preferences.ts";

const storageWarnings = {
  malformed: "Saved keyboard settings are corrupted; using default bindings.",
  version: "Saved keyboard settings use an unsupported version; using default bindings.",
  scope: "Saved keyboard settings do not match this platform or host; using default bindings.",
  size: "Saved keyboard settings exceed the size limit; using default bindings.",
  unavailable: "Could not read local keyboard settings; using default bindings.",
};

export function KeyboardBackupSettings({ host }: { host: KeyboardPreferences["host"] }) {
  const status = useShortcutPreferenceStatus(host);
  const warning = status === "ready" || status === "missing" ? undefined : storageWarnings[status];
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();

  function exportBackup() {
    const { current, stored } = readKeyboardPreferencesSnapshot(host);
    if (stored.status === "unavailable" || stored.status === "invalid") {
      setFeedback({
        text: "Could not export saved keyboard configuration. Resolve the storage error above first.",
        error: true,
      });
      return;
    }
    const backup = JSON.stringify(createKeyboardPreferencesBackup(current));
    if (parseKeyboardPreferencesBackup(backup).status !== "ready") {
      setFeedback({
        text: "Current configuration cannot produce an importable backup.",
        error: true,
      });
      return;
    }
    downloadFile(
      backup,
      `sigo-keyboard-${host}-${current.platform}.json`,
      "application/json;charset=utf-8",
    );
    setFeedback({ text: "Started downloading keyboard configuration." });
  }

  return (
    <SettingsSection title="Backup and restore">
      <SettingsGroup className="gap-3 p-panel-p">
        {warning && (
          <Alert variant="destructive">
            <AlertDescription>{warning}</AlertDescription>
          </Alert>
        )}
        {!canCoordinateKeyboardPreferences() && (
          <Alert>
            <AlertDescription>
              The current host cannot coordinate saves across multiple windows. Import and restore
              all are temporarily unavailable.{" "}
              {host === "web"
                ? "You can still export configuration, save individual settings, and calibrate the exit key."
                : "You can still export configuration and save individual settings."}
            </AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" size="small" onClick={exportBackup}>
            Export configuration
          </Button>
          <KeyboardImportDialog
            host={host}
            onOpen={() => setFeedback(undefined)}
            onApplied={() => setFeedback({ text: "Imported keyboard configuration applied." })}
          />
          <KeyboardRestoreDialog
            host={host}
            onOpen={() => setFeedback(undefined)}
            onRestored={() =>
              setFeedback({ text: "Default keyboard settings restored for this device." })
            }
          />
        </div>
        {feedback?.error ? (
          <Alert variant="destructive">
            <AlertDescription>{feedback.text}</AlertDescription>
          </Alert>
        ) : (
          <p role="status" className="m-0 text-body-sm text-fg-muted empty:hidden">
            {feedback?.text}
          </p>
        )}
      </SettingsGroup>
    </SettingsSection>
  );
}

function KeyboardRestoreDialog({
  host,
  onOpen,
  onRestored,
}: {
  host: KeyboardPreferences["host"];
  onOpen: () => void;
  onRestored: () => void;
}) {
  const [snapshot, setSnapshot] = useState<ReturnType<typeof readKeyboardPreferencesSnapshot>>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const current = snapshot?.current;

  async function restore() {
    if (!snapshot || saving) return;
    setSaving(true);
    const result = await restoreKeyboardPreferences(snapshot);
    setSaving(false);
    if (result === "saved") {
      setSnapshot(undefined);
      onRestored();
    } else {
      setError(keyboardPreferenceSaveError[result]);
    }
  }

  return (
    <Dialog
      open={snapshot !== undefined}
      onOpenChange={(open) => {
        if (saving) return;
        setError(undefined);
        if (open) onOpen();
        setSnapshot(open ? readKeyboardPreferencesSnapshot(host) : undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="small"
          disabled={!canCoordinateKeyboardPreferences()}
        >
          Restore all defaults
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Restore all defaults</DialogTitle>
          <DialogDescription>
            Restores default shortcuts for this device and host, turns off copy on select
            {current?.platform === "macos" && ", and restores native Option input"}.
          </DialogDescription>
        </DialogHeader>
        {snapshot?.stored.status === "invalid" && (
          <p className="m-0 text-body-sm text-fg-muted">
            Confirming will replace the current unreadable configuration.
          </p>
        )}
        <p className="m-0 text-body-sm text-fg-muted">
          {current?.terminalExit
            ? `Keeps this device's calibrated exit combination ${terminalExitLabel(current.terminalExit)}.`
            : host === "desktop"
              ? "You can still exit terminal input with Shift+Escape."
              : "You can test and save an exit combination in Shortcuts settings."}
        </p>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={saving}>
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" loading={saving} onClick={() => void restore()}>
            Confirm restore all
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
