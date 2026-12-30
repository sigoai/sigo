// The theme of the app, and the colors and the size of its terminals (board IOSSettings, state appearance).
import type { TerminalScheme } from "@sigo/design-tokens";
import { useStore } from "@sigo/state/react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { paletteFor } from "../platform/theme/palette.ts";
import type { ResolvedTheme } from "../platform/theme/themePreference.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { useTerminalPalette } from "../platform/theme/useTerminalPalette.ts";
import {
  appearancePreferenceStore,
  terminalFontSizeStore,
  terminalSchemeStore,
  type AppearancePreference,
} from "../storage/preferences-storage.ts";
import { Slider, type MenuOption } from "../ui/index.ts";
import { Group, PickRow, RowFrame } from "./settings-parts.tsx";

const THEMES: readonly {
  readonly value: AppearancePreference;
  readonly name: string;
  readonly faces: readonly ResolvedTheme[];
}[] = [
  { value: "system", name: "System", faces: ["light", "dark"] },
  { value: "light", name: "Light", faces: ["light"] },
  { value: "dark", name: "Dark", faces: ["dark"] },
];

const SCHEMES: readonly MenuOption<TerminalScheme>[] = [
  { value: "theme", label: "Follow theme" },
  { value: "sigo", label: "Sigo" },
  { value: "contrast", label: "High contrast" },
  { value: "paper", label: "Paper" },
];

const MIN_SIZE = 10;
/** Pinching a terminal can go further; the slider then ends at that size. */
const MAX_SIZE = 20;
/** Height of a line of the preview for each point of text. */
const LINE = 20 / 13;

export function AppearancePage() {
  const scheme = useStore(terminalSchemeStore, (value) => value);
  const size = useStore(terminalFontSizeStore, (value) => value);
  return (
    <>
      <Themes />
      <Group label="Terminal" top={<TerminalPreview size={size} />}>
        <PickRow
          name="Colors"
          options={SCHEMES}
          value={scheme}
          onSelect={(value) => terminalSchemeStore.setState(value)}
          testID="settings-terminal-theme"
        />
        <RowFrame>
          <Text className="flex-1 text-title text-fg">Size</Text>
          <Text className="text-title tabular-nums text-fg-muted" testID="settings-terminal-size">
            {size}
          </Text>
          <View className="pl-[8px]">
            <Slider
              value={size}
              min={Math.min(MIN_SIZE, size)}
              max={Math.max(MAX_SIZE, size)}
              onChange={(value) => terminalFontSizeStore.setState(value)}
              accessibilityLabel="Size"
              testID="settings-terminal-size-slider"
            />
          </View>
        </RowFrame>
      </Group>
    </>
  );
}

/** Small phones drawn from the real themes. */
function Themes() {
  const chosen = useStore(appearancePreferenceStore, (value) => value);
  const android = useMobilePlatform() === "android";
  const strong = android ? "font-medium" : "font-semibold";
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel="Theme"
      className="flex-row gap-[4px] px-[16px]"
    >
      {THEMES.map(({ value, name, faces }) => {
        const on = value === chosen;
        return (
          <Pressable
            key={value}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={name}
            onPress={() => appearancePreferenceStore.setState(value)}
            testID={`settings-theme-${value}`}
            className={`flex-1 items-center gap-[8px] rounded-[20px] pb-[10px] pt-[12px] ${on ? "bg-fill-selected" : ""}`}
          >
            <View
              className="h-[116px] w-[66px] flex-row overflow-hidden rounded-[14px] border-line"
              style={styles.hair}
            >
              {faces.map((face, index) => (
                <Face key={face} theme={face} fromRight={index > 0} />
              ))}
            </View>
            <Text
              // Three words side by side on the narrowest phone.
              maxFontSizeMultiplier={1.4}
              className={`text-body ${on ? `text-fg ${strong}` : "text-fg-muted"}`}
            >
              {name}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const FACE_ROWS = [32, 24, 30, 20] as const;

/** One phone in one theme. For `System` each half shows its side of a whole phone. */
function Face({
  theme,
  fromRight,
}: {
  readonly theme: ResolvedTheme;
  readonly fromRight: boolean;
}) {
  const colors = paletteFor(theme, useMobilePlatform());
  return (
    <View className="flex-1 overflow-hidden" style={{ backgroundColor: colors.surfaceCanvas }}>
      <View
        className={`absolute top-0 h-[116px] w-[66px] gap-[8px] px-[9px] py-[12px] ${fromRight ? "right-0" : "left-0"}`}
      >
        <View
          className="mb-[5px] h-[4px] w-[26px] rounded-full"
          style={{ backgroundColor: colors.fg }}
        />
        {FACE_ROWS.map((width, index) => (
          <View key={width} className="flex-row items-center gap-[4px]">
            <View
              className="size-[8px] rounded-full"
              style={{
                backgroundColor: index === 0 ? colors.statusAttention : colors.fillKeyActive,
              }}
            />
            <View
              className="h-[3px] rounded-full"
              style={{ width, backgroundColor: colors.fillKeyActive }}
            />
          </View>
        ))}
        <View
          className="absolute bottom-[7px] left-[9px] h-[13px] w-[48px] rounded-full"
          style={{ backgroundColor: colors.fillStrong }}
        />
      </View>
    </View>
  );
}

/** A terminal takes the size chosen here and not that of the system. */
const LINE_OF_TERMINAL = {
  numberOfLines: 1,
  ellipsizeMode: "clip",
  allowFontScaling: false,
  className: "font-mono",
} as const;

/** Answers every choice below it, so none of them needs a sentence. As tall as its largest text, so the slider stays put. */
function TerminalPreview({ size }: { readonly size: number }) {
  const { background, foreground, dim, ansi } = useTerminalPalette();
  const android = useMobilePlatform() === "android";
  const fontSize = Math.min(size, MAX_SIZE);
  // oxlint-disable-next-line sigo/shell-visual-literal -- the size that the person chose for the terminal, not the app's type
  const text = { fontSize, lineHeight: Math.round(fontSize * LINE), color: foreground };
  const green = { color: ansi[2] };
  const faint = { color: dim };
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel="Terminal preview"
      className={`mx-[8px] mb-[4px] mt-[8px] h-[100px] justify-center overflow-hidden border-line px-[14px] ${android ? "rounded-[16px]" : "rounded-[18px]"}`}
      style={[styles.hair, { backgroundColor: background }]}
    >
      <Text {...LINE_OF_TERMINAL} style={text}>
        <Text style={green}>➜</Text> sigo <Text style={faint}>git:(</Text>main
        <Text style={faint}>)</Text> pnpm check
      </Text>
      <Text {...LINE_OF_TERMINAL} style={text}>
        <Text style={green}>●</Text> All checks passed
      </Text>
      <Text {...LINE_OF_TERMINAL} style={text}>
        <Text style={faint}>❯</Text> Type here, or answer an agent
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({ hair: { borderWidth: StyleSheet.hairlineWidth } });
