import { Image, type ImageAsset, Text, View } from "nsh";
import type { SidebarSpacesSliceVm, TabBarSliceVm, TabItemSliceVm } from "sigo-native";

import { makeFixtureSidebarSpaces, makeFixtureTabBar } from "../../shell/fixture-snapshots.ts";
import { Icon, StatusBadgeDot } from "../../ui/index.ts";
import {
  buildCreateMenuEntries,
  DEFAULT_AGENT_AVAILABILITY,
  type AgentPresetId,
} from "../tabs/tab-bar-model.ts";

export function makeFixtureTabs(): TabBarSliceVm {
  const base = makeFixtureTabBar();
  const seed: readonly [string, string, boolean, string | null, string | null][] = [
    ["tab-1", "SIGO-13 wrap-up", true, "claude", "Needs you"],
    ["tab-2", "Desktop white-screen check", false, "claude", "Needs you"],
    ["tab-3", "Review MR 769", false, "antigravity", "In progress"],
    ["tab-4", "zsh", false, null, "Idle"],
  ];
  const tabs: TabItemSliceVm[] = seed.map(([id, title, active, programKey, agentState]) => ({
    id,
    title,
    explicitName: null,
    paneCount: 1,
    active,
    zoomed: false,
    available: true,
    programKey,
    programName: programKey === "claude" ? "Claude Code" : (programKey ?? "zsh"),
    isAgent: programKey !== null,
    agentState,
  }));
  return { ...base, spaceName: "sigo", tabs };
}

export function makeFixtureSpaces(offline: boolean): SidebarSpacesSliceVm {
  const spaces = makeFixtureSidebarSpaces();
  if (!offline) return spaces;
  const computers = spaces.computers.map((computer) => {
    const next = { ...computer };
    return {
      ...next,
      status: "offline",
      online: false,
      serviceOnline: false,
      statusMessage: "Computer offline",
    };
  });
  return { ...spaces, computers };
}

export function FixturePane(props: {
  readonly title: string;
  readonly meta: string;
  readonly lines: readonly string[];
}) {
  return (
    <View class="flex-1 min-w-0 flex-col rounded-(--radius-card) corner-squircle bg-surface-pane overflow-hidden">
      <View class="h-[36px] shrink-0 flex-row items-center gap-2 px-3 border-b border-line-hair">
        <Icon name="terminal" size="sm" tone="muted" />
        <Text class="text-(--text-body) font-semibold text-fg select-none">{props.title}</Text>
        <Text class="text-(--text-body-sm) text-fg-muted select-none truncate">{props.meta}</Text>
      </View>
      <View class="flex-1 min-h-0 flex-col gap-1 px-4 py-3 overflow-hidden">
        <Each of={props.lines} key={(line) => `${props.title}:${line}`}>
          {(line) => (
            <Text class="text-(--text-body-sm) font-mono text-fg-muted select-none truncate">
              {line()}
            </Text>
          )}
        </Each>
      </View>
    </View>
  );
}

export function FixtureStage() {
  return (
    <View class="relative flex-1 flex-row gap-1.5 p-1.5 pt-0 bg-surface-ground">
      <FixturePane
        title="SIGO-13 wrap-up"
        meta="claude · sigo-13 · feat/sigo-13"
        lines={[
          "SIGO-22 merged into the integration branch 5a993123.",
          "Standards and Spec reviews running in parallel.",
          "",
          "pnpm check",
          "  lint ok   types ok   boundaries ok",
          "  tests 412 passed · 0 failed",
          "",
          "Read docs/agents/acceptance.md",
        ]}
      />
      <View class="w-[34%] flex-col gap-1.5">
        <FixturePane
          title="zsh"
          meta="sigo-13"
          lines={[
            "sigo git:(feat/sigo-13) gst",
            "On branch feat/sigo-13-component-library",
            "nothing to commit, working tree clean",
            "sigo git:(feat/sigo-13) git log --oneline -3",
            "5a993123 Merge SIGO-22 into integration",
            "5d1375e7 feat(design-system): audit",
          ]}
        />
        <View class="flex-1" />
      </View>
    </View>
  );
}

interface CustomMenuRow {
  readonly key: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly shortcut: string;
  readonly icon?: "terminal";
  readonly brand?: ImageAsset;
  readonly statusDot: boolean;
  readonly separator?: boolean;
  readonly header?: boolean;
  readonly selected?: boolean;
}

