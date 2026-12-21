import { type Accessor, linkedSignal, setColorScheme, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  type ComputerSnapshot,
  type LayoutShellSnapshot,
  type ShellSnapshot,
  type ShortcutsSnapshot,
  SigoComputer,
  SigoWebSurface,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
  type WindowChromeSliceVm,
} from "sigo-native";

import { ComputerServiceCard } from "../computer/index.ts";
import { KeyboardSettingsView } from "../shortcuts/index.ts";
import { TerminalSettingsControls } from "../terminal/index.ts";
import { Button, confirmAlert } from "../ui/index.ts";
import { UpdatesSettingsControls } from "../updater/UpdatePrompts.tsx";

export interface GeneralSettingsPageProps {
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly onNavigateSection?: (section: "computer" | "updates") => void;
}

async function handleRemoveSigo() {
  const confirmed = await confirmAlert({
    title: "Remove Sigo from this computer?",
    description:
      "This stops the local computer service, turns off Start in the background at login, and unlinks this computer.",
    confirmLabel: "Remove Sigo",
    cancelLabel: "Cancel",
    destructive: true,
  });
  if (confirmed) {
    void SigoComputer.removeSigo();
  }
}

/**
 * Native General settings page (`DeskSettingsGeneral.dc.html`, Decision 0143 / 0158).
 *
 * Hosts Startup (`Start in the background at login`) and Advanced (`Remove Sigo` with native
 * `AlertDialog` confirmation). All changes apply immediately with no Save button.
 */
