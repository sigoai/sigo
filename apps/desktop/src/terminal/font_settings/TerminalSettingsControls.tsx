import { type Accessor, computed, Text, View } from "nsh";
import { type ShellSnapshot, SigoShell } from "sigo-native";

import {
  TERMINAL_FONT_FAMILIES,
  TERMINAL_OPTION_CHOICES,
  terminalVisualTokens,
} from "../tokens.ts";

export interface TerminalSettingsControlsProps {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly theme?: "dark" | "light" | Accessor<"dark" | "light">;
}

/**
 * Native desktop terminal typography, Option-as-Alt, Secure Keyboard Entry, and File Peek
 * controls aligned with `DeskAppearance`, `TerminalOptionSettings`, and `TerminalKeyboardAccess`
 * design boards (`DP-080`, `DP-083`, `DP-102`, `NT-08`, `NT-10`).
 */
export function TerminalSettingsControls(props: TerminalSettingsControlsProps) {
  const tokens = computed(() => {
    const scheme = typeof props.theme === "function" ? props.theme() : props.theme;
    return terminalVisualTokens(scheme ?? "dark");
  });

  return (
    <View
      testID="desktop-terminal-settings"
      class="flex-col gap-1 rounded-md p-2"
      style={{
        backgroundColor: tokens().surfaceCard,
        borderColor: tokens().lineHair,
        borderWidth: 1,
      }}
    >
      <Text class="font-semibold" style={{ color: tokens().fg }}>
        Terminal
      </Text>
      <View class="flex-row flex-wrap items-center gap-2">
        <Text style={{ color: tokens().fgMuted }}>Font</Text>
        {TERMINAL_FONT_FAMILIES.map((family) => (
          <View
            testID={`terminal-font-family-${family.toLowerCase().replace(/\s+/g, "-")}`}
            role="button"
            class="rounded-full px-2 py-1"
            style={{
              backgroundColor:
                props.snapshot().terminalFontFamily === family
                  ? tokens().fillSelected
                  : tokens().surfaceFloat,
            }}
            onPress={() => {
              void SigoShell.dispatch(
                JSON.stringify({
                  type: "setTerminalFont",
                  family,
                }),
              );
            }}
          >
            <Text style={{ color: tokens().fg }}>{family}</Text>
          </View>
        ))}
      </View>

      <View class="flex-row flex-wrap items-center gap-2">
        <Text style={{ color: tokens().fgMuted }}>Font size</Text>
        <View
          testID="terminal-font-decrease"
          role="button"
          class="rounded-full px-2 py-1"
          style={{ backgroundColor: tokens().fillRegular }}
          onPress={() => {
            void SigoShell.dispatch(
              JSON.stringify({ type: "stepTerminalFontSize", direction: -1 }),
            );
          }}
        >
          <Text style={{ color: tokens().fg }}>Decrease terminal font size</Text>
        </View>
        <Text testID="terminal-font-size-label" style={{ color: tokens().fg }}>
          {() => `${props.snapshot().terminalFontSizePx} px`}
        </Text>
        <View
          testID="terminal-font-increase"
          role="button"
          class="rounded-full px-2 py-1"
          style={{ backgroundColor: tokens().fillRegular }}
          onPress={() => {
            void SigoShell.dispatch(JSON.stringify({ type: "stepTerminalFontSize", direction: 1 }));
          }}
        >
          <Text style={{ color: tokens().fg }}>Increase terminal font size</Text>
        </View>
        <View
          testID="terminal-font-reset"
          role="button"
          class="rounded-full px-2 py-1"
          style={{ backgroundColor: tokens().fillRegular }}
          onPress={() => {
            void SigoShell.dispatch(JSON.stringify({ type: "stepTerminalFontSize", direction: 0 }));
          }}
        >
          <Text style={{ color: tokens().fg }}>Reset size</Text>
        </View>
      </View>

      <View class="flex-col gap-1">
        <Text class="font-semibold" style={{ color: tokens().fg }}>
          Terminal input
        </Text>
        <Text style={{ color: tokens().fgMuted }}>Option key</Text>
        <View class="flex-row flex-wrap items-center gap-2">
          {TERMINAL_OPTION_CHOICES.map((choice) => (
            <View
              testID={`terminal-option-${choice.value}`}
              role="button"
              class="rounded-full px-2 py-1"
              style={{
                backgroundColor:
                  props.snapshot().terminalOptionAsAlt === choice.value
                    ? tokens().fillSelected
                    : tokens().surfaceFloat,
              }}
              onPress={() => {
                void SigoShell.dispatch(
                  JSON.stringify({
                    type: "setTerminalOptionAsAlt",
                    mode: choice.value,
                  }),
                );
              }}
            >
              <Text style={{ color: tokens().fg }}>{choice.label}</Text>
            </View>
          ))}
        </View>
      </View>

      <View class="flex-row items-center gap-2">
        <View
          testID="terminal-secure-keyboard-entry"
          role="button"
          class="rounded-full px-2 py-1"
          style={{ backgroundColor: tokens().fillRegular }}
          onPress={() => {
            void SigoShell.dispatch(
              JSON.stringify({
                type: "setSecureKeyboardEntry",
                enabled: !props.snapshot().secureKeyboardEntry,
              }),
            );
          }}
        >
          <Text style={{ color: tokens().fg }}>
            {() =>
              props.snapshot().secureKeyboardEntry
                ? "Secure Keyboard Entry: On"
                : "Secure Keyboard Entry: Off"
            }
          </Text>
        </View>
      </View>

      {() => {
        const snap = props.snapshot();
        const t = tokens();
        if (!snap.filePeekOpen) {
          return null;
        }
        return (
          <View
            testID="terminal-file-peek-bar"
            role="region"
            class="flex-row items-center justify-between gap-2 rounded-md px-3 py-1"
            style={{
              backgroundColor: t.surfaceFloat,
              borderColor: t.lineHair,
              borderWidth: 1,
            }}
          >
            <Text testID="terminal-file-peek-path" style={{ color: t.fg }}>
              {snap.filePeekPath}
            </Text>
            <View class="flex-row items-center gap-2">
              {snap.filePeekCanOpenExternally ? (
                <View
                  testID="terminal-file-peek-open-external"
                  role="button"
                  class="rounded-full px-2 py-1"
                  style={{ backgroundColor: t.fillRegular }}
                  onPress={() => {
                    void SigoShell.dispatch(JSON.stringify({ type: "openFilePeekExternally" }));
                  }}
                >
                  <Text style={{ color: t.fg }}>Open externally</Text>
                </View>
              ) : null}
              <View
                testID="terminal-file-peek-close"
                role="button"
                class="rounded-full px-2 py-1"
                style={{ backgroundColor: t.fillRegular }}
                onPress={() => {
                  void SigoShell.dispatch(JSON.stringify({ type: "closeFilePeek" }));
                }}
              >
                <Text style={{ color: t.fg }}>Close</Text>
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
