import { type Accessor, Text, View } from "nsh";

import { Icon } from "../ui/index.ts";
import { type DesktopSettingsSection, visibleSettingsNavItems } from "./settings-sections.ts";

export type SettingsPlanTag = "Free" | "Pro" | "Max";

export interface DeskSettingsNavProps {
  readonly activeSection: Accessor<DesktopSettingsSection>;
  readonly onSelectSection: (section: DesktopSettingsSection) => void;
  readonly signedIn: Accessor<boolean>;
  readonly accountName: Accessor<string>;
  readonly planTag?: Accessor<SettingsPlanTag>;
  readonly computerNotice?: Accessor<boolean>;
}

function accountInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "S";
  return trimmed.slice(0, 1).toUpperCase();
}

/**
 * Left-rail Settings navigation aligned with `DeskSettingsNav.dc.html` (Decisions 0039, 0069,
 * 0080, 0152, 0158).
 *
 * Hosts the top Account card (`Account and devices`) and the nine section rows beneath it,
 * keyboard-navigable with Up/Down arrows and Enter/Space.
 */
export function DeskSettingsNav(props: DeskSettingsNavProps) {
  const orderedSections = (): readonly DesktopSettingsSection[] => [
    "account",
    ...visibleSettingsNavItems(props.signedIn()).map((item) => item.id),
  ];

  const handleKeyDown = (event: { key: string }) => {
    const sections = orderedSections();
    const currentIndex = sections.indexOf(props.activeSection());
    if (event.key === "ArrowDown" || event.key === "Down") {
      const next = sections[(currentIndex + 1) % sections.length];
      if (next) props.onSelectSection(next);
    } else if (event.key === "ArrowUp" || event.key === "Up") {
      const prev = sections[(currentIndex - 1 + sections.length) % sections.length];
      if (prev) props.onSelectSection(prev);
    } else if (event.key === "Home") {
      const first = sections[0];
      if (first) props.onSelectSection(first);
    } else if (event.key === "End") {
      const last = sections[sections.length - 1];
      if (last) props.onSelectSection(last);
    }
  };

  return (
    <View
      testID="desk-settings-nav"
      role="tablist"
      accessibilityLabel="Settings sections"
      class="flex-1 flex-col gap-0.5 px-2 select-none"
      onKeyDown={handleKeyDown}
    >
      <View
        testID="desk-settings-nav-account"
        role="tab"
        focusable
        accessibilityLabel={`${props.signedIn() ? props.accountName() || "Account" : "Not Signed In"}, Account`}
        accessibilityState={{ selected: props.activeSection() === "account" }}
        class={`h-[46px] shrink-0 flex-row items-center gap-2.5 mb-2 pl-2 pr-2.5 rounded-(--radius-row) corner-squircle cursor-default ${
          props.activeSection() === "account"
            ? "bg-fill-selected"
            : "bg-fill-faint hover:bg-fill-hover"
        }`}
        onPress={() => props.onSelectSection("account")}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            props.onSelectSection("account");
          } else {
            handleKeyDown(event);
          }
        }}
      >
        <View class="w-[28px] h-[28px] shrink-0 rounded-(--radius-capsule) bg-fill-strong items-center justify-center">
          {() =>
            props.signedIn() ? (
              <Text class="text-(--text-label) font-semibold text-fg select-none">
                {accountInitial(props.accountName())}
              </Text>
            ) : (
              <Icon name="user" size="sm" tone="muted" />
            )
          }
        </View>
        <View class="flex-1 min-w-0 flex-col">
          <Text
            testID="desk-settings-nav-account-name"
            class="text-(--text-body) font-semibold text-fg select-none"
          >
            {() => (props.signedIn() ? props.accountName() || "Account" : "Not Signed In")}
          </Text>
          <Text class="text-(--text-caption) text-fg-subtle select-none">Account</Text>
        </View>
        {() => {
          if (!props.signedIn()) return null;
          const tag = props.planTag?.() ?? "Free";
          const isPaid = tag !== "Free";
          return (
            <View
              testID="desk-settings-nav-plan-tag"
              class={`h-[18px] shrink-0 px-[7px] rounded-(--radius-capsule) items-center justify-center ${
                isPaid ? "bg-accent-dim" : "bg-fill-strong"
              }`}
            >
              <Text
                class={`text-(--text-caption) font-semibold select-none ${
                  isPaid ? "text-accent" : "text-fg-muted"
                }`}
              >
                {tag}
              </Text>
            </View>
          );
        }}
      </View>

      {() =>
        visibleSettingsNavItems(props.signedIn()).map((item) => {
          const isSelected = props.activeSection() === item.id;
          const showNotice = item.id === "computer" && Boolean(props.computerNotice?.());
          return (
            <View
              testID={`desk-settings-nav-${item.id}`}
              role="tab"
              focusable
              accessibilityLabel={
                showNotice ? `${item.label}, this computer needs attention` : item.label
              }
              accessibilityState={{ selected: isSelected }}
              class={`h-[30px] flex-row items-center gap-2 px-2.5 rounded-(--radius-row) corner-squircle cursor-default ${
                isSelected ? "bg-fill-selected" : "bg-transparent hover:bg-fill-hover"
              }`}
              onPress={() => props.onSelectSection(item.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  props.onSelectSection(item.id);
                } else {
                  handleKeyDown(event);
                }
              }}
            >
              <Text
                class={`flex-1 text-(--text-body) select-none ${
                  isSelected ? "text-fg font-medium" : "text-fg-muted font-normal"
                }`}
              >
                {item.label}
              </Text>
              {showNotice ? (
                <View
                  testID="desk-settings-nav-computer-notice"
                  role="image"
                  accessibilityLabel="This computer needs attention"
                  class="w-2 h-2 shrink-0 rounded-(--radius-capsule) bg-status-attention"
                />
              ) : null}
            </View>
          );
        })
      }
    </View>
  );
}
