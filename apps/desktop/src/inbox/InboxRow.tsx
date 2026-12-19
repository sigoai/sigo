import { type Accessor, computed, signal, Text, View } from "nsh";

import { AgentMark, Icon, IconButton, popupMenu, StatusIndicator } from "../ui/index.ts";
import {
  type AnyInboxEntry,
  buildInboxRowMenuItems,
  formatRelativeTime,
  resolveInboxEntrySpaceName,
} from "./inbox-model.ts";

export interface InboxRowProps {
  readonly entry: Accessor<AnyInboxEntry>;
  readonly hasNextSibling: Accessor<boolean>;
  readonly hasRootGuide: Accessor<boolean>;
  readonly nowMs?: number;
  readonly reducedMotionOverride?: boolean;
  readonly skipNativePopup?: boolean;
  readonly onOpen: (coreId: string, terminalId: string) => void;
  readonly onMark: (
    coreId: string,
    terminalId: string,
    action: "pin" | "unpin" | "read" | "unread" | "snooze" | "mute" | "unmute",
  ) => void;
}

function renderLeadingIcon(kind: string, agent: string, size: "sm" | "md") {
  const normalizedKind = kind.trim().toLowerCase();
  if (normalizedKind === "bot") {
    return <Icon name="bot" size={size === "sm" ? "xs" : "sm"} tone="muted" />;
  }
  if (normalizedKind === "task") {
    return <Icon name="check-circle-2" size={size === "sm" ? "xs" : "sm"} tone="muted" />;
  }
  return <AgentMark agent={agent} size={size} fallback="shell" />;
}

/**
 * Single Inbox entry row (top-level 30px or nested sub-agent helper 26px with elbow guide line).
 *
 * Uses fine-grained NSH `computed` accessors so single-entry state/title updates never remount
 * the row (`nsh test --trace`).
 */
export function InboxRow(props: InboxRowProps) {
  const hovered = signal(false);

  const terminalId = computed(() => props.entry().terminalId);
  const coreId = computed(() => props.entry().coreId);
  const isHelper = computed(() => props.entry().depth >= 1);
  const depth = computed(() => props.entry().depth);
  const entryState = computed(() => props.entry().state);
  const entryUnread = computed(() => props.entry().unread);
  const entryPinned = computed(() => props.entry().pinned);
  const entryMuted = computed(() => props.entry().muted);
  const entryKind = computed(() => props.entry().kind);
  const entryAgent = computed(() => props.entry().agent);

  const titleText = computed(() => {
    const entry = props.entry();
    return entry.title.length > 0 ? entry.title : entry.terminalId;
  });

  const spaceName = computed(() => resolveInboxEntrySpaceName(props.entry()));
  const relativeTime = computed(() => formatRelativeTime(props.entry().since, props.nowMs));

  const openRowMenu = (at?: { readonly x: number; readonly y: number }) => {
    const entry = props.entry();
    const items = buildInboxRowMenuItems(entry, (action) => {
      props.onMark(entry.coreId, entry.terminalId, action);
    });
    void popupMenu(items, {
      menuId: `inbox-row-${entry.terminalId}`,
      ...(at ? { at } : {}),
      ...(props.skipNativePopup ? { skipNativePopup: true } : {}),
    });
  };

  return (
    <>
      {() =>
        isHelper() ? (
          <View
            testID={`inbox-entry-${terminalId()}`}
            role="button"
            accessible={true}
            focusable={true}
            accessibilityLabel={`Helper ${titleText()}, ${entryState()}`}
            class="relative h-[26px] pr-2 flex-row items-center gap-2 hover:bg-fill-hover rounded-(--radius-row) corner-squircle cursor-default select-none"
            style={{ paddingLeft: 34 + 14 * (depth() - 1) }}
            onPress={() => props.onOpen(coreId(), terminalId())}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                props.onOpen(coreId(), terminalId());
              }
            }}
            onContextMenu={(e) => openRowMenu(e.pagePosition)}
          >
            {() =>
              props.hasRootGuide() ? (
                <View
                  testID={`inbox-helper-root-guide-${terminalId()}`}
                  class="absolute left-[17px] top-[-1px] bottom-[-1px] w-[1px] bg-line"
                  style={{ pointerEvents: "none" }}
                />
              ) : null
            }
            {() =>
              props.hasNextSibling() ? (
                <View
                  testID={`inbox-helper-guide-${terminalId()}`}
                  class="absolute top-[-1px] bottom-[-1px] w-[1px] bg-line"
                  style={{
                    left: depth() === 1 ? 17 : 41 + 14 * (depth() - 2),
                    pointerEvents: "none",
                  }}
                />
              ) : null
            }
            <View
              testID={`inbox-helper-elbow-${terminalId()}`}
              class="absolute top-[-1px] w-[12px] h-[15px] border-l border-b border-line rounded-bl-(--radius-inner)"
              style={{
                left: depth() === 1 ? 17 : 41 + 14 * (depth() - 2),
                pointerEvents: "none",
              }}
            />
            {() => renderLeadingIcon(entryKind(), entryAgent(), "sm")}
            <Text
              testID={`inbox-title-${terminalId()}`}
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
                  testID={`inbox-time-${terminalId()}`}
                  class="shrink-0 text-(--text-caption) text-fg-subtle select-none"
                >
                  {() => relativeTime()}
                </Text>
              ) : null
            }
            <View class="w-[16px] h-[18px] shrink-0 items-center justify-center">
              <StatusIndicator
                testID={`inbox-state-${terminalId()}`}
                state={entryState()}
                {...(props.reducedMotionOverride !== undefined && {
                  reducedMotionOverride: props.reducedMotionOverride,
                })}
              />
            </View>
          </View>
        ) : (
          <View
            testID={`inbox-entry-${terminalId()}`}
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
            onPress={() => props.onOpen(coreId(), terminalId())}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                props.onOpen(coreId(), terminalId());
              }
            }}
            onContextMenu={(e) => openRowMenu(e.pagePosition)}
          >
            <View class="w-[18px] h-[18px] shrink-0 items-center justify-center">
              {() => renderLeadingIcon(entryKind(), entryAgent(), "md")}
            </View>

            <View class="flex-1 flex-row items-baseline gap-1.5 overflow-hidden">
              {() =>
                spaceName().length > 0 ? (
                  <Text
                    testID={`inbox-space-${terminalId()}`}
                    class="shrink-0 text-(--text-caption) text-fg-subtle select-none truncate"
                    style={{ maxWidth: 80 }}
                  >
                    {() => spaceName()}
                  </Text>
                ) : null
              }
              <Text
                testID={`inbox-title-${terminalId()}`}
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
                    testID={`inbox-pinned-${terminalId()}`}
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
                    testID={`inbox-muted-${terminalId()}`}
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
                    testID={`inbox-row-menu-${terminalId()}`}
                    icon="more-horizontal"
                    size="sm"
                    variant="ghost"
                    accessibilityLabel={`Actions for ${titleText()}`}
                    onPress={() => openRowMenu()}
                  />
                ) : relativeTime().length > 0 ? (
                  <Text
                    testID={`inbox-time-${terminalId()}`}
                    class="text-(--text-caption) text-fg-subtle select-none"
                  >
                    {() => relativeTime()}
                  </Text>
                ) : null
              }
              <View class="w-[16px] h-[18px] shrink-0 items-center justify-center">
                <StatusIndicator
                  testID={`inbox-state-${terminalId()}`}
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
