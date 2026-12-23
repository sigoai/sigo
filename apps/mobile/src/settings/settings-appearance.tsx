import type { TerminalScheme } from "@sigo/design-tokens";
// Settings Look section: appearance, terminal theme, and font size, with shared row icons and badges.
import { useStore } from "@sigo/state/react";
import { View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  appearancePreferenceStore,
  terminalFontSizeStore,
  terminalSchemeStore,
  type AppearancePreference,
} from "../storage/preferences-storage.ts";
import { Icon, SettingsGroup, SettingsRow, type IconName } from "../ui/index.ts";
import { settingsStyles as styles } from "./settings-styles.ts";

const fontSizeOptions = [10, 11, 12, 13, 14, 16, 18, 20, 24];

export const appearanceOptions: readonly { value: AppearancePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export const terminalSchemeOptions: readonly { value: TerminalScheme; label: string }[] = [
  { value: "theme", label: "Follow appearance" },
  { value: "sigo", label: "Sigo" },
  { value: "contrast", label: "High contrast" },
  { value: "paper", label: "Paper" },
];

export type BadgeTone = "accent" | "subtle" | "orange" | "done" | "violet" | "danger";

export function LookSettings() {
  const appearance = useStore(appearancePreferenceStore, (value) => value);
  const terminalScheme = useStore(terminalSchemeStore, (value) => value);
  const size = useStore(terminalFontSizeStore, (value) => value);
  const sizes = [...new Set([...fontSizeOptions, size])].sort((left, right) => left - right);
  return (
    <SettingsGroup
      caption="Look"
      footer="Pinch the terminal to change the font size. Only this phone changes; the computer keeps its own size."
    >
      <SettingsRow
        label="Appearance"
        leading={<RowIcon name="contrast-outline" tone="accent" />}
        menu={{
          title: "Appearance",
          options: appearanceOptions,
          value: appearance,
          onSelect: (value) => appearancePreferenceStore.setState(value),
          testID: "settings-appearance",
        }}
      />
      <SettingsRow
        label="Terminal theme"
        leading={<RowIcon name="terminal-outline" tone="subtle" />}
        menu={{
          title: "Terminal theme",
          options: terminalSchemeOptions,
          value: terminalScheme,
          onSelect: (value) => terminalSchemeStore.setState(value),
          testID: "settings-terminal-theme",
        }}
      />
      <SettingsRow
        label="Font"
        leading={<RowIcon name="text-outline" tone="subtle" />}
        menu={{
          title: "Terminal font size",
          options: sizes.map((points) => ({ value: String(points), label: `${points} pt` })),
          value: String(size),
          displayValue: `JetBrains Mono · ${size} pt`,
          onSelect: (value) => terminalFontSizeStore.setState(Number(value)),
          testID: "settings-terminal-font",
        }}
      />
    </SettingsGroup>
  );
}

export function RowIcon({ name, tone }: { name: IconName; tone: BadgeTone }) {
  const colors = useThemeColors();
  const backgroundColor = {
    accent: colors.accent,
    subtle: colors.fgSubtle,
    orange: colors.labelOrange,
    done: colors.statusDone,
    violet: colors.labelViolet,
    danger: colors.danger,
  }[tone];
  return (
    <View style={[styles.rowIcon, { backgroundColor }]}>
      <Icon
        accessible={false}
        name={name}
        size={18}
        color={tone === "accent" ? colors.fgOnAccent : colors.fillSwitchThumb}
      />
    </View>
  );
}

export function AccountBadge() {
  const colors = useThemeColors();
  return (
    <View style={[styles.accountBadge, { backgroundColor: colors.accentDim }]}>
      <View style={[styles.accountDot, { backgroundColor: colors.accent }]} />
    </View>
  );
}

export function StatusDot({ online }: { online: boolean }) {
  const colors = useThemeColors();
  return (
    <View style={styles.dotBox}>
      <View
        style={[styles.dot, { backgroundColor: online ? colors.statusDone : colors.fgSubtle }]}
      />
    </View>
  );
}
