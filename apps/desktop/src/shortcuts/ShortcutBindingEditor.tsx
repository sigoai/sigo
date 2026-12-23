import { SHORTCUT_COMMAND_COPY } from "@sigo/commands";
import {
  captureShortcutTrigger,
  resolveShortcutBindings,
  shortcutBindingScopes,
  shortcutTriggerLabel,
  type BindingScope,
  type DesktopCommandId,
  type EffectiveShortcutBindings,
  type KeyboardPreferences,
  type ShortcutOverride,
  type ShortcutPress,
  type ShortcutTrigger,
} from "@sigo/keymap";
import { cleanup, effect, type KeyEvent, signal, Text, View, type ViewRef } from "nsh";
import { SigoShortcuts } from "sigo-native";

import { Icon, SettingsButton, SettingsMenuButton, SettingsRow } from "../ui/index.ts";
import { NATIVE_DESKTOP_COMMAND_IDS } from "./desktop-command-routing.ts";
import { MACOS_DESKTOP_ENVIRONMENT } from "./nsh-keymap.ts";

export interface ShortcutBindingEditorProps {
  readonly action: DesktopCommandId;
  readonly preferences: KeyboardPreferences;
  readonly effective: EffectiveShortcutBindings;
  readonly onSave: (next: KeyboardPreferences) => void;
  readonly onClose: () => void;
}

export function keyEventToShortcutPress(event: KeyEvent): ShortcutPress {
  return {
    key: event.key,
    code: event.code,
    ctrlKey: event.modifiers.control,
    altKey: event.modifiers.alt,
    shiftKey: event.modifiers.shift,
    metaKey: event.modifiers.platform,
    isComposing: event.isComposing,
    ...(event.modifiers.altGraph ? { altGraph: true } : {}),
  };
}

/** While on, app shortcuts do not run, so their keys can be pressed here. */
function holdAppShortcuts(on: boolean) {
  void SigoShortcuts.syncDiagnosticState(
    JSON.stringify({
      open: on,
      focused: on,
      context: "workbench",
      lastChord: "",
      lastOwner: "",
      lastAction: "",
      lastExecutable: false,
    }),
  );
}

const SCOPE_LABELS: Readonly<Record<BindingScope, string>> = {
  workbench: "Everywhere",
  terminal: "In terminals",
};

type Follow = "character" | "physical";
const FOLLOW_LABELS: Readonly<Record<Follow, string>> = {
  character: "Letter",
  physical: "Key position",
};

/** What Save would write, and the sentence that says what it does. */
interface Draft {
  readonly override?: ShortcutOverride;
  readonly clashes: readonly DesktopCommandId[];
  readonly help: string;
  readonly tone: "text-fg-subtle" | "text-status-attention" | "text-danger";
  readonly save: string;
}

const EMPTY: Omit<Draft, "help"> = { clashes: [], tone: "text-fg-subtle", save: "Save" };

const names = (ids: readonly DesktopCommandId[]) =>
  ids.map((id) => SHORTCUT_COMMAND_COPY[id][0]).join(", ");

/** One rare choice: its name, and a menu of its values. */
function choice<T extends string>(
  name: string,
  labels: Readonly<Partial<Record<T, string>>>,
  value: () => T,
  choose: (next: T) => void,
) {
  return (
    <SettingsRow title={name}>
      <SettingsMenuButton
        label={labels[value()] ?? ""}
        accessibilityLabel={`${name}, ${labels[value()] ?? ""}`}
        menuId={`keyboard-${name.toLowerCase().replaceAll(" ", "-")}`}
        items={() =>
          Object.entries<string | undefined>(labels).map(([id, label]) => ({
            id,
            label: label ?? id,
            checked: value() === id,
            // Object.entries widens the keys of `labels`, which are T.
            onSelect: () => choose(id as T),
          }))
        }
      />
    </SettingsRow>
  );
}

/**
 * Changes one shortcut on its own row (`DeskKeyboardSettings.dc.html`): press the new keys, then
 * Save. A clash is one sentence and the button says what it does. Rare choices wait behind Options.
 */
