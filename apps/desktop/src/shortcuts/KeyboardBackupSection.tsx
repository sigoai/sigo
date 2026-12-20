import { SHORTCUT_COMMAND_COPY } from "@sigo/commands";
import type { KeyboardPreferences } from "@sigo/keymap";
import { type Accessor, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { SigoShortcuts } from "sigo-native";

import { previewKeyboardBackupImport } from "./shortcut-diagnostics.ts";

export interface KeyboardBackupSectionProps {
  readonly preferences: Accessor<KeyboardPreferences>;
  readonly onApply: (next: KeyboardPreferences, message: string) => void;
  readonly onRestored: (message: string) => void;
}

/**
 * Backup export/import and Restore defaults dialog for Keyboard Settings (`DP-113`).
 */
export function KeyboardBackupSection(props: KeyboardBackupSectionProps) {
  const importOpen = signal(false);
  const importDraft = signal("");
  const exportPreview = signal("");
  const restoreDialogOpen = signal(false);

  return (
    <View class="gap-2">
      <View class="gap-2 rounded-(--radius-card) bg-surface-group p-2">
        <View>
          <Text class="text-fg">Backup and restore</Text>
          <Text class="text-fg-muted">Keyboard settings for this device and host</Text>
        </View>
        <View class="flex-row items-center gap-2">
          <View
            testID="keyboard-export"
            role="button"
            class="rounded-(--radius-capsule) bg-fill-regular px-3 py-1"
            onPress={() => exportPreview.set(JSON.stringify(props.preferences(), null, 2))}
          >
            <Text class="text-fg">Export</Text>
          </View>
          <View
            testID="keyboard-import-open"
            role="button"
            class="rounded-(--radius-capsule) bg-fill-regular px-3 py-1"
            onPress={() => importOpen.set(!importOpen())}
          >
            <Text class="text-fg">Import...</Text>
          </View>
          <View
            testID="keyboard-restore-open"
            role="button"
            class="rounded-(--radius-capsule) bg-fill-regular px-3 py-1"
            onPress={() => restoreDialogOpen.set(true)}
          >
            <Text class="text-danger">Restore defaults...</Text>
          </View>
        </View>
      </View>

      {() =>
        importOpen() ? (
          <View
            testID="keyboard-import-panel"
            class="gap-2 rounded-(--radius-card) border border-line-hair bg-surface-popover p-3"
          >
            <Text class="text-fg">Import keyboard configuration</Text>
            <Input
              value={importDraft()}
              placeholder="Paste exported keyboard JSON"
              onChange={({ value }) => importDraft.set(value)}
            />
            {() => {
              const preview = previewKeyboardBackupImport(importDraft());
              return (
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-fg-muted">
                    {preview.status === "ready"
                      ? preview.conflictActions.length > 0
                        ? `Conflicting actions: ${preview.conflictActions.map((c) => SHORTCUT_COMMAND_COPY[c][0]).join(", ")}`
                        : "Configuration ready to apply."
                      : `Invalid backup (${preview.status}).`}
                  </Text>
                  <View
                    testID="keyboard-import-apply"
                    role="button"
                    class="rounded-(--radius-capsule) bg-accent px-3 py-1"
                    onPress={() => {
                      if (
                        preview.status === "ready" &&
                        preview.preferences &&
                        preview.conflictActions.length === 0
                      ) {
                        props.onApply(
                          preview.preferences,
                          "Imported keyboard configuration applied.",
                        );
                        importOpen.set(false);
                      }
                    }}
                  >
                    <Text class="text-fg-on-accent">Apply configuration</Text>
                  </View>
                </View>
              );
            }}
          </View>
        ) : null
      }

      {() =>
        exportPreview() ? (
          <Text testID="keyboard-export-json" class="text-fg-muted">
            {exportPreview()}
          </Text>
        ) : null
      }

      {() =>
        restoreDialogOpen() ? (
          <View
            testID="keyboard-restore-dialog"
            role="alertdialog"
            class="gap-2 rounded-(--radius-panel) border border-line-hair bg-surface-popover p-4"
          >
            <Text class="font-semibold text-fg">Restore all defaults?</Text>
            <Text class="text-fg-muted">
              Default shortcuts come back for this device and host, copy on select turns off, and
              the Option key goes back to native. Your calibrated exit key Shift+Escape stays.
            </Text>
            <View class="flex-row items-center justify-end gap-2">
              <View
                role="button"
                class="rounded-(--radius-capsule) bg-fill-regular px-3 py-1"
                onPress={() => restoreDialogOpen.set(false)}
              >
                <Text class="text-fg">Cancel</Text>
              </View>
              <View
                testID="keyboard-restore-confirm"
                role="button"
                class="rounded-(--radius-capsule) bg-danger px-3 py-1"
                onPress={() => {
                  void SigoShortcuts.resetAll();
                  restoreDialogOpen.set(false);
                  props.onRestored("Defaults restored.");
                }}
              >
                <Text class="text-fg-on-danger">Restore defaults</Text>
              </View>
            </View>
          </View>
        ) : null
      }
    </View>
  );
}
