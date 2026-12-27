import { TERMINAL_SCHEME_NAMES, terminalPalette, type TerminalScheme } from "@sigo/design-tokens";
import { type Accessor, Text, View } from "nsh";
import type { ShellCommand } from "sigo-native";
import { SigoShell } from "sigo-native";

import type { ShellSignals } from "../../shell/shell-signals.ts";
import {
  SettingsMenuButton,
  SettingsRow,
  SettingsSection,
  SettingsSlider,
  SettingsSwitch,
} from "../../ui/index.ts";
import { TERMINAL_FONT_FAMILIES, TERMINAL_FONT_SIZES } from "../terminal-options.ts";

const SCHEME_LABELS: Readonly<Record<TerminalScheme, string>> = {
  theme: "Follow theme",
  sigo: "Sigo",
  contrast: "High contrast",
  paper: "Paper",
};

/** The stored mode names which Option keys act as Alt. */
const OPTION_MODES = [
  { mode: "false", label: "Off" },
  { mode: "left", label: "Left" },
  { mode: "right", label: "Right" },
  { mode: "true", label: "Both" },
] as const;

const MIN_SIZE = TERMINAL_FONT_SIZES[0];
const MAX_SIZE = TERMINAL_FONT_SIZES[TERMINAL_FONT_SIZES.length - 1] ?? MIN_SIZE;
const PREVIEW_LINE_HEIGHT = 1.5;
const ANSI_GREEN = 2;
const ANSI_YELLOW = 3;

function dispatch(intent: ShellCommand) {
  void SigoShell.dispatch(intent);
}

interface TerminalSettingsProps {
  readonly snapshot: ShellSignals;
}

/** Terminal text (`DeskAppearance.dc.html`): one preview answers every choice below it. */
export function TerminalTextSettings(
  props: TerminalSettingsProps & { readonly theme: Accessor<"dark" | "light"> },
) {
  const scheme = () =>
    TERMINAL_SCHEME_NAMES.find((name) => name === props.snapshot.terminal().terminalColorScheme) ??
    "theme";
  return (
    <SettingsSection testID="desktop-terminal-text-settings" title="Terminal">
      {() => (
        <TerminalPreview
          scheme={scheme()}
          theme={props.theme()}
          family={props.snapshot.terminal().terminalFontFamily}
          sizePx={props.snapshot.terminal().terminalFontSizePx}
        />
      )}
      <View class="flex-col">
        <SettingsRow title="Colors">
          <SettingsMenuButton
            testID="terminal-colors"
            label={SCHEME_LABELS[scheme()]}
            accessibilityLabel={`Colors, ${SCHEME_LABELS[scheme()]}`}
            menuId="terminal-colors"
            items={() =>
              (["theme", "sigo", "contrast", "paper"] as const).map((name) => ({
                id: name,
                label: SCHEME_LABELS[name],
                checked: scheme() === name,
                onSelect: () => dispatch({ type: "setTerminalColorScheme", scheme: name }),
              }))
            }
          />
        </SettingsRow>
        <SettingsRow title="Font">
          <SettingsMenuButton
            testID="terminal-font-family"
            label={props.snapshot.terminal().terminalFontFamily}
            accessibilityLabel={`Font, ${props.snapshot.terminal().terminalFontFamily}`}
            menuId="terminal-font-family"
            items={() =>
              TERMINAL_FONT_FAMILIES.map((family) => ({
                id: family,
                label: family,
                checked: props.snapshot.terminal().terminalFontFamily === family,
                onSelect: () => dispatch({ type: "setTerminalFont", family }),
              }))
            }
          />
        </SettingsRow>
        <SettingsRow title="Size" value={String(props.snapshot.terminal().terminalFontSizePx)}>
          <SettingsSlider
            testID="terminal-font-size"
            value={props.snapshot.terminal().terminalFontSizePx}
            min={MIN_SIZE}
            max={MAX_SIZE}
            accessibilityLabel="Size"
            onChange={(sizePx) => dispatch({ type: "setTerminalFont", sizePx })}
          />
        </SettingsRow>
      </View>
    </SettingsSection>
  );
}

function TerminalPreview(props: {
  readonly scheme: TerminalScheme;
  readonly theme: "dark" | "light";
  readonly family: string;
  readonly sizePx: number;
}) {
  const palette = terminalPalette(props.scheme, props.theme);
  const text = {
    color: palette.foreground,
    // A font this Mac does not have falls back to another fixed-width one, as in a terminal.
    fontFamily: `"${props.family}", ui-monospace, Menlo, monospace`,
    fontSize: props.sizePx,
    lineHeight: props.sizePx * PREVIEW_LINE_HEIGHT,
  };
  const green = { color: palette.ansi[ANSI_GREEN] };
  const dim = { color: palette.dim };
  return (
    <View
      testID="terminal-preview"
      role="image"
      accessibilityLabel="Terminal preview"
      class="h-[104px] mb-2 flex-col px-4 py-3.5 rounded-(--radius-row) overflow-hidden border-[0.5px] border-line"
      style={{ backgroundColor: palette.background }}
    >
      <Text class="truncate" style={text}>
        <Text style={green}>➜</Text>
        {" sigo "}
        <Text style={dim}>git:(</Text>
        {"main"}
        <Text style={dim}>)</Text>
        {" pnpm check"}
      </Text>
      <Text class="truncate" style={text}>
        <Text style={green}>●</Text>
        {" 312 passed"}
      </Text>
      <Text class="truncate" style={text}>
        <Text style={{ color: palette.ansi[ANSI_YELLOW] }}>?</Text>
        {" Merge this branch"}
      </Text>
    </View>
  );
}

/** How keys behave in a terminal (`DeskKeyboardSettings.dc.html`, "In terminals"). */
export function TerminalKeySettings(props: TerminalSettingsProps) {
  const option = () =>
    OPTION_MODES.find(({ mode }) => mode === props.snapshot.terminal().terminalOptionAsAlt) ??
    OPTION_MODES[0];
  return (
    <SettingsSection testID="desktop-terminal-key-settings" title="In terminals">
      <SettingsRow title="Copy on select">
        <SettingsSwitch
          testID="terminal-copy-on-select"
          checked={props.snapshot.terminal().terminalCopyOnSelect}
          accessibilityLabel="Copy on select"
          onChange={(enabled) => dispatch({ type: "setTerminalCopyOnSelect", enabled })}
        />
      </SettingsRow>
      <SettingsRow title="Use Option as Alt">
        <SettingsMenuButton
          testID="terminal-option-as-alt"
          label={option().label}
          accessibilityLabel={`Use Option as Alt, ${option().label}`}
          menuId="terminal-option-as-alt"
          items={() =>
            OPTION_MODES.map(({ mode, label }) => ({
              id: mode,
              label,
              checked: option().mode === mode,
              onSelect: () => dispatch({ type: "setTerminalOptionAsAlt", mode }),
            }))
          }
        />
      </SettingsRow>
      <SettingsRow title="Secure Keyboard Entry" description="Other apps can't read what you type">
        <SettingsSwitch
          testID="terminal-secure-keyboard-entry"
          checked={props.snapshot.terminal().secureKeyboardEntryManual}
          accessibilityLabel="Secure Keyboard Entry"
          onChange={(enabled) => dispatch({ type: "setSecureKeyboardEntry", enabled })}
        />
      </SettingsRow>
    </SettingsSection>
  );
}
