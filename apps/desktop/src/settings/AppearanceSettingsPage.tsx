import { type Accessor, linkedSignal, setColorScheme, Text, View } from "nsh";
import { Radio, RadioGroup } from "nsh/base";
import { SigoWebSurface, type WebSurfaceSnapshot, type WindowChromeSliceVm } from "sigo-native";

import type { ShellSignals } from "../shell/shell-signals.ts";
import { TerminalTextSettings } from "../terminal/index.ts";
import { SettingsRow, SettingsSection, SettingsSwitch, themeColor } from "../ui/index.ts";

export type ThemeChoice = "system" | "light" | "dark";
export type DensityChoice = "comfortable" | "compact";

export interface AppearanceSettingsPageProps {
  readonly theme: Accessor<"dark" | "light">;
  readonly snapshot: ShellSignals;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly windowChrome?: Accessor<WindowChromeSliceVm>;
  readonly onThemeChange?: (choice: ThemeChoice) => void;
}

type Scheme = "dark" | "light";

const THEMES: readonly { readonly id: ThemeChoice; readonly label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

/** Appearance (`DeskAppearance.dc.html`, Decision 0167): everything judged by eye. */
export function AppearanceSettingsPage(props: AppearanceSettingsPageProps) {
  const theme = linkedSignal<ThemeChoice>(() => {
    const kept = props.windowChrome?.().themePreference ?? props.webSurface?.().theme;
    return kept === "light" || kept === "dark" || kept === "system" ? kept : props.theme();
  });
  const density = linkedSignal<DensityChoice>(() =>
    (props.windowChrome?.().density ?? props.webSurface?.().density) === "compact"
      ? "compact"
      : "comfortable",
  );

  function save() {
    void SigoWebSurface.setAppearance(theme(), density()).catch(() => {
      // Non-fatal when the Web surface is not mounted, as in isolated fixtures.
    });
  }

  function selectTheme(choice: ThemeChoice) {
    theme.set(choice);
    try {
      setColorScheme(choice);
    } catch {
      // Non-fatal in headless test environments without a native appearance hook.
    }
    props.onThemeChange?.(choice);
    save();
  }

  return (
    <View testID="desk-settings-page-appearance" class="flex-col gap-[26px]">
      <RadioGroup accessibilityLabel="Theme" class="flex-row gap-[18px]">
        {THEMES.map((option) => (
          <Radio
            checked={theme() === option.id}
            accessibilityLabel={option.label}
            testID={`desk-settings-theme-${option.id}`}
            class="group flex-col items-center gap-2 cursor-default"
            onChange={() => selectTheme(option.id)}
          >
            <View class="w-[148px] h-[92px] flex-row overflow-hidden rounded-(--radius-row) outline-[0.5px] outline-line group-checked:outline-2 group-checked:outline-offset-2 group-checked:outline-accent group-focus-visible:outline-2 group-focus-visible:outline-line-focus">
              {option.id === "system" ? (
                <>
                  <WorkbenchPreview scheme="light" />
                  <WorkbenchPreview scheme="dark" />
                </>
              ) : (
                <WorkbenchPreview scheme={option.id} />
              )}
            </View>
            <Text class="text-(--text-body) text-fg-muted group-checked:text-fg select-none">
              {option.label}
            </Text>
          </Radio>
        ))}
      </RadioGroup>

      <TerminalTextSettings snapshot={props.snapshot} theme={props.theme} />

      <SettingsSection>
        <SettingsRow title="Compact sidebar">
          <SettingsSwitch
            testID="desk-settings-compact"
            checked={density() === "compact"}
            accessibilityLabel="Compact sidebar"
            onChange={(compact) => {
              density.set(compact ? "compact" : "comfortable");
              save();
            }}
          />
        </SettingsRow>
      </SettingsSection>
    </View>
  );
}

/** A small workbench in a theme's own tokens: the window ground, the list, and the raised card. */
function WorkbenchPreview(props: { readonly scheme: Scheme }) {
  const color = (name: string) => themeColor(name, props.scheme);
  const bar = (width: `${number}%`, name = "fill-strong") => (
    <View
      class="h-[3px] rounded-(--radius-capsule)"
      style={{ width, backgroundColor: color(name) }}
    />
  );
  return (
    <View
      class="flex-1 min-w-0 flex-row gap-[7px] py-[7px] pl-[7px] overflow-hidden"
      style={{ backgroundColor: color("surface-ground") }}
    >
      <View class="w-[22px] shrink-0 flex-col gap-[5px] pt-1">
        {bar("70%")}
        {bar("100%")}
        {bar("100%")}
      </View>
      <View
        class="flex-1 flex-col gap-1.5 p-[9px] rounded-l-(--radius-inner)"
        style={{ backgroundColor: color("surface-pane") }}
      >
        {bar("70%")}
        {bar("100%")}
        {bar("40%", "accent")}
      </View>
    </View>
  );
}
