// Gallery: composite patterns -- notices, loading/empty/error states, list rows, settings groups, bottom actions.
import { useState } from "react";
import { Text, View } from "react-native";

import {
  ActionCard,
  BottomActionBar,
  Button,
  Callout,
  DegradedNotice,
  EmptyState,
  ErrorCard,
  HoldButton,
  ListItem,
  ListSectionHeader,
  LoadingPanel,
  LoadMoreButton,
  RetryRow,
  SettingsGroup,
  SettingsRow,
  SkeletonList,
  InitialTile,
  StatePanel,
  StatusDot,
  SummaryCard,
  Tag,
  Toggle,
  UnreadTitle,
} from "../../../ui/index.ts";
import {
  MENU_OPTIONS,
  noop,
  REQUEST_TEXT,
  SPACE,
  SPACE_NAMES,
  type MenuValue,
} from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const LONG_SUMMARY_TITLE = `${SPACE} · Organize terminal verification notes and verify summary card truncation`;

const CALLOUT_TONES = ["destructive", "warning", "accent", "neutral"] as const;

function SettingsDemo() {
  const [push, setPush] = useState(true);
  const [sort, setSort] = useState<MenuValue>("recent");
  return (
    <SettingsGroup title="Notifications" footer="Settings are stored only on this device.">
      <SettingsRow
        label="Push notifications"
        sub="Notify when a terminal needs you"
        control={<Toggle on={push} onChange={setPush} accessibilityLabel="Push notifications" />}
      />
      <SettingsRow
        label="Sort"
        menu={{
          title: "Sort",
          options: MENU_OPTIONS,
          value: sort,
          onSelect: setSort,
          testID: "gallery-settings-menu",
        }}
      />
      <SettingsRow label="Service URL" value="relay.example.com" chevron dot onPress={noop} />
      <SettingsRow label="Sign out" destructive onPress={noop} last />
    </SettingsGroup>
  );
}

