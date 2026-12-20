import type { EffectiveShortcutBindings, ShortcutPress } from "@sigo/keymap";
import { type Accessor, type KeyEvent, signal, Text, View } from "nsh";
import { type ShortcutsSnapshot, SigoShortcuts } from "sigo-native";

import {
  type DiagnosticPreviewContext,
  evaluateShortcutDiagnostic,
} from "./shortcut-diagnostics.ts";

export interface ShortcutDiagnosticCardProps {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly effective: Accessor<EffectiveShortcutBindings>;
  readonly theme?: string;
}

const CONTEXT_OPTIONS: ReadonlyArray<{
  readonly id: DiagnosticPreviewContext;
  readonly label: string;
}> = [
  { id: "workbench", label: "Workbench" },
  { id: "terminal-output", label: "Terminal output" },
  { id: "terminal-input", label: "Terminal input" },
];

function keyEventToPress(event: KeyEvent): ShortcutPress {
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
 * Standalone Shortcut Diagnostic capture field (`SIGO-244-shortcut-diagnostic.md`, `DP-117`).
 * Captures one key combination without executing actions, zooming, or mutating saved bindings,
 * and clears its result immediately on blur or close.
 */
export function ShortcutDiagnosticCard(props: ShortcutDiagnosticCardProps) {
  const previewContext = signal<DiagnosticPreviewContext>("terminal-input");

  function syncDiagnostic(params: {
    open: boolean;
    focused: boolean;
    chord?: string;
    owner?: string;
    action?: string;
    executable?: boolean;
  }) {
    void SigoShortcuts.syncDiagnosticState(
      JSON.stringify({
        open: params.open,
        focused: params.focused,
        context: previewContext(),
        lastChord: params.chord ?? "",
        lastOwner: params.owner ?? "",
        lastAction: params.action ?? "",
        lastExecutable: params.executable ?? false,
      }),
    );
  }

  return (
    <View
      testID="shortcut-diagnostic-card"
      role="region"
      accessibilityLabel="Shortcut diagnostics"
      class="gap-2 rounded-(--radius-card) border border-line-hair bg-surface-group p-3"
    >
      {() => {
        const snap = props.shortcuts();
        if (!snap.diagnosticOpen) {
          return (
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-1 gap-0.5">
                <Text class="text-fg">Test a shortcut</Text>
                <Text class="text-fg-muted">
                  See which part of Sigo receives a key press. Trial presses are never saved.
                </Text>
              </View>
              <View
                testID="shortcut-diagnostic-open"
                role="button"
                class="rounded-(--radius-capsule) bg-fill-regular px-3 py-1"
                onPress={() => syncDiagnostic({ open: true, focused: true })}
              >
                <Text class="text-fg">Test shortcut</Text>
              </View>
            </View>
          );
        }

        const ownerLabel =
          snap.diagnosticLastOwner === "app"
            ? "App"
            : snap.diagnosticLastOwner === "host"
              ? "Handled by host"
              : snap.diagnosticLastOwner === "terminal"
                ? "Terminal"
                : "";

        return (
          <View class="gap-2">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-fg">Shortcut diagnostics</Text>
              <View
                testID="shortcut-diagnostic-close"
                role="button"
                class="rounded-(--radius-capsule) bg-fill-regular px-3 py-1"
                onPress={() => syncDiagnostic({ open: false, focused: false })}
              >
                <Text class="text-fg">Close test</Text>
              </View>
            </View>

            <View class="flex-row items-center gap-2">
              <Text class="text-fg-muted">Preview context</Text>
              {CONTEXT_OPTIONS.map((option) => (
                <View
                  testID={`shortcut-diagnostic-context-${option.id}`}
                  role="button"
                  class={`rounded-(--radius-capsule) px-2 py-1 ${
                    previewContext() === option.id ? "bg-fill-selected" : "bg-fill-regular"
                  }`}
                  onPress={() => {
                    previewContext.set(option.id);
                    syncDiagnostic({ open: true, focused: snap.diagnosticFocused });
                  }}
                >
                  <Text class="text-fg">{option.label}</Text>
                </View>
              ))}
            </View>

            <View
              testID="shortcut-diagnostic-area"
              role="button"
              focusable
              accessibilityLabel="Test area"
              class={`rounded-(--radius-capsule) bg-fill-regular px-3 py-2 ${
                snap.diagnosticFocused
                  ? "border-2 border-line-well-focus"
                  : "border border-line-well"
              }`}
              onFocus={() => syncDiagnostic({ open: true, focused: true })}
              onBlur={() => syncDiagnostic({ open: true, focused: false })}
              onPress={() => syncDiagnostic({ open: true, focused: true })}
              onKeyDown={(event) => {
                if (event.key === "Tab" && !event.modifiers.control && !event.modifiers.platform) {
                  syncDiagnostic({ open: true, focused: false });
                  return;
                }
                const result = evaluateShortcutDiagnostic(
                  keyEventToPress(event),
                  previewContext(),
                  props.effective(),
                );
                if (!result) return;
                syncDiagnostic({
                  open: true,
                  focused: true,
                  chord: result.chord,
                  owner: result.owner,
                  action: result.actionTitle,
                  executable: result.executable,
                });
              }}
            >
              <Text class="text-fg-muted">
                {snap.diagnosticFocused
                  ? "Press a key combination to inspect it. If nothing is received, the system may have handled it."
                  : "Focus test area to inspect a key combination"}
              </Text>
            </View>

            {snap.diagnosticLastChord ? (
              <View
                testID="shortcut-diagnostic-result"
                role="status"
                class="gap-1 rounded-(--radius-card) bg-fill-faint p-2"
              >
                <Text class="text-fg">
                  {`${snap.diagnosticLastChord} | ${ownerLabel} | ${snap.diagnosticLastAction}`}
                </Text>
                <Text class="text-fg-muted">
                  {snap.diagnosticLastExecutable ? "Executable in this context" : "Unavailable now"}
                </Text>
              </View>
            ) : null}
          </View>
        );
      }}
    </View>
  );
}
