import { terminalPalette, type TerminalPalette } from "@sigo/design-tokens";
import { useId } from "react";

import {
  cn,
  NativeSelect,
  NativeSelectOption,
  SettingsChoiceCard,
  SettingsChoiceGroup,
  SettingsGroup,
  SettingsRow,
  Slider,
} from "../../ui/index.ts";
import {
  saveAppearance,
  TERMINAL_FONT_SIZE,
  terminalFontSchema,
  terminalSchemeSchema,
  type Appearance,
  type TerminalSchemePreference,
} from "./appearance.ts";
import { TERMINAL_FONTS, terminalFontAvailable } from "./terminal-appearance.ts";

// DeskAppearance "Terminal" section: font, font size, and color scheme. Only updates local rendering preferences;
// while observing, font size only scales the local view, and only after taking control does the new glyph width
// update the PTY size on the computer (see terminal-observer.tsx).

const SCHEMES: { value: TerminalSchemePreference; label: string }[] = [
  { value: "sigo", label: "Sigo" },
  { value: "contrast", label: "High contrast" },
  { value: "paper", label: "Paper" },
  { value: "theme", label: "Follow theme" },
];

/** Color scheme preview sample matching the DeskAppearance board. */
function SchemeSample({ palette, className }: { palette: TerminalPalette; className?: string }) {
  const [, , green, yellow] = palette.ansi;
  return (
    <samp
      className={cn(
        "block overflow-hidden px-2 py-1.5 font-mono text-caption whitespace-pre",
        className,
      )}
      style={{ background: palette.background, color: palette.foreground }}
    >
      <span style={{ color: green }}>●</span> pnpm check
      {"\n"}
      <span style={{ color: yellow }}>?</span> move to done?{"\n"}
      <span style={{ color: palette.dim }}>{"  "}2 Wait until I finish testing</span>
    </samp>
  );
}

function SchemePreview({ scheme }: { scheme: TerminalSchemePreference }) {
  if (scheme !== "theme") {
    return (
      <SchemeSample palette={terminalPalette(scheme, "dark")} className="h-15 rounded-inner" />
    );
  }
  // Follow theme: dark (Sigo) on the left half, light (Paper) on the right half.
  return (
    <span className="flex h-15 overflow-hidden rounded-inner">
      <SchemeSample palette={terminalPalette("theme", "dark")} className="flex-1" />
      <SchemeSample palette={terminalPalette("theme", "light")} className="flex-1" />
    </span>
  );
}

export function TerminalAppearance({ appearance }: { appearance: Appearance }) {
  const fontId = useId();
  return (
    <SettingsGroup>
      <SettingsRow
        label="Font"
        description="Monospace font; CJK characters align in two columns"
        htmlFor={fontId}
      >
        <NativeSelect
          id={fontId}
          size="sm"
          aria-label="Terminal font"
          value={appearance.terminalFont}
          onChange={(event) => {
            const font = terminalFontSchema.safeParse(event.target.value);
            if (font.success) saveAppearance({ terminalFont: font.data });
          }}
        >
          {TERMINAL_FONTS.map(({ value, label }) => {
            const available = terminalFontAvailable(value);
            return (
              <NativeSelectOption key={value} value={value} disabled={!available}>
                {available ? label : `${label} · not installed`}
              </NativeSelectOption>
            );
          })}
        </NativeSelect>
      </SettingsRow>
      <SettingsRow
        label="Font size"
        description="While observing, only the local view scales; the PTY size on the computer stays the same"
      >
        <Slider
          className="w-40"
          min={TERMINAL_FONT_SIZE.min}
          max={TERMINAL_FONT_SIZE.max}
          step={1}
          value={[appearance.terminalFontSize]}
          thumbAriaLabel="Terminal font size"
          valueSuffix="px"
          onValueChange={([value]) => {
            if (value !== undefined && value !== appearance.terminalFontSize)
              saveAppearance({ terminalFontSize: value });
          }}
        />
        <span className="w-9 text-right font-mono">{appearance.terminalFontSize}px</span>
      </SettingsRow>
      <SettingsRow label="Color scheme" layout="stacked">
        <SettingsChoiceGroup
          aria-label="Terminal color scheme"
          className="gap-2.5"
          value={appearance.terminalScheme}
          onValueChange={(value) => {
            const scheme = terminalSchemeSchema.safeParse(value);
            if (scheme.success) saveAppearance({ terminalScheme: scheme.data });
          }}
        >
          {SCHEMES.map(({ value, label }) => (
            <SettingsChoiceCard
              key={value}
              value={value}
              className="text-body-sm"
              preview={<SchemePreview scheme={value} />}
            >
              {label}
            </SettingsChoiceCard>
          ))}
        </SettingsChoiceGroup>
      </SettingsRow>
    </SettingsGroup>
  );
}
