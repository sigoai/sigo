import { bindingScopeLabel, SHORTCUT_COMMAND_COPY } from "@sigo/commands";
import {
  DESKTOP_COMMAND_IDS,
  isFixedShortcut,
  shortcutTriggerLabel,
  type DesktopCommandId,
  type KeyboardPreferences,
} from "@sigo/keymap";
import { type Accessor, computed, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { type ShortcutsSnapshot, SigoShortcuts } from "sigo-native";

import { KeyboardBackupSection } from "./KeyboardBackupSection.tsx";
import {
  MACOS_DESKTOP_ENVIRONMENT,
  parseDesktopKeyboardPreferences,
  resolveDesktopBindings,
} from "./nsh-keymap.ts";
import { ShortcutBindingEditor } from "./ShortcutBindingEditor.tsx";
import { ShortcutDiagnosticCard } from "./ShortcutDiagnosticCard.tsx";

export interface KeyboardSettingsViewProps {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly theme?: string;
  /** When true, renders inline inside the native Settings dialog without an outer modal frame. */
  readonly embedded?: boolean;
}

/**
 * Native Keyboard Settings view aligned with `DeskKeyboardSettings.dc.html` (`DP-107`, `DP-113`,
 * `DP-114`, `DP-115`, `DP-117`). Supports live rebinding, host-reserved warnings (`Cmd+Q`,
 * `Cmd+H`, `Opt+Cmd+H`, `Cmd+M`, `Ctrl+Cmd+F`), cross-scope pass-to-terminal confirmation,
 * JSON backup export/import, full reset, and Shortcut Diagnostic.
 */
export function KeyboardSettingsView(props: KeyboardSettingsViewProps) {
  const searchQuery = signal("");
  const editingAction = signal<DesktopCommandId | null>(null);
  const statusBanner = signal("");

  const preferences = computed(() =>
    parseDesktopKeyboardPreferences(props.shortcuts().preferencesJson),
  );
  const effective = computed(() => resolveDesktopBindings(preferences()));

  const visibleActions = computed(() => {
    const query = searchQuery().trim().toLowerCase();
    const eff = effective();
    return DESKTOP_COMMAND_IDS.filter((action) => {
      if (!query) return true;
      const title = SHORTCUT_COMMAND_COPY[action][0].toLowerCase();
      const scope = bindingScopeLabel(action).toLowerCase();
      const labels = eff.bindings
        .filter((b) => b.action === action)
        .map((b) => shortcutTriggerLabel(b.trigger, true).toLowerCase())
        .join(" ");
      return `${title} ${scope} ${labels} ${action}`.includes(query);
    });
  });

  function persistPreferences(next: KeyboardPreferences, message: string) {
    void SigoShortcuts.savePreferences(JSON.stringify(next));
    statusBanner.set(message);
  }

  return (
    <View
      testID="keyboard-settings-dialog"
      role={props.embedded ? "region" : "dialog"}
      accessibilityLabel={props.embedded ? "Shortcuts settings" : "Settings"}
      class={
        props.embedded
          ? "flex-col gap-3"
          : "absolute inset-4 z-30 gap-3 rounded-(--radius-panel) border border-line-hair bg-surface-card p-5"
      }
    >
      {props.embedded ? null : (
        <View class="flex-row items-center justify-between gap-2">
          <Text testID="keyboard-settings-heading" class="font-semibold text-fg">
            Shortcuts
          </Text>
          <View
            testID="keyboard-settings-close"
            role="button"
            class="rounded-(--radius-capsule) bg-fill-regular px-3 py-1"
            onPress={() => {
              void SigoShortcuts.setSettingsState(false, "");
            }}
          >
            <Text class="text-fg">Close settings</Text>
          </View>
        </View>
      )}

      {() =>
        statusBanner() ? (
          <Text testID="keyboard-settings-status" role="status" class="text-accent">
            {statusBanner()}
          </Text>
        ) : null
      }

      <View class="gap-1">
        <Text class="text-fg-muted">Search by action, key, or scope</Text>
        <View class="rounded-(--radius-capsule) border border-line-well bg-fill-regular px-3 py-1">
          <Input
            value={searchQuery()}
            placeholder="Search by action, key, or scope"
            onChange={({ value }) => searchQuery.set(value)}
            onKeyPress={({ key }) => {
              if (key === "Escape") {
                void SigoShortcuts.setSettingsState(false, "");
              }
            }}
          />
        </View>
      </View>

      <View
        testID="keyboard-settings-list"
        class="flex-1 gap-1 rounded-(--radius-card) bg-surface-group p-2"
      >
        {() =>
          visibleActions()
            .slice(0, 6)
            .map((action) => {
              const copy = SHORTCUT_COMMAND_COPY[action];
              const prefs = preferences();
              const override = prefs.bindings.find((b) => b.action === action);
              const bound = effective().bindings.filter((b) => b.action === action);
              const badge =
                override?.kind === "terminal"
                  ? "Passed to terminal · No app key"
                  : override?.kind === "disabled"
                    ? "No key"
                    : bound.length > 0
                      ? bound.map((b) => shortcutTriggerLabel(b.trigger, true)).join(" or ")
                      : "Unbound";
              const fixed = isFixedShortcut(action, MACOS_DESKTOP_ENVIRONMENT);
              const isOpen = editingAction() === action;

              return (
                <View
                  testID={`keyboard-row-${action}`}
                  class="gap-2 rounded-(--radius-row) border border-line-hair px-2 py-1"
                >
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-1">
                      <Text class="text-fg">{copy[0]}</Text>
                      <Text class="text-fg-muted">
                        {`${bindingScopeLabel(action)} · ${copy[1]}`}
                      </Text>
                    </View>
                    <Text class="text-fg-subtle">{badge}</Text>
                    {!fixed ? (
                      <View
                        testID={`keyboard-edit-${action}`}
                        role="button"
                        class="rounded-(--radius-capsule) bg-fill-regular px-2 py-1"
                        onPress={() => editingAction.set(isOpen ? null : action)}
                      >
                        <Text class="text-fg">{isOpen ? "Close" : "Edit"}</Text>
                      </View>
                    ) : null}
                  </View>

                  {isOpen ? (
                    <ShortcutBindingEditor
                      action={action}
                      preferences={prefs}
                      effective={effective()}
                      onSave={persistPreferences}
                      onClose={() => editingAction.set(null)}
                    />
                  ) : null}
                </View>
              );
            })
        }
      </View>

      <Text class="text-fg-subtle">
        Hide, quit, edit, and window menu actions are managed by the desktop app.
      </Text>

      <ShortcutDiagnosticCard shortcuts={props.shortcuts} effective={effective} />

      <KeyboardBackupSection
        preferences={preferences}
        onApply={persistPreferences}
        onRestored={(message) => statusBanner.set(message)}
      />
    </View>
  );
}
