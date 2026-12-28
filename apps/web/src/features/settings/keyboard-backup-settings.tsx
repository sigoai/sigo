import {
  parseKeyboardPreferencesBackup,
  terminalExitLabel,
  webKeyboardHost,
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
import { downloadFile } from "../../ui/lib/download-file.ts";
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
  malformed: "Saved keyboard settings are corrupted, so the default shortcuts are in use",
  version:
    "Saved keyboard settings use an unsupported version, so the default shortcuts are in use",
  scope: "Saved keyboard settings don't match this platform, so the default shortcuts are in use",
  size: "Saved keyboard settings are too large, so the default shortcuts are in use",
  unavailable: "Couldn't read local keyboard settings, so the default shortcuts are in use",
};

type Feedback = {
  readonly text: string;
  readonly error?: boolean;
  readonly row: "backup" | "restore";
};

function FeedbackLine({ feedback }: { feedback: Feedback }) {
  return (
    <span
      role={feedback.error ? "alert" : "status"}
      className={feedback.error ? "block text-danger" : "block"}
    >
      {feedback.text}
    </span>
  );
}

/**
 * Advanced > "Back up shortcuts" (Export, Import…) and "Restore defaults" (Restore…, which confirms) as two rows
 * (DeskKeyboardSettings, decision 0165).
 */
export function KeyboardBackupSettings({ host }: { host: KeyboardPreferences["host"] }) {
  const status = useShortcutPreferenceStatus(host);
  const warning = status === "ready" || status === "missing" ? undefined : storageWarnings[status];
  const [feedback, setFeedback] = useState<Feedback>();
  const coordinated = canCoordinateKeyboardPreferences();
  const mac = webKeyboardHost(navigator.userAgent).platform === "macos";

  function exportBackup() {
    const { current, stored } = readKeyboardPreferencesSnapshot(host);
    if (stored.status === "unavailable" || stored.status === "invalid") {
      setFeedback({
        text: "Couldn't export saved keyboard settings. Fix the storage error first",
        error: true,
        row: "backup",
      });
      return;
    }
    const backup = JSON.stringify(createKeyboardPreferencesBackup(current));
    if (parseKeyboardPreferencesBackup(backup).status !== "ready") {
      setFeedback({
        text: "These settings can't make a file that imports again",
        error: true,
        row: "backup",
      });
      return;
    }
    downloadFile(
      backup,
      `sigo-keyboard-${host}-${current.platform}.json`,
      "application/json;charset=utf-8",
    );
    setFeedback({ text: "Started downloading keyboard settings", row: "backup" });
  }

  const backupNote = Boolean(warning) || feedback?.row === "backup";
  return (
    <>
      <SettingsRow
        label="Back up shortcuts"
        description={
          <>
            {warning && <span className="block text-danger">{warning}</span>}
            {!coordinated && (
              <span className="block">
                This {host === "web" ? "browser" : "app"} can't coordinate saves across windows, so
                Import and Restore defaults are off.{" "}
                {host === "web"
                  ? "You can still export, save single settings, and calibrate the exit key"
                  : "You can still export and save single settings"}
              </span>
            )}
            {feedback?.row === "backup" && <FeedbackLine feedback={feedback} />}
            {!backupNote &&
              coordinated &&
              "Save them to a file, or load a file from another computer"}
          </>
        }
      >
        <Button type="button" variant="secondary" size="small" onClick={exportBackup}>
          Export
        </Button>
        <KeyboardImportDialog
          host={host}
          onOpen={() => setFeedback(undefined)}
          onApplied={() =>
            setFeedback({ text: "Imported keyboard settings applied", row: "backup" })
          }
        />
      </SettingsRow>
      <SettingsRow
        label="Restore defaults"
        description={
          feedback?.row === "restore" ? (
            <FeedbackLine feedback={feedback} />
          ) : mac ? (
            "Shortcuts, copy on select, and the Option keys go back to how they shipped"
          ) : (
            "Shortcuts and copy on select go back to how they shipped"
          )
        }
      >
        <KeyboardRestoreDialog
          host={host}
          onOpen={() => setFeedback(undefined)}
          onRestored={() =>
            setFeedback({
              text: "Default keyboard settings restored for this device",
              row: "restore",
            })
          }
        />
      </SettingsRow>
    </>
  );
}

/** "Restore…" confirms in an alert dialog with a destructive "Restore defaults" (decisions 0143, 0165). */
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
          className="text-danger"
          disabled={!canCoordinateKeyboardPreferences()}
        >
          Restore…
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent data-workbench-settings="" className={COMPACT_CONFIRM_CLASS.content}>
        <AlertDialogHeader className={COMPACT_CONFIRM_CLASS.header}>
          <AlertDialogTitle className={COMPACT_CONFIRM_CLASS.title}>
            Restore all defaults?
          </AlertDialogTitle>
          <AlertDialogDescription className={COMPACT_CONFIRM_CLASS.description}>
            {current?.platform === "macos"
              ? "Default shortcuts come back for this device and computer, copy on select turns off, and both Option keys go back to typing characters."
              : "Default shortcuts come back for this device and computer, and copy on select turns off."}{" "}
            {exit}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {snapshot?.stored.status === "invalid" && (
          <p className="m-0 text-label leading-4.5 text-fg-muted">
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
