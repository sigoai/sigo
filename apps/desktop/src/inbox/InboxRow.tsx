import { type Accessor, computed, signal, Text, View } from "nsh";
import type {
  InboxBotTaskTarget,
  InboxEntrySliceVm,
  InboxTarget,
  InboxTerminalTarget,
} from "sigo-native";

import { AgentMark, BotAvatar, Icon, IconButton, popupMenu, StatusIndicator } from "../ui/index.ts";
import { buildInboxRowMenuItems, formatRelativeTime, type TerminalMark } from "./inbox-model.ts";
import { inboxTargetId } from "./inbox-target.ts";

export interface InboxRowProps {
  readonly entry: Accessor<InboxEntrySliceVm>;
  readonly hasNextSibling: Accessor<boolean>;
  readonly hasRootGuide: Accessor<boolean>;
  readonly nowMs?: number;
  readonly reducedMotionOverride?: boolean;
  readonly skipNativePopup?: boolean;
  readonly onOpen: (target: InboxTarget) => void;
  readonly onMarkTerminal: (target: InboxTerminalTarget, action: TerminalMark) => void;
  readonly onMarkBotTaskRead: (target: InboxBotTaskTarget) => void;
}

/**
 * Single Inbox entry row (top-level 30px or nested sub-agent helper 26px with elbow guide line).
 *
 * Uses fine-grained NSH `computed` accessors so single-entry state/title updates never remount
 * the row (`nsh test --trace`).
 */