export function CreateMenuPreview() {
  const entries = buildCreateMenuEntries({
    availability: {
      ...DEFAULT_AGENT_AVAILABILITY,
      claude: "available",
      opencode: "available",
      codex: "missing",
      antigravity: "missing",
    },
    scratch: { open: false, canOpen: true, disabledReason: "", foregroundBusy: true },
    onCreateTerminal: () => {},
    onOpenNewTerminal: () => {},
    onToggleScratch: () => {},
    onCreateAgent: (_preset: AgentPresetId) => {},
    onCreateSpace: () => {},
    onNewWorktree: () => {},
    onOpenWorktree: () => {},
  });
  const menuRows: CustomMenuRow[] = [];
  for (const entry of entries) {
    if (!entry) continue;
    if ("type" in entry) {
      menuRows.push({
        key: `sep-${menuRows.length}`,
        label: "",
        disabled: false,
        shortcut: "",
        statusDot: false,
        separator: true,
      });
      continue;
    }
    if (entry.id === "create-agent-claude") {
      menuRows.push({
        key: "agent-header",
        label: "Start an agent",
        disabled: false,
        shortcut: "",
        statusDot: false,
        header: true,
      });
    }
    menuRows.push({
      key: entry.id ?? `item-${menuRows.length}`,
      label: (entry.label ?? "").replace(" - Not installed", ""),
      disabled: entry.disabled === true,
      shortcut: entry.shortcut === "mod+t" ? "⌘T" : entry.shortcut === "mod+j" ? "⌘J" : "",
      ...(entry.icon === "terminal" ? { icon: "terminal" as const } : {}),
      ...(typeof entry.icon === "object" && entry.icon !== undefined ? { brand: entry.icon } : {}),
      statusDot: entry.statusDot === true,
      selected: entry.id === "create-terminal",
    });
  }
  return (
    <View
      testID="scratch-fixture-create-menu"
      role="menu"
      accessibilityLabel="Create"
      class="absolute top-[58px] left-[910px] z-50 w-[270px] p-[5px] flex-col rounded-(--radius-card) corner-squircle bg-surface-popover border border-line-hair"
    >
      <Each of={menuRows} key={(row) => row.key}>
        {(row) => {
          if (row().separator) {
            return <View role="group" class="h-[1px] mx-[5px] my-1 bg-line-hair" />;
          }
          if (row().header) {
            return (
              <Text class="px-[9px] py-[6px] text-(--text-body-sm) text-fg-muted select-none">
                {row().label}
              </Text>
            );
          }
          return (
            <View
              role="menuitem"
              accessibilityLabel={row().label}
              class={
                row().disabled
                  ? "h-[28px] flex-row items-center gap-2 px-[9px] rounded-(--radius-inner) opacity-45"
                  : row().selected
                    ? "h-[28px] flex-row items-center gap-2 px-[9px] rounded-(--radius-inner) bg-fill-strong"
                    : "h-[28px] flex-row items-center gap-2 px-[9px] rounded-(--radius-inner)"
              }
            >
              <View class="relative w-[18px] h-[18px] items-center justify-center">
                {() =>
                  row().brand ? (
                    <Image src={row().brand!} class="w-[18px] h-[18px]" />
                  ) : (
                    <Icon
                      name={row().icon ?? "terminal"}
                      size="sm"
                      tone="muted"
                      class="w-[18px] h-[18px]"
                    />
                  )
                }
                {() =>
                  row().statusDot ? (
                    <StatusBadgeDot
                      tone="active"
                      knockoutSurface="float"
                      class="absolute -right-0.5 -top-0.5"
                      testID="scratch-fixture-running-dot"
                    />
                  ) : null
                }
              </View>
              <Text class="flex-1 text-(--text-body-sm) font-medium text-fg select-none truncate">
                {row().label}
              </Text>
              {() =>
                row().disabled ? (
                  <Text class="text-(--text-caption) text-fg-muted select-none">Not installed</Text>
                ) : row().shortcut.length > 0 ? (
                  <Text class="text-(--text-caption) text-fg-muted select-none">
                    {row().shortcut}
                  </Text>
                ) : null
              }
            </View>
          );
        }}
      </Each>
    </View>
  );
}
