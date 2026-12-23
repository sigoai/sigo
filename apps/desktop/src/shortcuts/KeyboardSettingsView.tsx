import { bindingScopeLabel, SHORTCUT_COMMAND_COPY } from "@sigo/commands";
import {
  DESKTOP_COMMAND_IDS,
  desktopShortcutLabel,
  isFixedShortcut,
  shortcutTriggerLabel,
  type DesktopCommandId,
} from "@sigo/keymap";
import { type Accessor, computed, signal, Text, View } from "nsh";
import { type ShortcutsSnapshot, SigoShortcuts } from "sigo-native";

import { SettingsInput, SettingsRow, SettingsSection } from "../ui/index.ts";
import {
  MACOS_DESKTOP_ENVIRONMENT,
  parseDesktopKeyboardPreferences,
  resolveDesktopBindings,
} from "./nsh-keymap.ts";
import { ShortcutBindingEditor } from "./ShortcutBindingEditor.tsx";

export interface KeyboardSettingsViewProps {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
}

/** Every shortcut, one row each (`DeskKeyboardSettings.dc.html`). Pressing a row changes its key. */
export function KeyboardSettingsView(props: KeyboardSettingsViewProps) {
  const query = signal("");
  const editing = signal<DesktopCommandId | null>(null);
  const failure = signal("");

  // The snapshot also changes while a key is recorded. Following only the saved text keeps the list,
  // and the open editor in it, from being built again each time.
  const saved = computed(() => props.shortcuts().preferencesJson);
  const preferences = computed(() => parseDesktopKeyboardPreferences(saved()));
  const effective = computed(() => resolveDesktopBindings(preferences()));

  /** The keys, or a few words when there are none. */
  function keyText(action: DesktopCommandId): string {
    if (isFixedShortcut(action, MACOS_DESKTOP_ENVIRONMENT)) {
      return desktopShortcutLabel(action, "macos");
    }
    const override = preferences().bindings.find((entry) => entry.action === action);
    if (override?.kind === "terminal") return "Goes to the terminal";
    const bound = effective().bindings.filter((entry) => entry.action === action);
    if (bound.length === 0) return "No key";
    return bound.map((entry) => shortcutTriggerLabel(entry.trigger, true)).join(" or ");
  }

  const visible = computed(() => {
    const wanted = query().trim().toLowerCase();
    return DESKTOP_COMMAND_IDS.filter((action) =>
      [SHORTCUT_COMMAND_COPY[action][0], bindingScopeLabel(action), keyText(action), action]
        .join(" ")
        .toLowerCase()
        .includes(wanted),
    );
  });

  return (
    <SettingsSection testID="keyboard-settings" title="Shortcuts">
      <View class="mb-1.5">
        <SettingsInput
          testID="keyboard-search"
          icon="search"
          value={query()}
          placeholder="Search by name or key"
          accessibilityLabel="Search shortcuts by name or key"
          onChange={({ value }) => query.set(value)}
          onKeyPress={({ key }) => {
            if (key === "Escape") query.set("");
          }}
        />
      </View>
      {() =>
        failure() ? (
          <Text role="alert" class="text-(--text-label) text-danger">
            {failure()}
          </Text>
        ) : null
      }
      <View testID="keyboard-settings-list" class="flex-col">
        {() =>
          visible().map((action) =>
            editing() === action ? (
              // It has a fill of its own, so it covers the line of the next row.
              <View class="z-10 -mb-px pb-px bg-surface-pane">
                <ShortcutBindingEditor
                  action={action}
                  preferences={preferences()}
                  effective={effective()}
                  onSave={(next) => {
                    failure.set("");
                    SigoShortcuts.savePreferences(JSON.stringify(next)).catch((error: unknown) =>
                      failure.set(`Couldn't save this shortcut. ${String(error)}`),
                    );
                  }}
                  onClose={() => editing.set(null)}
                />
              </View>
            ) : (
              <SettingsRow
                dense
                testID={`keyboard-row-${action}`}
                title={SHORTCUT_COMMAND_COPY[action][0]}
                value={keyText(action)}
                onPress={
                  isFixedShortcut(action, MACOS_DESKTOP_ENVIRONMENT)
                    ? undefined
                    : () => editing.set(action)
                }
              />
            ),
          )
        }
        {() =>
          visible().length === 0 ? (
            <Text class="py-2.5 text-(--text-body) text-fg-subtle">No shortcut matches</Text>
          ) : null
        }
      </View>
    </SettingsSection>
  );
}