export const patternFeedbackEntries: readonly GalleryEntry[] = [
  {
    component: "Callout",
    states: [
      ...CALLOUT_TONES.map((tone) => ({
        label: `tone=${tone}`,
        render: () => (
          <Callout tone={tone} title="Computer offline">
            Terminals reconnect automatically once it comes back online.
          </Callout>
        ),
      })),
      {
        label: "Action + dismiss + size=sm",
        render: () => (
          <Callout
            tone="accent"
            size="sm"
            action={{ label: "Retry", onPress: noop }}
            onDismiss={noop}
            dismissLabel="Close"
          >
            1 request needs you.
          </Callout>
        ),
      },
    ],
  },
  {
    component: "StatePanel",
    states: [
      {
        label: "neutral",
        render: () => <StatePanel testID="gallery-state" message="No open terminals yet." />,
      },
      {
        label: "destructive + retry",
        render: () => (
          <StatePanel
            testID="gallery-state-error"
            tone="destructive"
            title="Unable to reach computer"
            message="Check whether the computer is online."
            onRetry={noop}
            size="sm"
          />
        ),
      },
    ],
  },
  {
    component: "ErrorCard",
    states: [
      {
        label: "variant=card",
        render: () => (
          <ErrorCard
            testID="gallery-error-card"
            variant="card"
            message="Failed to load"
            hint="Network disconnected."
            onRetry={noop}
          />
        ),
      },
      {
        label: "variant=plain, retrying",
        render: () => (
          <ErrorCard
            testID="gallery-error-plain"
            variant="plain"
            message="Failed to load"
            onRetry={noop}
            isRetrying
          />
        ),
      },
    ],
  },
  {
    component: "DegradedNotice",
    states: [
      {
        label: "No retry",
        render: () => (
          <DegradedNotice
            testID="gallery-degraded"
            message="Relay is slow; display may be delayed."
          />
        ),
      },
      {
        label: "With retry",
        render: () => (
          <DegradedNotice
            testID="gallery-degraded-retry"
            message="Some data failed to load."
            onRetry={noop}
            retryLabel="Retry"
          />
        ),
      },
    ],
  },
  {
    component: "RetryRow",
    states: [
      { label: "Default", render: () => <RetryRow onRetry={noop} /> },
      { label: "Retrying", render: () => <RetryRow onRetry={noop} isRetrying /> },
    ],
  },
  {
    component: "LoadingPanel",
    states: [{ label: "With label", render: () => <LoadingPanel label="Opening terminal…" /> }],
  },
  {
    component: "EmptyState",
    states: [
      {
        label: "No action",
        render: () => <EmptyState icon="file-tray-outline" text="Nothing needs you right now." />,
      },
      {
        label: "Title + action",
        render: () => (
          <EmptyState
            icon="laptop-outline"
            title="No computers yet"
            text="Sign in with the same account on your computer and it will appear here."
            action={{ label: "Learn how to connect", onPress: noop }}
          />
        ),
      },
    ],
  },
  {
    component: "SkeletonList",
    states: [
      {
        label: "itemClassName × 3",
        render: () => (
          <SkeletonList
            count={3}
            accessibilityLabel="Loading"
            itemClassName="h-[58px] w-full rounded-card"
          />
        ),
      },
    ],
  },
  {
    component: "LoadMoreButton",
    states: [
      { label: "12 remaining", render: () => <LoadMoreButton remaining={12} onPress={noop} /> },
    ],
  },
  {
    component: "SettingsGroup",
    states: [{ label: "Group + footer", render: () => <SettingsDemo /> }],
  },
  {
    component: "SettingsRow",
    states: [
      {
        label: "Value / chevron / destructive",
        render: () => (
          <View>
            <SettingsRow label="Font size" value="14" chevron onPress={noop} />
            <SettingsRow label="Remove device" destructive onPress={noop} last />
          </View>
        ),
      },
    ],
  },
  {
    component: "ActionCard",
    states: [
      {
        label: "Enabled / disabled",
        render: () => (
          <View className="gap-2">
            <ActionCard
              eyebrow="Next step"
              title="Add this phone"
              action="Start"
              icon="phone-portrait-outline"
              disabled={false}
              onPress={noop}
            />
            <ActionCard
              eyebrow="Requires computer online"
              title="New terminal"
              action="New"
              icon="add"
              disabled
              onPress={noop}
            />
          </View>
        ),
      },
    ],
  },
  {
    component: "ListItem",
    states: [
      {
        label: "Default / selected / dimmed",
        render: () => (
          <View>
            <ListItem leading={<InitialTile letter="H" tone={1} />} onPress={noop}>
              <Text className="text-body text-fg">{SPACE_NAMES[0]}</Text>
            </ListItem>
            <ListItem leading={<InitialTile letter="S" tone={2} />} selected onPress={noop}>
              <Text className="text-body text-fg">{SPACE_NAMES[1]}</Text>
            </ListItem>
            <ListItem leading={<InitialTile letter="R" tone={3} />} dimmed onPress={noop}>
              <Text className="text-body text-fg">{SPACE_NAMES[2]}</Text>
            </ListItem>
          </View>
        ),
      },
    ],
  },
  {
    component: "ListSectionHeader",
    states: [
      { label: "With count", render: () => <ListSectionHeader label="Needs you" count={2} /> },
    ],
  },
  {
    component: "SummaryCard",
    states: [
      {
        label: "Needs you · long title, multi-line prompt, and inline reply keys",
        render: () => (
          <SummaryCard
            leading={<InitialTile letter="H" tone={1} />}
            attention
            title={
              <UnreadTitle unread numberOfLines={1} className="min-w-0 flex-1 text-title">
                {LONG_SUMMARY_TITLE}
              </UnreadTitle>
            }
            status={<StatusDot status="attention" />}
            time="4 min"
            request={`${REQUEST_TEXT} This checks formatting, types, Rust, and unit tests. Run now and attach the results?`}
            tag={<Tag tone="warning">Permission</Tag>}
            meta="sigo · MacBook Pro"
            onPress={noop}
            accessibilityLabel={`${LONG_SUMMARY_TITLE}, Unread, Needs you, 4 min`}
            replyKeys={["1", "2", "3", "⏎", "esc"].map((glyph) => ({
              glyph,
              label: `Send ${glyph === "⏎" ? "Enter" : glyph}`,
              wide: glyph === "esc",
              onPress: noop,
            }))}
          />
        ),
      },
      {
        label: "In progress",
        render: () => (
          <SummaryCard
            leading={<InitialTile letter="E" tone={2} />}
            title={
              <UnreadTitle unread={false} numberOfLines={1} className="min-w-0 flex-1 text-title">
                {SPACE_NAMES[1]}
              </UnreadTitle>
            }
            status={<StatusDot status="active" />}
            time="6 min"
            request="Reviewing expiration checks in src/auth/session.ts; found 2 suspicious spots."
            meta="edgex-web · MacBook Pro"
            onPress={noop}
            accessibilityLabel={`${SPACE_NAMES[1]}, In progress`}
          />
        ),
      },
      {
        label: "Sidebar selected / unselected offline",
        render: () => (
          <View>
            <SummaryCard
              variant="sidebar"
              selected
              leading={<InitialTile letter="S" tone={3} />}
              title={
                <UnreadTitle unread={false} numberOfLines={1} className="min-w-0 flex-1 text-title">
                  {SPACE_NAMES[2]}
                </UnreadTitle>
              }
              status={<StatusDot status="done" />}
              time="Yesterday"
              request={null}
              meta="vps-tokyo"
              onPress={noop}
              accessibilityLabel={`${SPACE_NAMES[2]}, Done`}
            />
            <SummaryCard
              variant="sidebar"
              dimmed
              disabled
              leading={<InitialTile letter="R" tone={4} />}
              title={
                <UnreadTitle unread={false} numberOfLines={1} className="min-w-0 flex-1 text-title">
                  {SPACE_NAMES[3]}
                </UnreadTitle>
              }
              status={<StatusDot status="idle" />}
              time=""
              request="Running tests before going offline."
              meta="MacBook Pro · Offline"
              onPress={noop}
              accessibilityLabel={`${SPACE_NAMES[3]}, Idle, Offline`}
            />
          </View>
        ),
      },
    ],
  },
  {
    component: "BottomActionBar",
    states: (["split", "stack"] as const).map((variant) => ({
      label: `variant=${variant}`,
      render: () => (
        <BottomActionBar variant={variant}>
          <Button variant="secondary" onPress={noop}>
            Later
          </Button>
          <Button onPress={noop}>Approve</Button>
        </BottomActionBar>
      ),
    })),
  },
  {
    component: "HoldButton",
    states: [
      {
        label: "Hold to confirm",
        render: () => (
          <HoldButton variant="destructive" onConfirm={noop}>
            Hold to delete
          </HoldButton>
        ),
      },
    ],
  },
];
