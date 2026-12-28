// Gallery: composite surfaces -- empty states, list rows, settings groups, summary cards, and bottom actions.
import { useState } from "react";
import { Text, View } from "react-native";

import {
  ActionCard,
  BottomActionBar,
  Button,
  EmptyState,
  HoldButton,
  InitialTile,
  ListItem,
  ListSectionHeader,
  LoadMoreButton,
  SettingsGroup,
  SettingsRow,
  SkeletonList,
  StatusDot,
  SummaryCard,
  Tag,
  Toggle,
  UnreadTitle,
} from "../../../ui/index.ts";
import { QUESTIONS } from "../chat-states.ts";
import { MENU_OPTIONS, noop, SPACE, SPACE_NAMES, type MenuValue } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { RequestDemo } from "./chat-thread-states.tsx";

const LONG_SUMMARY_TITLE = `${SPACE} · Organize terminal verification notes and verify summary card truncation`;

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

export const patternFeedbackSurfaceEntries: readonly GalleryEntry[] = [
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
    states: [
      { label: "Group + footer", render: () => <SettingsDemo /> },
      {
        label: "Caption + note",
        render: () => (
          <SettingsGroup
            caption="Allowed groups"
            note={
              <Text className="px-1 pb-4 text-body text-fg-muted">
                Every message to Iris needs a mention.
              </Text>
            }
          >
            <SettingsRow label="Payments team" value="Answer only" chevron onPress={noop} />
          </SettingsGroup>
        ),
      },
    ],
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
        label: "Needs you, with a long title and the options below",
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
            request={null}
            tag={<Tag tone="warning">Permission</Tag>}
            meta="sigo · MacBook Pro"
            onPress={noop}
            accessibilityLabel={`${LONG_SUMMARY_TITLE}, Unread, Needs you, 4 min`}
            answer={<RequestDemo request={QUESTIONS.options} />}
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
