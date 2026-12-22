import { type Accessor, computed, Text, View } from "nsh";
import { SigoInbox } from "sigo-native";

import { Icon, Scroll, toast } from "../ui/index.ts";
import {
  type AnyInboxGroup,
  type AnyInboxSnapshot,
  computeInboxTreeMeta,
  findNextNeedsYouTarget,
  sortInboxGroups,
} from "./inbox-model.ts";
import { InboxDeviceApprovals } from "./InboxDeviceApprovals.tsx";
import { InboxRow } from "./InboxRow.tsx";

export interface InboxPanelProps {
  readonly inbox: Accessor<AnyInboxSnapshot>;
  readonly theme?: string;
  readonly nowMs?: number;
  readonly reducedMotionOverride?: boolean;
  readonly localDeviceApprovals?: boolean;
  readonly skipNativePopup?: boolean;
  readonly onNextNeedsYou?: () => void;
  readonly onOpenEntry?: (coreId: string, terminalId: string) => void;
  readonly onMarkEntry?: (
    coreId: string,
    terminalId: string,
    action: "pin" | "unpin" | "read" | "unread" | "snooze" | "mute" | "unmute",
  ) => void;
  readonly onToggleCollapsed?: () => void;
  readonly onToggleGroup?: (group: string) => void;
}

/**
 * Unified cross-computer sidebar Inbox section (`DeskShell.dc.html`, `MainInboxPins`, `DU-004`,
 * SIGO-1105).
 *
 * - Consumes `SigoProjection.sidebarInbox()` (or `InboxSnapshotVm`) with zero inline hex colors.
 * - Renders groups in strict canonical order: `Pinned` -> `Needs you` (incl. `Error`) -> `Done`
 *   -> `In progress` -> `Idle` -> `Snoozed` (default collapsed).
 * - Uses `<Each>` for groups and entries so group toggles and single-entry updates never rebuild
 *   unrelated subtrees.
 * - `Next` pill automatically expands a collapsed Inbox or target group before jumping.
 */
