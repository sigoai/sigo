import {
  cn,
  SegmentedToggleGroup,
  SegmentedToggleGroupItem,
  SettingsChoiceCard,
  SettingsChoiceGroup,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
} from "../../ui/index.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import {
  densitySchema,
  saveAppearance,
  themePreferenceSchema,
  useAppearance,
  type Density,
  type ResolvedTheme,
  type ThemePreference,
} from "./appearance.ts";
import { TerminalAppearance } from "./desktop-terminal-appearance.tsx";

// "Appearance" settings page (DeskAppearance board, open list of decision 0164): theme (Follow system / Dark / Light), terminal
// (font, font size, color scheme; see desktop-terminal-appearance.tsx), and layout density.

const THEMES: { value: ThemePreference; label: string }[] = [
  { value: "system", label: "Follow system" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
];

const DENSITIES: { value: Density; label: string }[] = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
];

/** Workbench thumbnail for a theme: sidebar strip plus two accent bars; `.dark` / `.light` scope supplies the theme's tokens. */
function ThemeScene({ scheme, className }: { scheme: ResolvedTheme; className?: string }) {
  return (
    <span className={cn(scheme, "flex bg-surface-ground", className)}>
      <span className="w-7/25 bg-surface-card" />
      <span className="flex flex-1 flex-col gap-1 p-2">
        <span className="h-1.5 w-7/10 rounded-capsule bg-accent" />
        <span className="h-1.5 w-9/20 rounded-capsule bg-accent opacity-60" />
      </span>
    </span>
  );
}

function ThemePreview({ theme }: { theme: ThemePreference }) {
  if (theme !== "system")
    return (
      <ThemeScene
        scheme={theme}
        className="h-18 overflow-hidden rounded-inner ring-1 ring-line-hair ring-inset"
      />
    );
  return (
    <span className="flex h-18 overflow-hidden rounded-inner ring-1 ring-line-hair ring-inset">
      <ThemeScene scheme="dark" className="flex-1" />
      <ThemeScene scheme="light" className="flex-1" />
    </span>
  );
}

export function DesktopAppearance() {
  const appearance = useAppearance();
  const desktopHost = useDesktopHost();
  return (
    <>
      <SettingsSection title="Theme">
        <SettingsGroup>
          <SettingsChoiceGroup
            aria-label="Theme"
            value={appearance.theme}
            onValueChange={(value) => {
              const theme = themePreferenceSchema.safeParse(value);
              if (theme.success) {
                saveAppearance({ theme: theme.data });
                desktopHost?.updatePreferences({ theme: theme.data });
              }
            }}
          >
            {THEMES.map(({ value, label }) => (
              <SettingsChoiceCard
                key={value}
                value={value}
                preview={<ThemePreview theme={value} />}
              >
                {label}
              </SettingsChoiceCard>
            ))}
          </SettingsChoiceGroup>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection title="Terminal">
        <TerminalAppearance appearance={appearance} />
      </SettingsSection>
      <SettingsSection title="Layout">
        <SettingsGroup>
          <SettingsRow label="Density" description="Compact makes sidebar rows and tabs shorter">
            <SegmentedToggleGroup
              type="single"
              segmentSize="sm"
              aria-label="Density"
              className="w-55"
              value={appearance.density}
              onValueChange={(value) => {
                const density = densitySchema.safeParse(value);
                if (density.success) {
                  saveAppearance({ density: density.data });
                  desktopHost?.updatePreferences({ density: density.data });
                }
              }}
            >
              {DENSITIES.map(({ value, label }) => (
                <SegmentedToggleGroupItem key={value} value={value} className="flex-1">
                  {label}
                </SegmentedToggleGroupItem>
              ))}
            </SegmentedToggleGroup>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
    </>
  );
}
