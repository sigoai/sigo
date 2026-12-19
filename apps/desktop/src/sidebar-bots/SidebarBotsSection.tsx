import { type Accessor, computed, signal, Text, View } from "nsh";
import type { SidebarBotItemSliceVm, SidebarBotsSliceVm } from "sigo-native";

import { Icon, IconButton, popupMenu } from "../ui/index.ts";

export interface SidebarBotsSectionProps {
  readonly slice: Accessor<SidebarBotsSliceVm>;
  readonly activeRoute?: Accessor<string>;
  readonly onOpenBot: (bot: SidebarBotItemSliceVm) => void;
  readonly onNewBot: () => void;
  readonly onHideBot: (botId: string) => void;
  readonly onSignIn: () => void;
  readonly skipNativePopup?: boolean;
}

function botToneClass(tone: number, dimmed: boolean): string {
  if (dimmed) return "bg-fg-subtle";
  if (tone === 1) return "bg-fg-bot-1";
  if (tone === 2) return "bg-fg-bot-2";
  if (tone === 3) return "bg-fg-bot-3";
  if (tone === 4) return "bg-fg-bot-4";
  return "bg-fg-bot-5";
}

function formatBotStatusCopy(bot: SidebarBotItemSliceVm): string {
  if (bot.quotaExhausted) {
    return "Paused · cloud time used up today";
  }
  if (bot.offlineComputerName) {
    return `${bot.offlineComputerName} offline · ${bot.offlineQueueCount} queued`;
  }
  if (bot.paused) {
    return "Paused";
  }
  return bot.lastMessagePreview;
}

function isActivateKey(key: string): boolean {
  return key === "Enter" || key === " ";
}

/**
 * Native sidebar `Bots` section (`DeskShell.dc.html`, Decisions 0051 / 0052 / 0080, `SIGO-1106`).
 *
 * - Signed out: shows `Sign in to create Bots` without blocking local terminals.
 * - Signed in empty: shows quiet `New Bot` row.
 * - Signed in populated: renders active Bots (avatar, unread bold, offline queue copy, quota
 *   exhausted copy, `Needs you` count / activity label) and collapsible `Paused N` list.
 * - Right-click opens native `NSMenu` (`New Bot` / `Hide from sidebar`).
 */