export function InboxPanel(props: InboxPanelProps) {
  const approvals = () => (props.localDeviceApprovals ? <InboxDeviceApprovals /> : null);
  const orderedGroups = computed(() => sortInboxGroups(props.inbox().groups));
  const bodyMode = computed<"collapsed" | "fallback" | "empty" | "groups">(() => {
    const snap = props.inbox();
    if (snap.inboxCollapsed) return "collapsed";
    if (snap.hasFallback) return "fallback";
    if (snap.groups.length === 0) return "empty";
    return "groups";
  });
  const showCollapsedBadge = computed(
    () => props.inbox().inboxCollapsed && props.inbox().needsYouCount > 0,
  );
  const hasNeedsYou = computed(() => props.inbox().needsYouCount > 0);

  const handleToggleCollapsed = () => {
    if (props.onToggleCollapsed) {
      props.onToggleCollapsed();
    } else {
      void SigoInbox.toggleCollapsed();
    }
  };

  const handleToggleGroup = (group: string) => {
    if (props.onToggleGroup) {
      props.onToggleGroup(group);
    } else {
      void SigoInbox.toggleGroup(group);
    }
  };

  const handleNext = () => {
    const snap = props.inbox();
    if (snap.inboxCollapsed) {
      handleToggleCollapsed();
    }
    const target = findNextNeedsYouTarget(snap);
    if (target) {
      const targetGroup = snap.groups.find((g) => g.label === target.group);
      if (targetGroup?.collapsed) {
        handleToggleGroup(target.group);
      }
    }
    if (props.onNextNeedsYou) {
      props.onNextNeedsYou();
    } else {
      void SigoInbox.nextNeedsYou().catch(() => {
        toast({
          title: "Could not open the terminal. Check its Computer and try again.",
          tone: "danger",
        });
      });
    }
  };

  const handleOpenEntry = (coreId: string, terminalId: string) => {
    if (props.onOpenEntry) {
      props.onOpenEntry(coreId, terminalId);
    } else {
      void SigoInbox.openEntry(coreId, terminalId).catch(() => {
        toast({
          title: "Could not open the terminal. Check its Computer and try again.",
          tone: "danger",
        });
      });
    }
  };

  const handleMarkEntry = (
    coreId: string,
    terminalId: string,
    action: "pin" | "unpin" | "read" | "unread" | "snooze" | "mute" | "unmute",
  ) => {
    if (props.onMarkEntry) {
      props.onMarkEntry(coreId, terminalId, action);
    } else {
      void SigoInbox.markEntry(coreId, terminalId, action);
    }
  };

  const renderGroup = (group: Accessor<AnyInboxGroup>) => {
    const groupLabel = computed(() => group().label);
    const groupCount = computed(() => group().count);
    const groupCollapsed = computed(() => group().collapsed);
    const groupEntriesMeta = computed(() => {
      const label = groupLabel();
      const entries = props.inbox().entries.filter((e) => e.group === label);
      return computeInboxTreeMeta(entries);
    });

    return (
      <View
        testID={`inbox-group-${groupLabel()}`}
        role="region"
        accessibilityLabel={`${groupLabel()} ${groupCount()}`}
        class="flex-col gap-0.5"
      >
        <View
          testID={`inbox-group-toggle-${groupLabel()}`}
          role="button"
          accessible={true}
          focusable={true}
          accessibilityLabel={`${groupLabel()} ${groupCount()}`}
          accessibilityState={{ expanded: !groupCollapsed() }}
          class="h-[24px] px-2 flex-row items-center gap-1.5 hover:bg-fill-hover rounded-(--radius-inner) cursor-default select-none"
          onPress={() => handleToggleGroup(groupLabel())}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              handleToggleGroup(groupLabel());
            }
          }}
        >
          <Icon
            name={groupCollapsed() ? "chevron-right" : "chevron-down"}
            size="xs"
            tone="subtle"
          />
          <Text class="text-(--text-caption) font-medium text-fg-subtle select-none">
            {() => `${groupLabel()} ${groupCount()}`}
          </Text>
        </View>

        {() =>
          groupCollapsed() ? null : (
            <View testID={`inbox-group-items-${groupLabel()}`} class="flex-col gap-0.5">
              <Each of={groupEntriesMeta()} key={(meta) => meta.key}>
                {(meta) => (
                  <InboxRow
                    entry={() => meta().entry}
                    hasNextSibling={() => meta().hasNextSibling}
                    hasRootGuide={() => meta().hasRootGuide}
                    {...(props.nowMs !== undefined && { nowMs: props.nowMs })}
                    {...(props.reducedMotionOverride !== undefined && {
                      reducedMotionOverride: props.reducedMotionOverride,
                    })}
                    {...(props.skipNativePopup ? { skipNativePopup: true } : {})}
                    onOpen={handleOpenEntry}
                    onMark={handleMarkEntry}
                  />
                )}
              </Each>
            </View>
          )
        }
      </View>
    );
  };

  return (
    <View
      testID="inbox-panel-root"
      role="region"
      accessibilityLabel="Inbox"
      class="flex-1 min-h-0 flex-col gap-1.5 overflow-hidden"
    >
      <View class="h-[24px] px-2 flex-row items-center justify-between gap-2 shrink-0">
        <View
          testID="inbox-toggle-button"
          role="button"
          accessible={true}
          focusable={true}
          accessibilityLabel="Inbox"
          accessibilityState={{ expanded: !props.inbox().inboxCollapsed }}
          class="flex-row items-center gap-1.5 cursor-default select-none"
          onPress={handleToggleCollapsed}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              handleToggleCollapsed();
            }
          }}
        >
          <Text class="text-(--text-label) font-semibold text-fg-subtle select-none">Inbox</Text>
          {() =>
            showCollapsedBadge() ? (
              <View
                testID="inbox-needs-you-badge"
                accessible={true}
                accessibilityLabel={`${props.inbox().needsYouCount} needs you`}
                class="h-[16px] px-1.5 items-center justify-center rounded-(--radius-capsule) bg-status-attention"
              >
                <Text class="text-(--text-caption) font-semibold text-fg-on-accent select-none">
                  {() => `${props.inbox().needsYouCount}`}
                </Text>
              </View>
            ) : null
          }
        </View>

        {() =>
          hasNeedsYou() ? (
            <View
              testID="inbox-next-button"
              role="button"
              accessible={true}
              focusable={true}
              accessibilityLabel="Next needs you"
              class="h-[18px] px-2 items-center justify-center rounded-(--radius-capsule) bg-fill-regular hover:bg-fill-hover cursor-default select-none"
              onPress={handleNext}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  handleNext();
                }
              }}
            >
              <Text class="text-(--text-caption) font-medium text-fg-muted select-none">Next</Text>
            </View>
          ) : null
        }
      </View>

      {() => {
        const mode = bodyMode();
        if (mode === "collapsed") return null;

        if (mode === "fallback") {
          return (
            <Scroll testID="inbox-scroll" class="flex-1 min-h-0">
              {approvals()}
              <View testID="inbox-fallback" class="flex-col gap-1 px-2 pb-2">
                <Text class="text-(--text-caption) text-fg-muted select-none">
                  No terminals on this computer have reported agent status yet.
                </Text>
                <Each
                  of={props.inbox().fallback}
                  key={(item) => `${item.environmentId}:${item.coreId}:${item.terminalId}`}
                >
                  {(item) => (
                    <View
                      testID={`inbox-fallback-${item().terminalId}`}
                      role="button"
                      accessible={true}
                      focusable={true}
                      accessibilityLabel={
                        item().title.length > 0 ? item().title : item().terminalId
                      }
                      class="h-[28px] px-2 flex-row items-center rounded-(--radius-row) hover:bg-fill-hover cursor-default select-none"
                      onPress={() => handleOpenEntry(item().coreId, item().terminalId)}
                    >
                      <Text class="text-(--text-body) text-fg select-none truncate">
                        {() => (item().title.length > 0 ? item().title : item().terminalId)}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          );
        }

        if (mode === "empty") {
          return (
            <Scroll testID="inbox-scroll" class="flex-1 min-h-0">
              {approvals()}
              <Text
                testID="inbox-empty"
                class="px-2 text-(--text-caption) text-fg-muted select-none"
              >
                No agents shown in Spaces.
              </Text>
            </Scroll>
          );
        }

        return (
          <Scroll testID="inbox-scroll" class="flex-1 min-h-0">
            {approvals()}
            <View testID="inbox-groups" class="flex-col gap-2 pb-2">
              <Each of={orderedGroups()} key={(group) => group.label}>
                {(group) => renderGroup(group)}
              </Each>
            </View>
          </Scroll>
        );
      }}
    </View>
  );
}
