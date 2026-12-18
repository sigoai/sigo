import {
  parseKeyboardPreferencesBackup,
  terminalExitLabel,
  type KeyboardPreferences,
} from "@sigo/keymap";
import { useState } from "react";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  COMPACT_CONFIRM_CLASS,
  SettingsRow,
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

/** Advanced > "Backup and restore" row (DeskKeyboardSettings): Export, Import... and Restore defaults..., which confirms. */
export function KeyboardBackupSettings({ host }: { host: KeyboardPreferences["host"] }) {
  const status = useShortcutPreferenceStatus(host);
  const warning = status === "ready" || status === "missing" ? undefined : storageWarnings[status];
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const coordinated = canCoordinateKeyboardPreferences();

  function exportBackup() {
    const { current, stored } = readKeyboardPreferencesSnapshot(host);
    if (stored.status === "unavailable" || stored.status === "invalid") {
      setFeedback({
        text: "Could not export saved keyboard configuration. Resolve the storage error first.",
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
    <SettingsRow
      label="Backup and restore"
      description={
        <>
          {warning && <span className="block text-danger">{warning}</span>}
          {!coordinated && (
            <span className="block">
              The current host cannot coordinate saves across multiple windows, so Import and
              Restore defaults are off.{" "}
              {host === "web"
                ? "You can still export, save single settings, and calibrate the exit key."
                : "You can still export and save single settings."}
            </span>
          )}
          {feedback && (
            <span
              role={feedback.error ? "alert" : "status"}
              className={feedback.error ? "block text-danger" : "block"}
            >
              {feedback.text}
            </span>
          )}
          {!warning && coordinated && !feedback && "Keyboard settings for this device and host"}
        </>
      }
    >
      <Button type="button" variant="secondary" size="small" onClick={exportBackup}>
        Export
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
    </SettingsRow>
  );
}

/** "Restore defaults..." confirms in an alert dialog with a destructive "Restore defaults" (decision 0143). */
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
  const exit = current?.terminalExit
    ? `Your calibrated exit key ${terminalExitLabel(current.terminalExit)} stays.`
    : host === "desktop"
      ? "You can still exit terminal input with Shift+Escape."
      : "You can test and save an exit key again in Shortcuts.";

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
    <AlertDialog
      open={snapshot !== undefined}
      onOpenChange={(open) => {
        if (saving) return;
        setError(undefined);
        if (open) onOpen();
        setSnapshot(open ? readKeyboardPreferencesSnapshot(host) : undefined);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="small"
          className="bg-surface-group text-danger hover:bg-surface-group"
          disabled={!canCoordinateKeyboardPreferences()}
        >
          Restore defaults...
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent data-workbench-settings="" className={COMPACT_CONFIRM_CLASS.content}>
        <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
          <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>
            Restore all defaults?
          </AlertDialogTitle>
          <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
            {current?.platform === "macos"
              ? "Default shortcuts come back for this device and host, copy on select turns off, and the Option key goes back to native."
              : "Default shortcuts come back for this device and host, and copy on select turns off."}{" "}
            {exit}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {snapshot?.stored.status === "invalid" && (
          <p className="m-0 text-body-sm text-fg-muted">
            This replaces the current unreadable configuration.
          </p>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter className={COMPACT_CONFIRM_CLASS.footer}>
          <AlertDialogCancel size="small" disabled={saving}>
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            size="small"
            loading={saving}
            onClick={() => void restore()}
          >
            Restore defaults
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
