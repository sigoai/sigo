import type { EffectiveShortcutBindings, ShortcutPress } from "@sigo/keymap";
import { type Accessor, computed, type KeyEvent, signal, Text, View } from "nsh";
import { type ShortcutsSnapshot, SigoShortcuts } from "sigo-native";

import {
  type DiagnosticPreviewContext,
  evaluateShortcutDiagnostic,
} from "./shortcut-diagnostics.ts";
import { shortcutSurfaceTokens } from "./tokens.ts";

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
  const tokens = computed(() => shortcutSurfaceTokens(props.theme ?? "dark"));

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
      class="gap-2 p-3"
      style={{
        backgroundColor: tokens().surfaceGroup,
        borderColor: tokens().lineHair,
        borderWidth: 1,
        borderRadius: tokens().radiusCard,
      }}
    >
      {() => {
        const snap = props.shortcuts();
        if (!snap.diagnosticOpen) {
          return (
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-1 gap-0.5">
                <Text style={{ color: tokens().fg }}>Test a shortcut</Text>
                <Text style={{ color: tokens().fgMuted }}>
                  See which part of Sigo receives a key press. Trial presses are never saved.
                </Text>
              </View>
              <View
                testID="shortcut-diagnostic-open"
                role="button"
                class="px-3 py-1"
                style={{
                  backgroundColor: tokens().fillRegular,
                  borderRadius: tokens().radiusCapsule,
                }}
                onPress={() => syncDiagnostic({ open: true, focused: true })}
              >
                <Text style={{ color: tokens().fg }}>Test shortcut</Text>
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
              <Text style={{ color: tokens().fg }}>Shortcut diagnostics</Text>
              <View
                testID="shortcut-diagnostic-close"
                role="button"
                class="px-3 py-1"
                style={{
                  backgroundColor: tokens().fillRegular,
                  borderRadius: tokens().radiusCapsule,
                }}
                onPress={() => syncDiagnostic({ open: false, focused: false })}
              >
                <Text style={{ color: tokens().fg }}>Close test</Text>
              </View>
            </View>

            <View class="flex-row items-center gap-2">
              <Text style={{ color: tokens().fgMuted }}>Preview context</Text>
              {CONTEXT_OPTIONS.map((option) => (
                <View
                  testID={`shortcut-diagnostic-context-${option.id}`}
                  role="button"
                  class="px-2 py-1"
                  style={{
                    backgroundColor:
                      previewContext() === option.id ? tokens().fillSelected : tokens().fillRegular,
                    borderRadius: tokens().radiusCapsule,
                  }}
                  onPress={() => {
                    previewContext.set(option.id);
                    syncDiagnostic({ open: true, focused: snap.diagnosticFocused });
                  }}
                >
                  <Text style={{ color: tokens().fg }}>{option.label}</Text>
                </View>
              ))}
            </View>

            <View
              testID="shortcut-diagnostic-area"
              role="button"
              focusable
              accessibilityLabel="Test area"
              class="px-3 py-2"
              style={{
                backgroundColor: tokens().fillRegular,
                borderColor: snap.diagnosticFocused ? tokens().lineFocus : tokens().lineWell,
                borderWidth: snap.diagnosticFocused ? 2 : 1,
                borderRadius: tokens().radiusCapsule,
              }}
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
              <Text style={{ color: tokens().fgMuted }}>
                {snap.diagnosticFocused
                  ? "Press a key combination to inspect it. If nothing is received, the system may have handled it."
                  : "Focus test area to inspect a key combination"}
              </Text>
            </View>

            {snap.diagnosticLastChord ? (
              <View
                testID="shortcut-diagnostic-result"
                role="status"
                class="gap-1 p-2"
                style={{
                  backgroundColor: tokens().fillFaint,
                  borderRadius: tokens().radiusCard,
                }}
              >
                <Text style={{ color: tokens().fg }}>
                  {`${snap.diagnosticLastChord} | ${ownerLabel} | ${snap.diagnosticLastAction}`}
                </Text>
                <Text style={{ color: tokens().fgMuted }}>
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
