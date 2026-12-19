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
import type { ShortcutSurfaceTokens } from "./tokens.ts";

export interface ShortcutBindingEditorProps {
  readonly action: DesktopCommandId;
  readonly preferences: KeyboardPreferences;
  readonly effective: EffectiveShortcutBindings;
  readonly tokens: ShortcutSurfaceTokens;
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
  const t = props.tokens;

  return (
    <View
      testID={`keyboard-editor-${props.action}`}
      class="gap-2 p-2"
      style={{ backgroundColor: t.surfaceCard, borderRadius: t.radiusCard }}
    >
      <View class="flex-row items-center gap-2">
        <Text style={{ color: t.fgMuted }}>Recording mode</Text>
        {(["character", "physical"] as const).map((mode) => (
          <View
            role="button"
            class="px-2 py-0.5"
            style={{
              backgroundColor: recordingMode() === mode ? t.fillSelected : t.fillRegular,
              borderRadius: t.radiusCapsule,
            }}
            onPress={() => recordingMode.set(mode)}
          >
            <Text style={{ color: t.fg }}>
              {mode === "character" ? "Character" : "Physical position"}
            </Text>
          </View>
        ))}
        <Text style={{ color: t.fgMuted }}>Scope</Text>
        {scopes.map((scope) => (
          <View
            role="button"
            class="px-2 py-0.5"
            style={{
              backgroundColor: editScope() === scope ? t.fillSelected : t.fillRegular,
              borderRadius: t.radiusCapsule,
            }}
            onPress={() => editScope.set(scope)}
          >
            <Text style={{ color: t.fg }}>
              {scope === "workbench" ? "Workbench" : "Terminal input"}
            </Text>
          </View>
        ))}
      </View>

      <View
        testID={`keyboard-capture-${props.action}`}
        role="button"
        focusable
        class="px-3 py-1"
        style={{
          backgroundColor: t.fillRegular,
          borderColor:
            draft().issue === "host-reserved" ? t.danger : isRecording() ? t.lineFocus : t.lineWell,
          borderWidth: 1,
          borderRadius: t.radiusCapsule,
        }}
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
        <Text style={{ color: t.fg }}>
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
            <Text style={{ color: t.danger }}>
              This key is reserved by the host. Choose another combination.
            </Text>
          );
        }
        return captureStatus() ? (
          <Text role="status" style={{ color: t.fgMuted }}>
            {captureStatus()}
          </Text>
        ) : null;
      }}

      {() => {
        const current = draft();
        if (current.issue !== "conflict") return null;
        const names = current.conflicts.map((c) => SHORTCUT_COMMAND_COPY[c][0]).join(", ");
        return (
          <View class="gap-1 p-2" style={{ backgroundColor: t.fillFaint }}>
            <Text style={{ color: t.fgMuted }}>
              {pendingTerminalPass()
                ? `Passing to terminal leaves ${names} without a key.`
                : `This key overlaps with ${names}.`}
            </Text>
            <View
              role="button"
              class="px-2 py-1"
              style={{
                backgroundColor: confirmUnbindConflict() ? t.fillSelected : t.fillRegular,
                borderRadius: t.radiusRow,
              }}
              onPress={() => confirmUnbindConflict.set(!confirmUnbindConflict())}
            >
              <Text style={{ color: t.fg }}>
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
            class="px-2 py-1"
            style={{
              backgroundColor: confirmProgramInput() ? t.fillSelected : t.fillRegular,
              borderRadius: t.radiusRow,
            }}
            onPress={() => confirmProgramInput.set(!confirmProgramInput())}
          >
            <Text style={{ color: t.fg }}>
              {`${confirmProgramInput() ? "[x]" : "[ ]"} I confirm overriding program input`}
            </Text>
          </View>
        ) : null
      }

      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <View
            role="button"
            class="px-2 py-1"
            style={{ backgroundColor: t.fillRegular }}
            onPress={() => {
              pendingTerminalPass.set(true);
              recordedTrigger.set(null);
              confirmUnbindConflict.set(false);
              if (evaluateDraft().conflicts.length === 0) {
                saveCurrentEdit();
              }
            }}
          >
            <Text style={{ color: t.fg }}>Pass to terminal</Text>
          </View>
          <View
            role="button"
            class="px-2 py-1"
            style={{ backgroundColor: t.fillRegular }}
            onPress={disableSingleAction}
          >
            <Text style={{ color: t.fg }}>Disable shortcut</Text>
          </View>
          <View
            role="button"
            class="px-2 py-1"
            style={{ backgroundColor: t.fillRegular }}
            onPress={resetSingleAction}
          >
            <Text style={{ color: t.fg }}>Reset action to default</Text>
          </View>
        </View>
        <View class="flex-row items-center gap-2">
          <View
            role="button"
            class="px-3 py-1"
            style={{ backgroundColor: t.fillRegular, borderRadius: t.radiusCapsule }}
            onPress={props.onClose}
          >
            <Text style={{ color: t.fg }}>Cancel</Text>
          </View>
          <View
            testID={`keyboard-save-${props.action}`}
            role="button"
            class="px-3 py-1"
            style={{ backgroundColor: t.accent, borderRadius: t.radiusCapsule }}
            onPress={saveCurrentEdit}
          >
            <Text style={{ color: t.fgOnAccent }}>
              {() => (pendingTerminalPass() ? "Confirm pass to terminal" : "Save binding")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
