import { type Accessor, computed, Text, View } from "nsh";
import {
  type InboxEntrySliceVm,
  type InboxEntryVm,
  type InboxSnapshotVm,
  type SidebarInboxSliceVm,
  SigoInbox,
} from "sigo-native";

import { inboxStateColor, inboxTokens } from "./inbox-tokens.ts";

export interface InboxPanelProps {
  readonly inbox: Accessor<SidebarInboxSliceVm | InboxSnapshotVm>;
  readonly theme?: string;
  readonly onNextNeedsYou?: () => void;
  readonly onOpenEntry?: (coreId: string, terminalId: string) => void;
  readonly onToggleCollapsed?: () => void;
  readonly onToggleGroup?: (group: string) => void;
}

const HELPER_INDENT_STEP = 14;

/**
 * Native Inbox sidebar section (`DeskShell.dc.html`, `DP-058`, SIGO-1056).
 *
 * Reads exclusively from the independent `SigoInbox` signal so live agent attention updates
 * never trigger re-renders in terminal panes. Uses canonical agent states (`Needs you`,
 * `In progress`, `Done`, `Idle`, `Error`) and bold-only unread weight (decision 0009).
 */
export function InboxPanel(props: InboxPanelProps) {
  const tokens = computed(() => inboxTokens(props.theme ?? "dark"));

  const handleNext = () => {
    if (props.onNextNeedsYou) {
      props.onNextNeedsYou();
    } else {
      void SigoInbox.nextNeedsYou();
    }
  };

  const handleOpenEntry = (coreId: string, terminalId: string) => {
    if (props.onOpenEntry) {
      props.onOpenEntry(coreId, terminalId);
    } else {
      void SigoInbox.openEntry(coreId, terminalId);
    }
  };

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

  const renderEntryRow = (entry: InboxEntrySliceVm | InboxEntryVm) => {
    const indent = entry.depth * HELPER_INDENT_STEP;
    return (
      <View
        testID={`inbox-entry-${entry.terminalId}`}
        role="button"
        class="flex-row items-center justify-between gap-2 px-2 py-1"
        style={{
          ...(indent > 0 ? { paddingLeft: indent } : {}),
          borderRadius: tokens().rowRadius,
        }}
        onPress={() => handleOpenEntry(entry.coreId, entry.terminalId)}
      >
        <View class="flex-row items-center gap-2">
          <Text
            testID={`inbox-title-${entry.terminalId}`}
            class={entry.unread ? "font-semibold" : "font-normal"}
            style={{ color: entry.unread ? tokens().fg : tokens().fgMuted }}
          >
            {entry.title.length > 0 ? entry.title : entry.terminalId}
          </Text>
          {entry.muted ? (
            <Text testID={`inbox-muted-${entry.terminalId}`} style={{ color: tokens().fgSubtle }}>
              Muted
            </Text>
          ) : null}
        </View>
        {entry.state !== "Idle" ? (
          <Text
            testID={`inbox-state-${entry.terminalId}`}
            style={{ color: inboxStateColor(entry.state, props.theme ?? "dark") }}
          >
            {entry.state}
          </Text>
        ) : null}
      </View>
    );
  };

  return (
    <View
      testID="inbox-panel-root"
      class="gap-2 rounded-md p-2"
      style={{
        backgroundColor: tokens().surfaceCard,
        borderColor: tokens().lineHair,
        borderWidth: 1,
      }}
    >
      <View class="flex-row items-center justify-between gap-2">
        <View
          testID="inbox-toggle-button"
          role="button"
          class="flex-row items-center gap-2 px-1 py-0.5"
          onPress={handleToggleCollapsed}
        >
          <Text class="font-semibold" style={{ color: tokens().fg }}>
            Inbox
          </Text>
          {() => {
            const snap = props.inbox();
            if (!snap.inboxCollapsed || snap.needsYouCount === 0) return null;
            return (
              <View
                testID="inbox-needs-you-badge"
                class="px-2 py-0.5"
                style={{
                  backgroundColor: tokens().statusAttention,
                  borderRadius: tokens().pillRadius,
                }}
              >
                <Text style={{ color: tokens().surfaceCard }}>{`${snap.needsYouCount}`}</Text>
              </View>
            );
          }}
        </View>

        {() =>
          props.inbox().needsYouCount > 0 ? (
            <View
              testID="inbox-next-button"
              role="button"
              class="px-2 py-0.5"
              style={{
                backgroundColor: tokens().fillRegular,
                borderRadius: tokens().pillRadius,
              }}
              onPress={handleNext}
            >
              <Text style={{ color: tokens().fgMuted }}>Next</Text>
            </View>
          ) : null
        }
      </View>

      {() => {
        const snap = props.inbox();
        if (snap.inboxCollapsed) return null;

        if (snap.hasFallback) {
          return (
            <View testID="inbox-fallback" class="gap-1">
              <Text style={{ color: tokens().fgMuted }}>
                No terminals on this computer have reported agent status yet.
              </Text>
              {snap.fallback.map((item) => (
                <View
                  testID={`inbox-fallback-${item.terminalId}`}
                  role="button"
                  class="px-2 py-1"
                  onPress={() => handleOpenEntry(item.coreId, item.terminalId)}
                >
                  <Text style={{ color: tokens().fg }}>
                    {item.title.length > 0 ? item.title : item.terminalId}
                  </Text>
                </View>
              ))}
            </View>
          );
        }

        if (snap.groups.length === 0) {
          return (
            <Text testID="inbox-empty" style={{ color: tokens().fgMuted }}>
              No agents shown in Spaces.
            </Text>
          );
        }

        return (
          <View testID="inbox-groups" class="gap-2">
            {snap.groups.map((group) => {
              const groupEntries = snap.entries.filter((e) => e.group === group.label);
              return (
                <View testID={`inbox-group-${group.label}`} class="gap-1">
                  <View
                    testID={`inbox-group-toggle-${group.label}`}
                    role="button"
                    class="flex-row items-center justify-between px-1 py-0.5"
                    onPress={() => handleToggleGroup(group.label)}
                  >
                    <Text class="font-medium" style={{ color: tokens().fgMuted }}>
                      {`${group.label} ${group.count}`}
                    </Text>
                  </View>
                  {group.collapsed ? null : (
                    <View class="gap-1">{groupEntries.map(renderEntryRow)}</View>
                  )}
                </View>
              );
            })}
          </View>
        );
      }}
    </View>
  );
}
