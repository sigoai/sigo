import { bindingScopeLabel, SHORTCUT_COMMAND_COPY } from "@sigo/commands";
import {
  desktopDefaultChords,
  type KeyboardPreferences,
  shortcutBindingScopes,
  shortcutChordLabel,
  shortcutTriggerLabel,
} from "@sigo/keymap";
import { type Accessor, computed, signal, Text, View } from "nsh";
import { type ShortcutsSnapshot, SigoShortcuts } from "sigo-native";

import { SettingsInput, SettingsRow, SettingsSection, SettingsSwitch } from "../ui/index.ts";
import { DESKTOP_SHORTCUT_IDS, type DesktopShortcutId } from "./desktop-command-routing.ts";
import {
  MACOS_DESKTOP_ENVIRONMENT,
  desktopPreferences,
  parseDesktopKeyboardPreferences,
  sameShortcutValues,
  resolveDesktopBindings,
} from "./nsh-keymap.ts";
import { ShortcutBindingEditor } from "./ShortcutBindingEditor.tsx";

/** Keys a terminal and its search always take. They are not Commands, and nobody can change them. */
const FIXED_TERMINAL_KEYS = [
  "search-next",
  "search-previous",
  "enter-terminal-input",
  "leave-terminal-input",
] as const;

type ListedShortcutId = DesktopShortcutId | (typeof FIXED_TERMINAL_KEYS)[number];

const LISTED_SHORTCUTS: readonly ListedShortcutId[] = [
  ...DESKTOP_SHORTCUT_IDS,
  ...FIXED_TERMINAL_KEYS,
];

/** Copy and Paste are Commands with a fixed key on macOS, so this asks the keymap. */
function canChange(action: ListedShortcutId): action is DesktopShortcutId {
  return shortcutBindingScopes(action, MACOS_DESKTOP_ENVIRONMENT).length > 0;
}

export interface KeyboardSettingsViewProps {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
}

/** Every shortcut, one row each (`DeskKeyboardSettings.dc.html`). Pressing a row changes its key. */
export function KeyboardSettingsView(props: KeyboardSettingsViewProps) {
  const query = signal("");
  const editing = signal<DesktopShortcutId | null>(null);
  const failure = signal("");

  // The snapshot also changes while a key is recorded. Following only the saved bindings keeps the list,
  // and the open editor in it, from being built again each time.
  const saved = computed(() => props.shortcuts().preferences, {
    equals: sameShortcutValues,
  });
  const preferences = computed(() => parseDesktopKeyboardPreferences(saved()));
  const effective = computed(() => resolveDesktopBindings(preferences()));

  /** The keys, or a few words when there are none. */
  function keyText(action: ListedShortcutId): string {
    if (!canChange(action)) {
      return desktopDefaultChords(action, "macos")
        .map((chord) => shortcutChordLabel(chord, "macos"))
        .join(" or ");
    }
    const override = preferences().bindings.find((entry) => entry.action === action);
    if (override?.kind === "terminal") return "Goes to the terminal";
    const bound = effective().bindings.filter((entry) => entry.action === action);
    if (bound.length === 0) return "No key";
    return bound.map((entry) => shortcutTriggerLabel(entry.trigger, true)).join(" or ");
  }

  const visible = computed(() => {
    const wanted = query().trim().toLowerCase();
    return LISTED_SHORTCUTS.filter((action) =>
      [SHORTCUT_COMMAND_COPY[action][0], bindingScopeLabel(action), keyText(action), action]
        .join(" ")
        .toLowerCase()
        .includes(wanted),
    );
  });

  const save = (next: KeyboardPreferences, what: string) => {
    failure.set("");
    SigoShortcuts.savePreferences(desktopPreferences(next)).catch((error: unknown) =>
      failure.set(`Couldn't save ${what}. ${String(error)}`),
    );
  };

  return (
    <SettingsSection testID="keyboard-settings" title="Shortcuts">
      <View class="mb-3">
        <SettingsRow
          title="Press Command twice to show all panes"
          description="Every pane of the Space, one card each"
        >
          <SettingsSwitch
            testID="keyboard-double-command"
            accessibilityLabel="Press Command twice to show all panes"
            checked={preferences().doubleCommand !== false}
            onChange={(doubleCommand) => save({ ...preferences(), doubleCommand }, "this setting")}
          />
        </SettingsRow>
      </View>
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
          visible().map((action) => {
            const row = {
              dense: true,
              testID: `keyboard-row-${action}`,
              title: SHORTCUT_COMMAND_COPY[action][0],
              value: keyText(action),
            };
            if (!canChange(action)) return <SettingsRow {...row} tag="Fixed" />;
            if (editing() !== action) {
              return <SettingsRow {...row} onPress={() => editing.set(action)} />;
            }
            return (
              // It has a fill of its own, so it covers the line of the next row.
              <View class="z-10 -mb-px pb-px bg-surface-pane">
                <ShortcutBindingEditor
                  action={action}
                  preferences={preferences()}
                  effective={effective()}
                  onSave={(next) => save(next, "this shortcut")}
                  onClose={() => editing.set(null)}
                />
              </View>
            );
          })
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