export function InboxRow(props: InboxRowProps) {
  const hovered = signal(false);

  const rowId = computed(() => inboxTargetId(props.entry().target));
  const botTone = computed(() => props.entry().botAvatar?.tone);
  const entryAgent = computed(() => props.entry().agent);
  const isHelper = computed(() => props.entry().depth >= 1);
  const depth = computed(() => props.entry().depth);
  const entryState = computed(() => props.entry().state);
  const entryUnread = computed(() => props.entry().unread);
  const entryPinned = computed(() => props.entry().pinned);
  const entryMuted = computed(() => props.entry().muted);

  const titleText = computed(() => {
    const entry = props.entry();
    return entry.title.length > 0 ? entry.title : rowId();
  });

  const spaceName = computed(() => props.entry().spaceName);
  const relativeTime = computed(() => formatRelativeTime(props.entry().since, props.nowMs));

  const leadingIcon = (size: "sm" | "md") => {
    const tone = botTone();
    return tone === undefined ? (
      <AgentMark agent={entryAgent()} size={size} fallback="shell" />
    ) : (
      <BotAvatar testID={`inbox-bot-avatar-${rowId()}`} tone={tone} size="sm" />
    );
  };

  const openRowMenu = (at?: { readonly x: number; readonly y: number }) => {
    const items = buildInboxRowMenuItems(props.entry(), {
      onOpen: props.onOpen,
      onMarkTerminal: props.onMarkTerminal,
      onMarkBotTaskRead: props.onMarkBotTaskRead,
    });
    void popupMenu(items, {
      menuId: `inbox-row-${rowId()}`,
      ...(at ? { at } : {}),
      ...(props.skipNativePopup ? { skipNativePopup: true } : {}),
    });
  };

  return (
    <>
      {() =>
        isHelper() ? (
          <View
            testID={`inbox-entry-${rowId()}`}
            role="button"
            accessible={true}
            focusable={true}
            accessibilityLabel={`Helper ${titleText()}, ${entryState()}`}
            class="relative h-[26px] pr-2 flex-row items-center gap-2 hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
            style={{ paddingLeft: 34 + 14 * (depth() - 1) }}
            onPress={() => props.onOpen(props.entry().target)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                props.onOpen(props.entry().target);
              }
            }}
            onContextMenu={(e) => openRowMenu(e.pagePosition)}
          >
            {() =>
              props.hasRootGuide() ? (
                <View
                  testID={`inbox-helper-root-guide-${rowId()}`}
                  class="absolute left-[17px] top-[-1px] bottom-[-1px] w-[1px] bg-line"
                  style={{ pointerEvents: "none" }}
                />
              ) : null
            }
            {() =>
              props.hasNextSibling() ? (
                <View
                  testID={`inbox-helper-guide-${rowId()}`}
                  class="absolute top-[-1px] bottom-[-1px] w-[1px] bg-line"
                  style={{
                    left: depth() === 1 ? 17 : 41 + 14 * (depth() - 2),
                    pointerEvents: "none",
                  }}
                />
              ) : null
            }
            <View
              testID={`inbox-helper-elbow-${rowId()}`}
              class="absolute top-[-1px] w-[12px] h-[15px] border-l border-b border-line rounded-bl-(--radius-inner)"
              style={{
                left: depth() === 1 ? 17 : 41 + 14 * (depth() - 2),
                pointerEvents: "none",
              }}
            />
            {() => leadingIcon("sm")}
            <Text
              testID={`inbox-title-${rowId()}`}
              class={
                entryUnread()
                  ? "flex-1 text-(--text-body) font-semibold text-fg select-none truncate"
                  : "flex-1 text-(--text-body) font-normal text-fg-muted select-none truncate"
              }
            >
              {() => titleText()}
            </Text>
            {() =>
              relativeTime().length > 0 ? (
                <Text
                  testID={`inbox-time-${rowId()}`}
                  class="shrink-0 text-(--text-caption) text-fg-subtle select-none"
                >
                  {() => relativeTime()}
                </Text>
              ) : null
            }
            <View class="w-[16px] h-[18px] shrink-0 items-center justify-center">
              <StatusIndicator
                testID={`inbox-state-${rowId()}`}
                state={entryState()}
                {...(props.reducedMotionOverride !== undefined && {
                  reducedMotionOverride: props.reducedMotionOverride,
                })}
              />
            </View>
          </View>
        ) : (
          <View
            testID={`inbox-entry-${rowId()}`}
            role="button"
            accessible={true}
            focusable={true}
            accessibilityLabel={
              spaceName().length > 0
                ? `${spaceName()} ${titleText()}, ${entryState()}`
                : `${titleText()}, ${entryState()}`
            }
            class="h-[30px] px-2 flex-row items-center gap-2 hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
            onMouseEnter={() => hovered.set(true)}
            onMouseLeave={() => hovered.set(false)}
            onPress={() => props.onOpen(props.entry().target)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                props.onOpen(props.entry().target);
              }
            }}
            onContextMenu={(e) => openRowMenu(e.pagePosition)}
          >
            <View class="w-[18px] h-[18px] shrink-0 items-center justify-center">
              {() => leadingIcon("md")}
            </View>

            <View class="flex-1 flex-row items-baseline gap-1.5 overflow-hidden">
              {() =>
                spaceName().length > 0 ? (
                  <Text
                    testID={`inbox-space-${rowId()}`}
                    class="shrink-0 text-(--text-caption) text-fg-subtle select-none truncate"
                    style={{ maxWidth: 80 }}
                  >
                    {() => spaceName()}
                  </Text>
                ) : null
              }
              <Text
                testID={`inbox-title-${rowId()}`}
                class={
                  entryUnread()
                    ? "flex-1 text-(--text-body) font-semibold text-fg select-none truncate"
                    : "flex-1 text-(--text-body) font-normal text-fg-muted select-none truncate"
                }
              >
                {() => titleText()}
              </Text>
            </View>

            <View class="flex-row items-center gap-1 shrink-0">
              {() =>
                entryPinned() ? (
                  <Icon
                    testID={`inbox-pinned-${rowId()}`}
                    name="pin"
                    size="xs"
                    tone="subtle"
                    accessibilityLabel="Pinned"
                  />
                ) : null
              }
              {() =>
                entryMuted() ? (
                  <Icon
                    testID={`inbox-muted-${rowId()}`}
                    name="bell-off"
                    size="xs"
                    tone="subtle"
                    accessibilityLabel="Muted"
                  />
                ) : null
              }
              {() =>
                hovered() ? (
                  <IconButton
                    testID={`inbox-row-menu-${rowId()}`}
                    icon="more-horizontal"
                    size="sm"
                    variant="ghost"
                    accessibilityLabel={`Actions for ${titleText()}`}
                    onPress={() => openRowMenu()}
                  />
                ) : relativeTime().length > 0 ? (
                  <Text
                    testID={`inbox-time-${rowId()}`}
                    class="text-(--text-caption) text-fg-subtle select-none"
                  >
                    {() => relativeTime()}
                  </Text>
                ) : null
              }
              <View class="w-[16px] h-[18px] shrink-0 items-center justify-center">
                <StatusIndicator
                  testID={`inbox-state-${rowId()}`}
                  state={entryState()}
                  {...(props.reducedMotionOverride !== undefined && {
                    reducedMotionOverride: props.reducedMotionOverride,
                  })}
                />
              </View>
            </View>
          </View>
        )
      }
    </>
  );
}