export function GeneralSettingsPage(props: GeneralSettingsPageProps) {
  const openAtLogin = () => Boolean(props.computerSnapshot?.().openAtLogin);
  const coreConnected = () => props.computerSnapshot?.().corePhase === "connected";
  const choosingCore = signal(false);
  const coreSocket = signal("");
  const coreError = signal("");
  const selectingCore = signal(false);

  function chooseCore() {
    coreSocket.set(props.computerSnapshot?.().coreSocket ?? "");
    coreError.set("");
    choosingCore.set(true);
  }

  async function selectCore() {
    if (selectingCore()) return;
    selectingCore.set(true);
    coreError.set("");
    try {
      await SigoComputer.selectCore(coreSocket().trim());
      choosingCore.set(false);
    } catch (error) {
      coreError.set(String(error));
    } finally {
      selectingCore.set(false);
    }
  }

  return (
    <View testID="desk-settings-page-general" class="flex-col gap-4">
      <View class="flex-col gap-2">
        <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">Startup</Text>
        <View class="rounded-(--radius-card) bg-surface-group px-3 py-2 flex-row items-center justify-between gap-3">
          <View class="flex-1 flex-col gap-0.5">
            <Text class="text-(--text-body) text-fg select-none">
              Start in the background at login
            </Text>
            <Text class="text-(--text-label) text-fg-muted select-none">
              Keeps this computer online for your phone, with no window open
            </Text>
          </View>
          <View
            testID="desk-settings-general-login-switch"
            role="switch"
            focusable
            accessibilityLabel="Start in the background at login"
            accessibilityState={{ checked: openAtLogin() }}
            class={`w-[36px] h-[20px] rounded-(--radius-capsule) p-0.5 flex-row items-center cursor-default ${
              openAtLogin() ? "bg-fill-switch-on justify-end" : "bg-fill-switch-off justify-start"
            }`}
            onPress={() => {
              void SigoComputer.setOpenAtLogin(!openAtLogin());
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                void SigoComputer.setOpenAtLogin(!openAtLogin());
              }
            }}
          >
            <View class="w-4 h-4 rounded-(--radius-capsule) bg-fill-switch-thumb" />
          </View>
        </View>
      </View>

      <View class="flex-col gap-2">
        <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">Advanced</Text>
        <View class="rounded-(--radius-card) bg-surface-group px-3">
          <View class="py-2 flex-row items-center justify-between gap-3">
            <View class="flex-1 flex-col gap-0.5">
              <Text class="text-(--text-body) text-fg select-none">Local core</Text>
              <View class="flex-row gap-1.5 items-center">
                <View
                  class={
                    coreConnected()
                      ? "w-[7px] h-[7px] rounded-full bg-status-done"
                      : "w-[7px] h-[7px] rounded-full border border-status-attention"
                  }
                />
                <Text class="text-(--text-label) text-fg-muted select-none">
                  {() =>
                    coreConnected() ? "Connected to herdr-core" : "herdr-core not responding"
                  }
                </Text>
              </View>
            </View>
            <Button
              testID="desk-settings-general-choose-core"
              size="sm"
              label={coreConnected() ? "Change..." : "Choose core"}
              onPress={chooseCore}
            />
            {() =>
              coreConnected() ? null : (
                <Button size="sm" label="Find again" onPress={() => void SigoComputer.retry()} />
              )
            }
          </View>
          {() =>
            choosingCore() ? (
              <View class="flex-col gap-2 pb-3">
                <Text class="text-(--text-label) text-fg-muted">Core socket path</Text>
                <Input
                  testID="desk-settings-general-core-path"
                  class="h-[30px] px-2 rounded-(--radius-row) bg-fill-regular text-fg"
                  value={coreSocket()}
                  autoCorrect={false}
                  accessibilityLabel="Core socket path"
                  onChange={({ value }) => coreSocket.set(value)}
                />
                {() =>
                  coreError() ? (
                    <Text role="alert" class="text-(--text-label) text-danger">
                      {coreError()}
                    </Text>
                  ) : null
                }
                <View class="flex-row justify-end gap-2">
                  <Button
                    size="sm"
                    label="Cancel"
                    disabled={selectingCore()}
                    onPress={() => choosingCore.set(false)}
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    label="Choose core"
                    disabled={!coreSocket().trim() || selectingCore()}
                    onPress={() => void selectCore()}
                  />
                </View>
              </View>
            ) : null
          }
          <View class="border-t border-line-hair py-2 flex-row items-center justify-between gap-3">
            <View class="flex-1 flex-col gap-0.5">
              <Text class="text-(--text-body) text-fg select-none">
                Remove Sigo from this computer
              </Text>
              <Text class="text-(--text-label) text-fg-muted select-none">
                Stops the computer service and removes its system registration
              </Text>
            </View>
            <Button
              testID="desk-settings-general-remove-sigo"
              variant="danger"
              size="sm"
              label="Remove Sigo..."
              accessibilityLabel="Remove Sigo from this computer"
              onPress={() => void handleRemoveSigo()}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

export type ThemeChoice = "system" | "light" | "dark";
export type DensityChoice = "comfortable" | "compact";

export interface AppearanceSettingsPageProps {
  readonly theme: Accessor<"dark" | "light">;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly windowChrome?: Accessor<WindowChromeSliceVm>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly onThemeChange?: (choice: ThemeChoice) => void;
}

const THEME_CHOICES: readonly { readonly id: ThemeChoice; readonly label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

const DENSITY_CHOICES: readonly { readonly id: DensityChoice; readonly label: string }[] = [
  { id: "comfortable", label: "Comfortable" },
  { id: "compact", label: "Compact" },
];

/**
 * Native Appearance settings page (`DeskAppearance.dc.html`, Decision 0143 / 0158).
 *
 * Applies theme changes live and uses the application's Web surface preference controller to
 * persist and synchronize them to both windows, the layout, and the resident Web surface.
 */
export function AppearanceSettingsPage(props: AppearanceSettingsPageProps) {
  const initialTheme = (): ThemeChoice => {
    const pref = props.windowChrome?.().themePreference ?? props.webSurface?.().theme;
    if (pref === "light" || pref === "dark" || pref === "system") return pref;
    return props.theme();
  };
  const initialDensity = (): DensityChoice =>
    (props.windowChrome?.().density ?? props.webSurface?.().density) === "compact"
      ? "compact"
      : "comfortable";

  const selectedTheme = linkedSignal<ThemeChoice>(initialTheme);
  const selectedDensity = linkedSignal<DensityChoice>(initialDensity);

  function selectTheme(choice: ThemeChoice) {
    selectedTheme.set(choice);
    try {
      setColorScheme(choice);
    } catch {
      // Non-fatal in headless test environments without a native appearance hook.
    }
    props.onThemeChange?.(choice);
    void SigoWebSurface.setAppearance(choice, selectedDensity()).catch(() => {
      // Non-fatal when Web surface is not mounted (e.g., isolated fixtures).
    });
  }

  function selectDensity(choice: DensityChoice) {
    selectedDensity.set(choice);
    void SigoWebSurface.setAppearance(selectedTheme(), choice).catch(() => {
      // Non-fatal when Web surface is not mounted.
    });
  }

  return (
    <View testID="desk-settings-page-appearance" class="flex-col gap-6">
      <View class="flex-col gap-2">
        <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">Theme</Text>
        <View
          role="radiogroup"
          accessibilityLabel="Theme"
          class="rounded-(--radius-card) bg-surface-card border border-line-hair p-3 flex-row gap-3"
        >
          {THEME_CHOICES.map((option) => (
            <View
              testID={`desk-settings-theme-${option.id}`}
              role="radio"
              focusable
              accessibilityLabel={`${option.label} theme`}
              accessibilityState={{ checked: selectedTheme() === option.id }}
              class={`flex-1 flex-col gap-2 p-2.5 rounded-(--radius-card) border cursor-default ${
                selectedTheme() === option.id
                  ? "border-accent bg-fill-selected"
                  : "border-line-hair bg-surface-ground hover:bg-fill-hover"
              }`}
              onPress={() => selectTheme(option.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  selectTheme(option.id);
                }
              }}
            >
              <View class="h-[46px] rounded-(--radius-row) bg-fill-regular flex-row overflow-hidden">
                <View class="w-[24px] bg-fill-strong" />
                <View class="flex-1 flex-col gap-1.5 p-2">
                  <View class="h-1.5 w-[70%] rounded-(--radius-capsule) bg-fill-strong" />
                  <View class="h-1.5 w-[45%] rounded-(--radius-capsule) bg-fill-faint" />
                </View>
              </View>
              <Text class="text-(--text-body) font-medium text-fg select-none">{option.label}</Text>
            </View>
          ))}
        </View>
      </View>

      <View class="flex-col gap-2">
        <Text class="px-3 text-(--text-body) font-semibold text-fg select-none">Layout</Text>
        <View class="rounded-(--radius-card) bg-surface-card border border-line-hair px-3 py-2.5 flex-row items-center justify-between gap-3">
          <View class="flex-1 flex-col gap-0.5">
            <Text class="text-(--text-body) text-fg select-none">Density</Text>
            <Text class="text-(--text-label) text-fg-muted select-none">
              Compact makes sidebar rows and tabs shorter
            </Text>
          </View>
          <View
            role="radiogroup"
            accessibilityLabel="Density"
            class="flex-row gap-1 p-0.5 rounded-(--radius-row) bg-fill-regular"
          >
            {DENSITY_CHOICES.map((option) => (
              <View
                testID={`desk-settings-density-${option.id}`}
                role="radio"
                focusable
                accessibilityLabel={`${option.label} density`}
                accessibilityState={{ checked: selectedDensity() === option.id }}
                class={`px-3 py-1 rounded-(--radius-inner) cursor-default ${
                  selectedDensity() === option.id ? "bg-surface-card" : "bg-transparent"
                }`}
                onPress={() => selectDensity(option.id)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    selectDensity(option.id);
                  }
                }}
              >
                <Text
                  class={`text-(--text-label) select-none ${
                    selectedDensity() === option.id ? "text-fg font-medium" : "text-fg-muted"
                  }`}
                >
                  {option.label}
                </Text>
              </View>
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}

export interface ShortcutsSettingsPageProps {
  readonly shortcuts?: Accessor<ShortcutsSnapshot>;
  readonly theme: Accessor<"dark" | "light">;
}

/** Native Shortcuts settings page embedding `KeyboardSettingsView` (`DP-107`..`DP-117`). */
export function ShortcutsSettingsPage(props: ShortcutsSettingsPageProps) {
  return (
    <View testID="desk-settings-page-shortcuts" class="flex-col gap-4">
      {props.shortcuts ? (
        <KeyboardSettingsView shortcuts={props.shortcuts} />
      ) : (
        <Text class="text-(--text-body) text-fg-muted select-none">
          Keyboard shortcuts are unavailable in this session.
        </Text>
      )}
    </View>
  );
}

export interface TerminalSettingsPageProps {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly theme: Accessor<"dark" | "light">;
}

/** Native Terminal settings page embedding `TerminalSettingsControls` (`NT-08`, Decision 0158). */
export function TerminalSettingsPage(props: TerminalSettingsPageProps) {
  return (
    <View testID="desk-settings-page-terminal" class="flex-col gap-4">
      <TerminalSettingsControls snapshot={props.snapshot} theme={props.theme} />
    </View>
  );
}

export interface ThisComputerSettingsPageProps {
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly theme: Accessor<"dark" | "light">;
}

/** Native This computer settings page embedding `ComputerServiceCard` (`DP-006`..`DP-020`). */
export function ThisComputerSettingsPage(props: ThisComputerSettingsPageProps) {
  if (props.computerSnapshot) {
    void SigoComputer.refresh().catch(() => {
      // The existing snapshot remains visible while diagnostics are unavailable.
    });
  }
  return (
    <View testID="desk-settings-page-computer" class="flex-col gap-4">
      {props.computerSnapshot ? (
        <ComputerServiceCard
          snapshot={props.computerSnapshot}
          theme={props.theme}
          {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
        />
      ) : (
        <Text class="text-(--text-body) text-fg-muted select-none">
          Local computer service status is unavailable.
        </Text>
      )}
    </View>
  );
}

export interface UpdatesSettingsPageProps {
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly theme: Accessor<"dark" | "light">;
}

/** Native Updates settings page embedding `UpdatePrompts` settings controls (`DP-120`..`DP-125`). */
export function UpdatesSettingsPage(props: UpdatesSettingsPageProps) {
  return (
    <View testID="desk-settings-page-updates" class="flex-col gap-4">
      {props.updaterSnapshot ? (
        <UpdatesSettingsControls snapshot={props.updaterSnapshot} />
      ) : (
        <Text class="text-(--text-body) text-fg-muted select-none">
          Update status is unavailable in this session.
        </Text>
      )}
    </View>
  );
}