export function ShortcutBindingEditor(props: ShortcutBindingEditorProps) {
  const [title] = SHORTCUT_COMMAND_COPY[props.action];
  const scopes = shortcutBindingScopes(props.action, MACOS_DESKTOP_ENVIRONMENT);
  const others = props.preferences.bindings.filter((entry) => entry.action !== props.action);
  const overridden = others.length !== props.preferences.bindings.length;
  const current = props.effective.bindings.filter((entry) => entry.action === props.action);
  const currentLabel = current
    .map((entry) => shortcutTriggerLabel(entry.trigger, true))
    .join(" or ");

  const recording = signal(true);
  const trigger = signal<ShortcutTrigger | null>(null);
  const passing = signal(false);
  const options = signal(false);
  const follow = signal<Follow>("character");
  const scope = signal<BindingScope>(scopes[0] ?? "terminal");
  const keepDefault = signal(false);

  const recorder = signal<ViewRef | null>(null);

  holdAppShortcuts(true);
  cleanup(() => holdAppShortcuts(false));
  effect(() => recorder()?.focus());

  function record(on: boolean) {
    recording.set(on);
    holdAppShortcuts(on);
    if (on) recorder()?.focus();
  }

  function draft(): Draft {
    if (passing()) {
      const triggers = current.map((entry) => entry.trigger);
      const override: ShortcutOverride = {
        action: props.action,
        scope: "terminal",
        kind: "terminal",
        triggers,
      };
      const clashes = [...resolve(override).issues.keys()].filter(isOtherCommand);
      return {
        override,
        clashes,
        help: `${names(clashes)} uses ${currentLabel}. It will be left without a key`,
        tone: "text-status-attention",
        save: "Pass to terminal",
      };
    }
    const keys = trigger();
    if (!keys) return { ...EMPTY, help: "Esc cancels" };
    const label = shortcutTriggerLabel(keys, true);
    const override: ShortcutOverride = {
      action: props.action,
      scope: scope(),
      kind: "bind",
      trigger: keys,
      ...(keepDefault() && { keepDefault: true }),
    };
    const issue = resolve(override).issues.get(props.action);
    const clashes = (issue?.conflicts ?? []).filter(isOtherCommand);
    switch (issue?.reason) {
      case undefined:
        return {
          ...EMPTY,
          override,
          help:
            keys.kind === "physical"
              ? "Follows the place of the key, whatever the layout prints on it"
              : "Press Save to keep it",
        };
      case "conflict":
      case "possible-conflict":
        if (clashes.length === 0) break;
        return {
          override,
          clashes,
          help: `${names(clashes)} uses ${label}. It will be left without a key`,
          tone: "text-status-attention",
          save: "Use anyway",
        };
      case "confirm-program-input":
        return {
          override: { ...override, allowProgramInput: true },
          clashes: [],
          help: `Terminal programs use ${label}. They won't receive it any more`,
          tone: "text-status-attention",
          save: "Use anyway",
        };
    }
    return { ...EMPTY, help: `${label} can't be used here. Try another`, tone: "text-danger" };
  }

  function isOtherCommand(id: string): id is DesktopCommandId {
    return id !== props.action && NATIVE_DESKTOP_COMMAND_IDS.some((known) => known === id);
  }

  function resolve(override: ShortcutOverride) {
    return resolveShortcutBindings(MACOS_DESKTOP_ENVIRONMENT, NATIVE_DESKTOP_COMMAND_IDS, [
      ...others,
      override,
    ]);
  }

  function write(override?: ShortcutOverride, clashes: readonly DesktopCommandId[] = []) {
    const kept = others.filter((entry) => !clashes.some((id) => id === entry.action));
    const unbound = clashes.map((action): ShortcutOverride => ({
      action,
      scope: shortcutBindingScopes(action, MACOS_DESKTOP_ENVIRONMENT)[0] ?? "terminal",
      kind: "unbound",
    }));
    props.onSave({
      ...props.preferences,
      bindings: [...kept, ...unbound, ...(override ? [override] : [])],
    });
    props.onClose();
  }

  function handleKey(event: KeyEvent) {
    if (!recording()) return;
    if (event.key === "Escape" && !event.modifiers.shift) {
      props.onClose();
      return;
    }
    const keys = captureShortcutTrigger(follow(), keyEventToShortcutPress(event));
    if (!keys) return;
    trigger.set(keys);
    record(false);
  }

  function passToTerminal() {
    passing.set(true);
    record(false);
    const pass = draft();
    if (pass.override && pass.clashes.length === 0) write(pass.override);
  }

  const recorderLabel = () => {
    const keys = trigger();
    if (passing()) return currentLabel;
    return keys && !recording() ? shortcutTriggerLabel(keys, true) : "Press the new keys…";
  };

  return (
    <View
      testID={`keyboard-editor-${props.action}`}
      class="-mx-3.5 my-1 flex-col gap-1.5 px-3.5 pt-1.5 pb-3 rounded-(--radius-card) corner-squircle bg-fill-faint"
    >
      <SettingsRow title={title}>
        <View
          testID={`keyboard-capture-${props.action}`}
          role="button"
          focusable
          ref={(view) => recorder.set(view)}
          accessibilityLabel={`New keys for ${title}`}
          class={`min-w-[148px] h-7 shrink-0 items-center justify-center px-2.5 rounded-(--radius-inner) bg-surface-pane cursor-default ${
            recording() ? "outline-2 outline-line-focus" : "outline-[0.5px] outline-line"
          }`}
          onPress={() => {
            passing.set(false);
            trigger.set(null);
            record(true);
          }}
          onKeyDown={handleKey}
        >
          <Text
            class={`text-(--text-body) select-none ${recording() ? "text-fg-subtle" : "text-fg"}`}
          >
            {() => recorderLabel()}
          </Text>
        </View>
      </SettingsRow>
      {() => (
        <Text
          testID="keyboard-editor-help"
          role="status"
          class={`text-(--text-label) ${draft().tone}`}
        >
          {draft().help}
        </Text>
      )}

      {() =>
        options() ? (
          <View class="flex-col">
            {current.length > 0
              ? choice(
                  "Current key",
                  { replace: `Replace ${currentLabel}`, keep: `Keep ${currentLabel} too` },
                  () => (keepDefault() ? "keep" : "replace"),
                  (next) => keepDefault.set(next === "keep"),
                )
              : null}
            {choice("Follow", FOLLOW_LABELS, follow, (next) => {
              follow.set(next);
              trigger.set(null);
              record(true);
            })}
            {scopes.length > 1
              ? choice("Works", SCOPE_LABELS, scope, (next) => scope.set(next))
              : null}
            <SettingsRow title="Or">
              <SettingsButton
                label="No key"
                onPress={() => write({ action: props.action, scope: scope(), kind: "disabled" })}
              />
              {current.length > 0 ? (
                <SettingsButton label="Pass to terminal" onPress={passToTerminal} />
              ) : null}
              {overridden ? <SettingsButton label="Default" onPress={() => write()} /> : null}
            </SettingsRow>
          </View>
        ) : null
      }

      <View class="mt-1.5 flex-row items-center gap-2.5">
        <View
          testID="keyboard-editor-options"
          role="button"
          focusable
          accessibilityState={{ expanded: options() }}
          class="h-[26px] -ml-[9px] px-[9px] flex-row items-center gap-1.5 rounded-(--radius-inner) cursor-default hover:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus"
          onPress={() => options.set(!options())}
        >
          <Text class="text-(--text-body) text-fg-muted select-none">Options</Text>
          <Icon name={options() ? "chevron-down" : "chevron-right"} size="xs" tone="muted" />
        </View>
        <View class="flex-1" />
        <SettingsButton inset label="Cancel" onPress={() => props.onClose()} />
        {() => {
          const { override, clashes, save } = draft();
          return (
            <SettingsButton
              testID={`keyboard-save-${props.action}`}
              variant="primary"
              label={save}
              disabled={!override}
              onPress={() => write(override, clashes)}
            />
          );
        }}
      </View>
    </View>
  );
}
