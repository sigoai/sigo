import { type Accessor, type JSX, Text, View } from "nsh";

import { Icon } from "../ui/index.ts";
import {
  DESKTOP_SETTINGS_NAV_ITEMS,
  type DesktopSettingsSection,
  parentSettingsSection,
} from "./settings-sections.ts";

export interface DeskSettingsNavProps {
  readonly activeSection: Accessor<DesktopSettingsSection>;
  readonly onSelectSection: (section: DesktopSettingsSection) => void;
  readonly signedIn: Accessor<boolean>;
  readonly accountName: Accessor<string>;
  readonly computerNotice?: Accessor<boolean>;
}

const ORDER: readonly DesktopSettingsSection[] = [
  ...DESKTOP_SETTINGS_NAV_ITEMS.map((item) => item.id),
  "account",
];

/**
 * Settings sidebar (`DeskSettingsNav.dc.html`, Decision 0167): what the app does at the top, you at
 * the bottom. Up/Down, Home/End and Enter/Space move through it.
 */
export function DeskSettingsNav(props: DeskSettingsNavProps) {
  const selected = () => parentSettingsSection(props.activeSection()) ?? props.activeSection();
  const accountLabel = () => (props.signedIn() ? props.accountName() || "Account" : "Sign in");

  function handleKeyDown(event: { key: string }) {
    const index = ORDER.indexOf(selected());
    const target: Record<string, number> = {
      ArrowDown: (index + 1) % ORDER.length,
      ArrowUp: (index - 1 + ORDER.length) % ORDER.length,
      Home: 0,
      End: ORDER.length - 1,
    };
    const next = ORDER[target[event.key] ?? -1];
    if (next) props.onSelectSection(next);
  }

  const item = (
    id: DesktopSettingsSection,
    label: () => string,
    mark: () => JSX.Element,
    trailing?: () => JSX.Element,
  ) => (
    <View
      testID={`desk-settings-nav-${id}`}
      role="tab"
      focusable
      accessibilityLabel={
        id === "general" && props.computerNotice?.()
          ? "General, this computer needs attention"
          : label()
      }
      accessibilityState={{ selected: selected() === id }}
      class={`h-[30px] shrink-0 flex-row items-center gap-[9px] px-[9px] rounded-(--radius-row) corner-squircle cursor-default focus-visible:outline-2 focus-visible:outline-line-focus ${
        selected() === id ? "bg-fill-selected" : "bg-transparent hover:bg-fill-hover"
      }`}
      onPress={() => props.onSelectSection(id)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") props.onSelectSection(id);
        else handleKeyDown(event);
      }}
    >
      {mark}
      <Text
        class={`flex-1 truncate text-(--text-body) select-none ${
          selected() === id ? "text-fg" : "text-fg-muted"
        }`}
      >
        {label}
      </Text>
      {trailing}
    </View>
  );

  return (
    <View
      testID="desk-settings-nav"
      role="tablist"
      accessibilityLabel="Settings pages"
      class="flex-1 flex-col gap-0.5 select-none"
    >
      {DESKTOP_SETTINGS_NAV_ITEMS.map((entry) =>
        item(
          entry.id,
          () => entry.label,
          () => (
            <Icon
              name={entry.icon}
              size="md"
              tone={selected() === entry.id ? "default" : "subtle"}
            />
          ),
          () =>
            entry.id === "general" && props.computerNotice?.() ? (
              <View
                testID="desk-settings-nav-general-notice"
                class="w-1.5 h-1.5 shrink-0 rounded-(--radius-capsule) bg-status-attention"
              />
            ) : null,
        ),
      )}
      <View class="flex-1" />
      {item("account", accountLabel, () => (
        <View class="w-5 h-5 -mx-0.5 shrink-0 rounded-(--radius-capsule) bg-fill-strong items-center justify-center">
          {props.signedIn() ? (
            <Text class="text-(--text-caption) font-semibold text-fg select-none">
              {accountLabel().trim().slice(0, 1).toUpperCase()}
            </Text>
          ) : (
            <Icon name="user" size="xs" tone="subtle" />
          )}
        </View>
      ))}
    </View>
  );
}