export function SidebarBotsSection(props: SidebarBotsSectionProps) {
  const sectionOpen = signal(true);
  const pausedExpanded = signal(false);

  const isEmptySignedIn = computed(() => {
    const s = props.slice();
    return s.signedIn && s.activeBots.length === 0 && s.pausedBots.length === 0;
  });

  const openSectionMenu = (bot?: SidebarBotItemSliceVm) => {
    const signedIn = props.slice().signedIn;
    void popupMenu(
      [
        {
          id: "new-bot",
          label: "New Bot",
          icon: "plus",
          onSelect: () => {
            if (signedIn) {
              props.onNewBot();
            } else {
              props.onSignIn();
            }
          },
        },
        bot
          ? {
              id: "hide-from-sidebar",
              label: "Hide from sidebar",
              icon: "eye",
              onSelect: () => props.onHideBot(bot.botId),
            }
          : null,
      ],
      {
        menuId: "sidebar-bots-context",
        ...(props.skipNativePopup ? { skipNativePopup: true } : {}),
      },
    );
  };

  const renderBotRow = (botAccessor: Accessor<SidebarBotItemSliceVm>) => {
    const isDimmed = computed(() => {
      const b = botAccessor();
      return b.paused || b.quotaExhausted || b.offlineComputerName !== null;
    });
    const isSelected = computed(() => {
      const route = props.activeRoute?.() ?? "";
      return route.length > 0 && route === botAccessor().route;
    });
    const statusCopy = computed(() => formatBotStatusCopy(botAccessor()));
    const rowLabel = computed(() => {
      const b = botAccessor();
      const copy = statusCopy();
      return copy ? `${b.name}, ${copy}` : b.name;
    });

    const handleActivate = () => {
      props.onOpenBot(botAccessor());
    };

    return (
      <View
        testID={`sidebar-bot-row-${botAccessor().botId}`}
        role="button"
        accessibilityLabel={rowLabel()}
        class={
          isSelected()
            ? "min-h-[30px] px-2 py-1 flex-col justify-center bg-fill-selected rounded-(--radius-row) corner-squircle cursor-default select-none"
            : "min-h-[30px] px-2 py-1 flex-col justify-center hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
        }
        onPress={handleActivate}
        onContextMenu={() => openSectionMenu(botAccessor())}
        onKeyDown={(event) => {
          if (isActivateKey(event.key)) {
            handleActivate();
          }
        }}
      >
        <View class="flex-row items-center gap-2">
          <View
            testID={`sidebar-bot-avatar-${botAccessor().botId}`}
            class={`w-[18px] h-[18px] shrink-0 rounded-(--radius-capsule) items-center justify-center ${botToneClass(botAccessor().avatarTone, isDimmed())}`}
          >
            <Icon name="bot" size="xs" tone="on-accent" />
          </View>
          <Text
            class={
              isDimmed()
                ? botAccessor().unread
                  ? "flex-1 text-(--text-body) font-semibold text-fg-muted select-none truncate"
                  : "flex-1 text-(--text-body) font-medium text-fg-muted select-none truncate"
                : botAccessor().unread
                  ? "flex-1 text-(--text-body) font-semibold text-fg select-none truncate"
                  : "flex-1 text-(--text-body) font-medium text-fg select-none truncate"
            }
          >
            {() => botAccessor().name}
          </Text>
          {() =>
            botAccessor().paused || botAccessor().quotaExhausted ? (
              <View
                testID={`sidebar-bot-paused-icon-${botAccessor().botId}`}
                accessibilityLabel="Paused"
                class="flex-row items-center gap-[2px] shrink-0"
              >
                <View class="w-[2.5px] h-[10px] rounded-(--radius-capsule) bg-fg-subtle" />
                <View class="w-[2.5px] h-[10px] rounded-(--radius-capsule) bg-fg-subtle" />
              </View>
            ) : null
          }
          {() =>
            botAccessor().offlineComputerName !== null ? (
              <View
                testID={`sidebar-bot-offline-icon-${botAccessor().botId}`}
                accessibilityLabel="Computer offline"
                class="w-[7px] h-[7px] shrink-0 rounded-(--radius-capsule) border border-fg-subtle"
              />
            ) : null
          }
          {() => {
            const b = botAccessor();
            if (b.needsYouCount > 0) {
              return (
                <Text
                  testID={`sidebar-bot-count-${b.botId}`}
                  accessibilityLabel={`${b.needsYouCount} items need you`}
                  class="text-(--text-label) font-semibold text-status-attention select-none shrink-0"
                >
                  {`${b.needsYouCount}`}
                </Text>
              );
            }
            if (b.lastActivityLabel) {
              return (
                <Text class="text-(--text-label) text-fg-subtle select-none shrink-0">
                  {b.lastActivityLabel}
                </Text>
              );
            }
            return null;
          }}
        </View>
        {() => {
          const b = botAccessor();
          if (!b.offlineComputerName && !b.quotaExhausted) return null;
          return (
            <Text
              testID={`sidebar-bot-status-${b.botId}`}
              class="pl-[26px] text-(--text-label) text-fg-subtle select-none truncate"
            >
              {statusCopy()}
            </Text>
          );
        }}
      </View>
    );
  };

  return (
    <View
      testID="workbench-bots-section"
      role="region"
      accessibilityLabel="Bots"
      class="flex-col gap-0.5 px-1"
    >
      <View
        class="h-[24px] px-2 flex-row items-center justify-between"
        onContextMenu={() => openSectionMenu()}
      >
        <View
          testID="sidebar-bots-header-toggle"
          role="button"
          accessibilityLabel={sectionOpen() ? "Collapse Bots" : "Expand Bots"}
          class="flex-1 h-full flex-row items-center cursor-default select-none"
          onPress={() => sectionOpen.set(!sectionOpen())}
          onKeyDown={(event) => {
            if (isActivateKey(event.key)) {
              sectionOpen.set(!sectionOpen());
            }
          }}
        >
          <Text class="text-(--text-label) font-semibold text-fg-subtle select-none">Bots</Text>
        </View>
        <IconButton
          testID="sidebar-bots-new-button"
          icon="plus"
          size="sm"
          variant="ghost"
          accessibilityLabel="New Bot"
          onPress={() => {
            if (props.slice().signedIn) {
              props.onNewBot();
            } else {
              props.onSignIn();
            }
          }}
        />
      </View>

      {() => {
        if (!sectionOpen()) return null;
        const s = props.slice();
        if (!s.signedIn) {
          return (
            <View
              testID="sidebar-bots-signed-out"
              role="button"
              accessibilityLabel="Sign in to create Bots"
              class="h-[30px] px-2 flex-row items-center gap-2 hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
              onPress={props.onSignIn}
              onKeyDown={(event) => {
                if (isActivateKey(event.key)) {
                  props.onSignIn();
                }
              }}
            >
              <View class="w-[18px] h-[18px] shrink-0 rounded-(--radius-capsule) border border-dashed border-fg-subtle items-center justify-center">
                <Icon name="plus" size="xs" tone="subtle" />
              </View>
              <Text class="text-(--text-body) text-fg-subtle select-none">
                Sign in to create Bots
              </Text>
            </View>
          );
        }

        if (isEmptySignedIn()) {
          return (
            <View
              testID="sidebar-bots-empty"
              role="button"
              accessibilityLabel="New Bot"
              class="h-[30px] px-2 flex-row items-center gap-2 hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
              onPress={props.onNewBot}
              onKeyDown={(event) => {
                if (isActivateKey(event.key)) {
                  props.onNewBot();
                }
              }}
            >
              <View class="w-[18px] h-[18px] shrink-0 rounded-(--radius-capsule) border border-dashed border-fg-subtle items-center justify-center">
                <Icon name="plus" size="xs" tone="subtle" />
              </View>
              <Text class="text-(--text-body) text-fg-subtle select-none">New Bot</Text>
            </View>
          );
        }

        return (
          <View testID="sidebar-bots-list" class="flex-col gap-0.5">
            <Each of={props.slice().activeBots} key={(bot) => bot.botId}>
              {(bot) => renderBotRow(bot)}
            </Each>

            {() =>
              pausedExpanded() ? (
                <View testID="sidebar-bots-paused-list" class="flex-col gap-0.5">
                  <Each of={props.slice().pausedBots} key={(bot) => bot.botId}>
                    {(bot) => renderBotRow(bot)}
                  </Each>
                </View>
              ) : null
            }

            {() => {
              const pausedCount = props.slice().pausedBots.length;
              if (pausedCount === 0) return null;
              const label = pausedExpanded() ? "Collapse paused" : `Paused ${pausedCount}`;
              return (
                <View
                  testID="sidebar-bots-paused-toggle"
                  role="button"
                  accessibilityLabel={label}
                  class="h-[26px] px-2 flex-row items-center gap-2 hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
                  onPress={() => pausedExpanded.set(!pausedExpanded())}
                  onKeyDown={(event) => {
                    if (isActivateKey(event.key)) {
                      pausedExpanded.set(!pausedExpanded());
                    }
                  }}
                >
                  <View class="w-[18px] shrink-0 flex-row items-center justify-center gap-[2px]">
                    <View class="w-[2.5px] h-[10px] rounded-(--radius-capsule) bg-fg-subtle" />
                    <View class="w-[2.5px] h-[10px] rounded-(--radius-capsule) bg-fg-subtle" />
                  </View>
                  <Text class="text-(--text-label) text-fg-subtle select-none">{label}</Text>
                </View>
              );
            }}
          </View>
        );
      }}
    </View>
  );
}
