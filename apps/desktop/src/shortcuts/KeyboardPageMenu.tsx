import { SHORTCUT_COMMAND_COPY } from "@sigo/commands";
import { MAXIMUM_KEYBOARD_BACKUP_BYTES } from "@sigo/keymap";
import { type Accessor, Picker, signal } from "nsh";
import { pickSavePath } from "nsh/desktop";
import { type ShortcutsSnapshot, SigoShortcuts } from "sigo-native";

import {
  Dialog,
  SettingsButton,
  SettingsDialogBody,
  SettingsMenuButton,
  showAlertDialog,
} from "../ui/index.ts";
import { previewKeyboardBackupImport } from "./shortcut-diagnostics.ts";
import { ShortcutTestDialog } from "./ShortcutTestDialog.tsx";

const BACKUP_FILTERS = [{ name: "JSON", extensions: ["json"] }];

async function exportShortcuts() {
  const path = await pickSavePath({ fileName: "sigo-keyboard.json", filters: BACKUP_FILTERS });
  if (path) await SigoShortcuts.exportPreferences(path);
}

async function importShortcuts() {
  const [picked] = await Picker.pickFiles({
    filters: BACKUP_FILTERS,
    maxSize: MAXIMUM_KEYBOARD_BACKUP_BYTES,
  });
  if (!picked) return;
  const preview = previewKeyboardBackupImport(picked.file ? await picked.file.text() : "");
  if (preview.status !== "ready" || !preview.preferences) {
    throw new Error(`${picked.name} isn't a keyboard backup this version of Sigo can read.`);
  }
  if (preview.conflictActions.length > 0) {
    const names = preview.conflictActions.map((id) => SHORTCUT_COMMAND_COPY[id][0]).join(", ");
    throw new Error(`These shortcuts in ${picked.name} share a key: ${names}.`);
  }
  await SigoShortcuts.savePreferences(JSON.stringify(preview.preferences));
}

function attempt(title: string, step: () => Promise<unknown>) {
  step().catch((error: unknown) =>
    showAlertDialog({
      title,
      description: error instanceof Error ? error.message : String(error),
      actions: [{ id: "ok", label: "OK", role: "cancel" }],
    }),
  );
}

/** Rare things on the Keyboard page, behind the dots in its header. */
export function KeyboardPageMenu(props: { readonly shortcuts: Accessor<ShortcutsSnapshot> }) {
  const testing = signal(false);
  const restoring = signal(false);

  return (
    <>
      <SettingsMenuButton
        testID="keyboard-more"
        accessibilityLabel="More"
        menuId="keyboard-more"
        items={() => [
          { id: "test", label: "Test a shortcut…", onSelect: () => testing.set(true) },
          {
            id: "export",
            label: "Export…",
            onSelect: () => attempt("Couldn't export your shortcuts", exportShortcuts),
          },
          {
            id: "import",
            label: "Import…",
            onSelect: () => attempt("Nothing was imported", importShortcuts),
          },
          { id: "restore", label: "Restore defaults…", onSelect: () => restoring.set(true) },
        ]}
      />
      {() =>
        testing() ? (
          <ShortcutTestDialog shortcuts={props.shortcuts} onClose={() => testing.set(false)} />
        ) : null
      }
      {() =>
        restoring() ? (
          <Dialog
            open
            size="confirm"
            role="alertdialog"
            closeOnEscape
            accessibilityLabel="Restore default shortcuts?"
            testID="keyboard-restore-dialog"
            onOpenChange={({ open }) => {
              if (!open) restoring.set(false);
            }}
          >
            <SettingsDialogBody
              title="Restore default shortcuts?"
              description="Every shortcut goes back to how Sigo shipped. The key you tested for leaving a terminal stays."
              actions={
                <>
                  <SettingsButton inset label="Cancel" onPress={() => restoring.set(false)} />
                  <SettingsButton
                    testID="keyboard-restore-confirm"
                    variant="danger"
                    label="Restore"
                    onPress={() => {
                      attempt("Couldn't restore the defaults", () => SigoShortcuts.resetAll());
                      restoring.set(false);
                    }}
                  />
                </>
              }
            />
          </Dialog>
        ) : null
      }
    </>
  );
}
