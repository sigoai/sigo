import { SHORTCUT_COMMAND_COPY } from "@sigo/commands";
import {
  captureShortcutTrigger,
  DESKTOP_COMMAND_IDS,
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
import { type KeyEvent, signal, Text, View } from "nsh";

import { MACOS_DESKTOP_ENVIRONMENT } from "./nsh-keymap.ts";

export interface ShortcutBindingEditorProps {
  readonly action: DesktopCommandId;
  readonly preferences: KeyboardPreferences;
  readonly effective: EffectiveShortcutBindings;
  readonly onSave: (next: KeyboardPreferences, message: string) => void;
  readonly onClose: () => void;
}

function keyEventToShortcutPress(event: KeyEvent): ShortcutPress {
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

/**
 * Inline shortcut recorder and scope/conflict editor for one action in Keyboard Settings
 * (`DP-107`, `DP-114`, `DP-115`).
 */
export function ShortcutBindingEditor(props: ShortcutBindingEditorProps) {
  const scopes = shortcutBindingScopes(props.action, MACOS_DESKTOP_ENVIRONMENT);
  const recordingMode = signal<"character" | "physical">("character");
  const editScope = signal<BindingScope>(scopes[0] ?? "terminal");
  const isRecording = signal(false);
  const recordedTrigger = signal<ShortcutTrigger | null>(null);
  const captureStatus = signal("");
  const confirmUnbindConflict = signal(false);
  const confirmProgramInput = signal(false);
  const pendingTerminalPass = signal(false);

  function evaluateDraft() {
    const otherOverrides = props.preferences.bindings.filter(
      (entry) => entry.action !== props.action,
    );
    if (pendingTerminalPass()) {
      const currentTriggers = props.effective.bindings
        .filter((b) => b.action === props.action)
        .map((b) => b.trigger);
      const passOverride: ShortcutOverride = {
        action: props.action,
        scope: "terminal",
        kind: "terminal",
        triggers: currentTriggers,
      };
      const trial = resolveShortcutBindings(MACOS_DESKTOP_ENVIRONMENT, DESKTOP_COMMAND_IDS, [
        ...otherOverrides,
        passOverride,
      ]);
      const affected = [...trial.issues.entries()]
        .filter(([id]) => id !== props.action)
        .map(([id]) => id);
      return {
        issue: affected.length > 0 ? ("conflict" as const) : undefined,
        conflicts: affected,
        override: passOverride,
      };
    }
    const trigger = recordedTrigger();
    if (!trigger) {
      return { issue: undefined, conflicts: [] as DesktopCommandId[], override: undefined };
    }
    const candidate: ShortcutOverride = {
      action: props.action,
      scope: editScope(),
      kind: "bind",
      trigger,
      ...(confirmProgramInput() ? { allowProgramInput: true } : {}),
    };
    const trial = resolveShortcutBindings(MACOS_DESKTOP_ENVIRONMENT, DESKTOP_COMMAND_IDS, [
      ...otherOverrides,
      candidate,
    ]);
    const issueEntry = trial.issues.get(props.action);
    return {
      issue: issueEntry?.reason,
      conflicts: (issueEntry?.conflicts ?? []).filter((id): id is DesktopCommandId =>
        DESKTOP_COMMAND_IDS.includes(id as DesktopCommandId),
      ),
      override: candidate,
    };
  }

  function saveCurrentEdit() {
    const evaluation = evaluateDraft();
    if (!evaluation.override) return;
    if (evaluation.issue === "host-reserved" || evaluation.issue === "protected-input") return;
    if (evaluation.issue === "confirm-program-input" && !confirmProgramInput()) return;
    if (evaluation.issue === "conflict" && !confirmUnbindConflict()) return;

    const conflictSet = new Set(evaluation.conflicts);
    const nextBindings: ShortcutOverride[] = props.preferences.bindings.filter(
      (entry) =>
        entry.action !== props.action && !conflictSet.has(entry.action as DesktopCommandId),
    );
    for (const conflictId of evaluation.conflicts) {
      const conflictScopes = shortcutBindingScopes(conflictId, MACOS_DESKTOP_ENVIRONMENT);
      nextBindings.push({
        action: conflictId,
        scope: conflictScopes[0] ?? "terminal",
        kind: "unbound",
      });
    }
    nextBindings.push(evaluation.override);
    props.onSave({ ...props.preferences, bindings: nextBindings }, "Binding saved.");
    props.onClose();
  }

  function resetSingleAction() {
    const nextBindings = props.preferences.bindings.filter(
      (entry) => entry.action !== props.action,
    );
    props.onSave({ ...props.preferences, bindings: nextBindings }, "Shortcut reset to default.");
    props.onClose();
  }

  function disableSingleAction() {
    const nextBindings: ShortcutOverride[] = [
      ...props.preferences.bindings.filter((entry) => entry.action !== props.action),
      { action: props.action, scope: editScope(), kind: "disabled" },
    ];
    props.onSave({ ...props.preferences, bindings: nextBindings }, "Shortcut disabled.");
    props.onClose();
  }

  const draft = () => evaluateDraft();

  return (
    <View
      testID={`keyboard-editor-${props.action}`}
      class="gap-2 rounded-(--radius-card) bg-surface-card p-2"
    >
      <View class="flex-row items-center gap-2">
        <Text class="text-fg-muted">Recording mode</Text>
        {(["character", "physical"] as const).map((mode) => (
          <View
            role="button"
            class={`rounded-(--radius-capsule) px-2 py-0.5 ${
              recordingMode() === mode ? "bg-fill-selected" : "bg-fill-regular"
            }`}
            onPress={() => recordingMode.set(mode)}
          >
            <Text class="text-fg">
              {mode === "character" ? "Character" : "Physical position"}
            </Text>
          </View>
        ))}
        <Text class="text-fg-muted">Scope</Text>
        {scopes.map((scope) => (
          <View
            role="button"
            class={`rounded-(--radius-capsule) px-2 py-0.5 ${
              editScope() === scope ? "bg-fill-selected" : "bg-fill-regular"
            }`}
            onPress={() => editScope.set(scope)}
          >
            <Text class="text-fg">
              {scope === "workbench" ? "Workbench" : "Terminal input"}
            </Text>
          </View>
        ))}
      </View>

      <View
        testID={`keyboard-capture-${props.action}`}
        role="button"
        focusable
        class={`rounded-(--radius-capsule) border bg-fill-regular px-3 py-1 ${
          draft().issue === "host-reserved"
            ? "border-danger"
            : isRecording()
              ? "border-line-well-focus"
              : "border-line-well"
        }`}
        onPress={() => {
          pendingTerminalPass.set(false);
          isRecording.set(true);
          captureStatus.set("Press a combination. Tab leaves the recorder; Escape cancels.");
        }}
        onKeyDown={(event) => {
          if (!isRecording()) return;
          if (event.key === "Escape" && !event.modifiers.shift) {
            isRecording.set(false);
            captureStatus.set("Recording canceled.");
            return;
          }
          const trigger = captureShortcutTrigger(recordingMode(), keyEventToShortcutPress(event));
          if (!trigger) return;
          recordedTrigger.set(trigger);
          isRecording.set(false);
          confirmUnbindConflict.set(false);
          confirmProgramInput.set(false);
          captureStatus.set(
            recordingMode() === "physical"
              ? "Recorded by physical position."
              : "Recorded by character.",
          );
        }}
      >
        <Text class="text-fg">
          {() =>
            recordedTrigger()
              ? shortcutTriggerLabel(recordedTrigger()!, true)
              : isRecording()
                ? "Waiting for a combination..."
                : "Record combination"
          }
        </Text>
      </View>

      {() => {
        const current = draft();
        if (current.issue === "host-reserved") {
          return (
            <Text class="text-danger">
              This key is reserved by the host. Choose another combination.
            </Text>
          );
        }
        return captureStatus() ? (
          <Text role="status" class="text-fg-muted">
            {captureStatus()}
          </Text>
        ) : null;
      }}

      {() => {
        const current = draft();
        if (current.issue !== "conflict") return null;
        const names = current.conflicts.map((c) => SHORTCUT_COMMAND_COPY[c][0]).join(", ");
        return (
          <View class="gap-1 bg-fill-faint p-2">
            <Text class="text-fg-muted">
              {pendingTerminalPass()
                ? `Passing to terminal leaves ${names} without a key.`
                : `This key overlaps with ${names}.`}
            </Text>
            <View
              role="button"
              class={`rounded-(--radius-row) px-2 py-1 ${
                confirmUnbindConflict() ? "bg-fill-selected" : "bg-fill-regular"
              }`}
              onPress={() => confirmUnbindConflict.set(!confirmUnbindConflict())}
            >
              <Text class="text-fg">
                {`${confirmUnbindConflict() ? "[x]" : "[ ]"} Unbind the conflicting action`}
              </Text>
            </View>
          </View>
        );
      }}

      {() =>
        draft().issue === "confirm-program-input" ? (
          <View
            role="button"
            class={`rounded-(--radius-row) px-2 py-1 ${
              confirmProgramInput() ? "bg-fill-selected" : "bg-fill-regular"
            }`}
            onPress={() => confirmProgramInput.set(!confirmProgramInput())}
          >
            <Text class="text-fg">
              {`${confirmProgramInput() ? "[x]" : "[ ]"} I confirm overriding program input`}
            </Text>
          </View>
        ) : null
      }

      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <View
            role="button"
            class="bg-fill-regular px-2 py-1"
            onPress={() => {
              pendingTerminalPass.set(true);
              recordedTrigger.set(null);
              confirmUnbindConflict.set(false);
              if (evaluateDraft().conflicts.length === 0) {
                saveCurrentEdit();
              }
            }}
          >
            <Text class="text-fg">Pass to terminal</Text>
          </View>
          <View
            role="button"
            class="bg-fill-regular px-2 py-1"
            onPress={disableSingleAction}
          >
            <Text class="text-fg">Disable shortcut</Text>
          </View>
          <View
            role="button"
            class="bg-fill-regular px-2 py-1"
            onPress={resetSingleAction}
          >
            <Text class="text-fg">Reset action to default</Text>
          </View>
        </View>
        <View class="flex-row items-center gap-2">
          <View
            role="button"
            class="rounded-(--radius-capsule) bg-fill-regular px-3 py-1"
            onPress={props.onClose}
          >
            <Text class="text-fg">Cancel</Text>
          </View>
          <View
            testID={`keyboard-save-${props.action}`}
            role="button"
            class="rounded-(--radius-capsule) bg-accent px-3 py-1"
            onPress={saveCurrentEdit}
          >
            <Text class="text-fg-on-accent">
              {() => (pendingTerminalPass() ? "Confirm pass to terminal" : "Save binding")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
