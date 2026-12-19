import { SHORTCUT_COMMAND_COPY } from "@sigo/commands";
import type { KeyboardPreferences } from "@sigo/keymap";
import { type Accessor, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { SigoShortcuts } from "sigo-native";

import { previewKeyboardBackupImport } from "./shortcut-diagnostics.ts";
import type { ShortcutSurfaceTokens } from "./tokens.ts";

export interface KeyboardBackupSectionProps {
  readonly preferences: Accessor<KeyboardPreferences>;
  readonly tokens: Accessor<ShortcutSurfaceTokens>;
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
      <View
        class="gap-2 p-2"
        style={{
          backgroundColor: props.tokens().surfaceGroup,
          borderRadius: props.tokens().radiusCard,
        }}
      >
        <View>
          <Text style={{ color: props.tokens().fg }}>Backup and restore</Text>
          <Text style={{ color: props.tokens().fgMuted }}>
            Keyboard settings for this device and host
          </Text>
        </View>
        <View class="flex-row items-center gap-2">
          <View
            testID="keyboard-export"
            role="button"
            class="px-3 py-1"
            style={{
              backgroundColor: props.tokens().fillRegular,
              borderRadius: props.tokens().radiusCapsule,
            }}
            onPress={() => exportPreview.set(JSON.stringify(props.preferences(), null, 2))}
          >
            <Text style={{ color: props.tokens().fg }}>Export</Text>
          </View>
          <View
            testID="keyboard-import-open"
            role="button"
            class="px-3 py-1"
            style={{
              backgroundColor: props.tokens().fillRegular,
              borderRadius: props.tokens().radiusCapsule,
            }}
            onPress={() => importOpen.set(!importOpen())}
          >
            <Text style={{ color: props.tokens().fg }}>Import...</Text>
          </View>
          <View
            testID="keyboard-restore-open"
            role="button"
            class="px-3 py-1"
            style={{
              backgroundColor: props.tokens().fillRegular,
              borderRadius: props.tokens().radiusCapsule,
            }}
            onPress={() => restoreDialogOpen.set(true)}
          >
            <Text style={{ color: props.tokens().danger }}>Restore defaults...</Text>
          </View>
        </View>
      </View>

      {() =>
        importOpen() ? (
          <View
            testID="keyboard-import-panel"
            class="gap-2 p-3"
            style={{
              backgroundColor: props.tokens().surfacePopover,
              borderColor: props.tokens().lineHair,
              borderWidth: 1,
              borderRadius: props.tokens().radiusCard,
            }}
          >
            <Text style={{ color: props.tokens().fg }}>Import keyboard configuration</Text>
            <Input
              value={importDraft()}
              placeholder="Paste exported keyboard JSON"
              onChange={({ value }) => importDraft.set(value)}
            />
            {() => {
              const preview = previewKeyboardBackupImport(importDraft());
              return (
                <View class="flex-row items-center justify-between gap-2">
                  <Text style={{ color: props.tokens().fgMuted }}>
                    {preview.status === "ready"
                      ? preview.conflictActions.length > 0
                        ? `Conflicting actions: ${preview.conflictActions.map((c) => SHORTCUT_COMMAND_COPY[c][0]).join(", ")}`
                        : "Configuration ready to apply."
                      : `Invalid backup (${preview.status}).`}
                  </Text>
                  <View
                    testID="keyboard-import-apply"
                    role="button"
                    class="px-3 py-1"
                    style={{
                      backgroundColor: props.tokens().accent,
                      borderRadius: props.tokens().radiusCapsule,
                    }}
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
                    <Text style={{ color: props.tokens().fgOnAccent }}>Apply configuration</Text>
                  </View>
                </View>
              );
            }}
          </View>
        ) : null
      }

      {() =>
        exportPreview() ? (
          <Text testID="keyboard-export-json" style={{ color: props.tokens().fgMuted }}>
            {exportPreview()}
          </Text>
        ) : null
      }

      {() =>
        restoreDialogOpen() ? (
          <View
            testID="keyboard-restore-dialog"
            role="alertdialog"
            class="gap-2 p-4"
            style={{
              backgroundColor: props.tokens().surfacePopover,
              borderColor: props.tokens().lineHair,
              borderWidth: 1,
              borderRadius: props.tokens().radiusPanel,
            }}
          >
            <Text class="font-semibold" style={{ color: props.tokens().fg }}>
              Restore all defaults?
            </Text>
            <Text style={{ color: props.tokens().fgMuted }}>
              Default shortcuts come back for this device and host, copy on select turns off, and
              the Option key goes back to native. Your calibrated exit key Shift+Escape stays.
            </Text>
            <View class="flex-row items-center justify-end gap-2">
              <View
                role="button"
                class="px-3 py-1"
                style={{
                  backgroundColor: props.tokens().fillRegular,
                  borderRadius: props.tokens().radiusCapsule,
                }}
                onPress={() => restoreDialogOpen.set(false)}
              >
                <Text style={{ color: props.tokens().fg }}>Cancel</Text>
              </View>
              <View
                testID="keyboard-restore-confirm"
                role="button"
                class="px-3 py-1"
                style={{
                  backgroundColor: props.tokens().danger,
                  borderRadius: props.tokens().radiusCapsule,
                }}
                onPress={() => {
                  void SigoShortcuts.resetAll();
                  restoreDialogOpen.set(false);
                  props.onRestored("Defaults restored.");
                }}
              >
                <Text style={{ color: props.tokens().fgOnDanger }}>Restore defaults</Text>
              </View>
            </View>
          </View>
        ) : null
      }
    </View>
  );
}
