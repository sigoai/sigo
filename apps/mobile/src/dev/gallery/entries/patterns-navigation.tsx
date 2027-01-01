// Gallery: composite patterns -- form fields, menus, sheet content, headers, and navigation.
import { useState } from "react";
import { Text, View } from "react-native";

import {
  ActionMenu,
  AgentMark,
  BotAvatar,
  BackButton,
  Button,
  ChoiceSheet,
  ContextMenu,
  Field,
  FilterChips,
  HomeTabBar,
  type HomeTabKey,
  InfoSheet,
  Menu,
  PageTitle,
  SheetHeader,
  SwipeTabs,
  TERMINAL_KEY_PAGES,
  TextareaField,
  TitleSwitcher,
} from "../../../ui/index.ts";
import {
  FILTER_OPTIONS,
  MENU_OPTIONS,
  noop,
  SPACE,
  type FilterValue,
  type MenuValue,
} from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { TerminalArrowPadDemo, TerminalKeyBarDemo } from "./chat-fixtures.tsx";

function FieldDemo({ initial, secure }: { initial: string; secure?: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <Field
      label={secure === true ? "Access token" : "Service URL"}
      value={value}
      onChangeText={setValue}
      onClear={() => setValue("")}
      {...(secure === true && { secure })}
    />
  );
}

function TextareaDemo({ variant }: { variant: "box" | "grouped" }) {
  const [value, setValue] = useState("Run pnpm check first.");
  return (
    <TextareaField
      label="Quick reply"
      value={value}
      onChangeText={setValue}
      maxLength={200}
      variant={variant}
      footer="Replies are written directly to the terminal."
    />
  );
}

function MenuDemo() {
  const [value, setValue] = useState<MenuValue>("recent");
  return (
    <Menu
      title="Sort"
      options={MENU_OPTIONS}
      value={value}
      onSelect={setValue}
      testID="gallery-menu"
    >
      <Button variant="secondary" size="small" rightIcon="chevron-down">
        Sort
      </Button>
    </Menu>
  );
}

function ChoiceSheetDemo() {
  const [value, setValue] = useState<FilterValue>("attention");
  return (
    <ChoiceSheet
      title="Filter"
      options={[
        ...FILTER_OPTIONS,
        { value: "idle" as FilterValue, label: "Clear filter", tone: "destructive" as const },
      ]}
      value={value}
      onSelect={setValue}
      testID="gallery-choice-sheet"
    />
  );
}

function FilterChipsDemo() {
  const [value, setValue] = useState<string>("all");
  return (
    <FilterChips
      filter={{ label: "Filter by computer", options: FILTER_OPTIONS, value, onSelect: setValue }}
    />
  );
}

function HomeTabBarDemo() {
  const [selected, setSelected] = useState<HomeTabKey>("inbox");
  return (
    <View className="h-[360px]">
      <HomeTabBar
        items={[
          {
            key: "inbox",
            label: "Terminals",
            icon: { sf: "tray.fill", md: "terminal" },
            badge: 3,
            badgeLabel: "3 need you",
          },
          { key: "bots", label: "Bots", icon: { sf: "circle.hexagongrid.fill", md: "smart_toy" } },
          { key: "tasks", label: "Tasks", icon: { sf: "checkmark.circle", md: "task_alt" } },
          { key: "search", label: "Search", icon: { sf: "magnifyingglass", md: "search" } },
        ]}
        selected={selected}
        onSelect={setSelected}
        pages={{
          inbox: <Text className="p-4 text-body text-fg">Terminals, 3 need you</Text>,
          bots: <Text className="p-4 text-body text-fg">Bots</Text>,
          tasks: <Text className="p-4 text-body text-fg">Tasks</Text>,
          search: <Text className="p-4 text-body text-fg">Search</Text>,
        }}
      />
    </View>
  );
}

function SwipeTabsDemo() {
  const [value, setValue] = useState<FilterValue>("all");
  return (
    <View className="h-[160px]">
      <SwipeTabs
        tabs={FILTER_OPTIONS.map((option) => ({
          value: option.value,
          label: option.label,
          render: () => (
            <View className="flex-1 items-center justify-center">
              <Text className="text-body text-fg-muted">{option.label}</Text>
            </View>
          ),
        }))}
        value={value}
        onChange={setValue}
      />
    </View>
  );
}

export const patternNavigationEntries: readonly GalleryEntry[] = [
  {
    component: "Field",
    states: [
      { label: "Empty", render: () => <FieldDemo initial="" /> },
      { label: "Filled + clear", render: () => <FieldDemo initial="https://relay.example.com" /> },
      { label: "secure", render: () => <FieldDemo initial="gallery-secret" secure /> },
    ],
  },
  {
    component: "TextareaField",
    states: [
      { label: "variant=box", render: () => <TextareaDemo variant="box" /> },
      { label: "variant=grouped", render: () => <TextareaDemo variant="grouped" /> },
    ],
  },
  {
    component: "ActionMenu",
    states: [
      {
        label: "Tap to expand",
        render: () => (
          <ActionMenu
            title="Terminal actions"
            actions={[
              { key: "rename", label: "Rename" },
              { key: "copy", label: "Copy link", systemImage: "doc.on.doc" },
              { key: "close", label: "End terminal", tone: "destructive" },
            ]}
            onAction={noop}
            testID="gallery-action-menu"
          >
            <Button variant="secondary" size="small" leftIcon="ellipsis-horizontal">
              Actions
            </Button>
          </ActionMenu>
        ),
      },
    ],
  },
  { component: "Menu", states: [{ label: "Single choice", render: () => <MenuDemo /> }] },
  {
    component: "ContextMenu",
    states: [
      {
        label: "Long-press to expand",
        render: () => (
          <ContextMenu
            title={SPACE}
            actions={[
              { key: "open", label: "Open" },
              { key: "remove", label: "Remove", tone: "destructive" },
            ]}
            onAction={noop}
            testID="gallery-context-menu"
          >
            <View className="rounded-card bg-surface-card p-4">
              <Text className="text-body text-fg">Long-press this card</Text>
            </View>
          </ContextMenu>
        ),
      },
    ],
  },
  {
    component: "ChoiceSheet",
    states: [
      { label: "Inline render (selected + destructive)", render: () => <ChoiceSheetDemo /> },
    ],
  },
  {
    component: "InfoSheet",
    states: [
      {
        label: "Inline render",
        render: () => (
          <InfoSheet
            title="What is a relay?"
            description="The relay only forwards end-to-end encrypted traffic and cannot see terminal contents."
            onClose={noop}
          />
        ),
      },
    ],
  },
  {
    component: "SheetHeader",
    states: [
      { label: "Title + close", render: () => <SheetHeader title="Add computer" close /> },
      {
        label: "Back + done (disabled)",
        render: () => (
          <SheetHeader
            title="Service URL"
            onBack={noop}
            done={{ label: "Done", onPress: noop }}
            doneDisabled
          />
        ),
      },
      {
        label: "Cancel + done",
        render: () => (
          <SheetHeader
            title="Rename"
            cancel={{ label: "Cancel", onPress: noop }}
            done={{ label: "Done", onPress: noop }}
          />
        ),
      },
    ],
  },
  {
    component: "BackButton",
    states: [{ label: "Default", render: () => <BackButton onPress={noop} /> }],
  },
  {
    component: "FilterChips",
    states: [{ label: "Content row under native bar", render: () => <FilterChipsDemo /> }],
  },
  {
    component: "PageTitle",
    states: [
      {
        label: "working",
        render: () => (
          <PageTitle
            mark={<BotAvatar seed={1} tone={1} size="bar" working />}
            title="Iris"
            subtitle="Working"
          />
        ),
      },
      ...[
        { label: "At rest", title: "Fix the login test" },
        {
          label: "Long name",
          title: "Translate every checkout error and check that no language wraps",
        },
      ].map(({ label, title }) => ({
        label,
        render: () => (
          <PageTitle mark={<AgentMark agent="claude" size={28} />} title={title} subtitle="sigo" />
        ),
      })),
    ],
  },
  { component: "HomeTabBar", states: [{ label: "With badge", render: () => <HomeTabBarDemo /> }] },
  {
    component: "SwipeTabs",
    states: [{ label: "Four swipeable pages", render: () => <SwipeTabsDemo /> }],
  },
  {
    component: "TitleSwitcher",
    states: [{}, { waits: true }, { updating: true }].map((props) => ({
      label: Object.keys(props)[0] ?? "At rest",
      render: () => (
        <TitleSwitcher
          title="All Spaces"
          accessibilityLabel="All Spaces, choose a Space"
          {...props}
          onPress={noop}
          testID={`gallery-title-switcher-${Object.keys(props)[0] ?? "rest"}`}
        />
      ),
    })),
  },
  {
    component: "TerminalKeyBar",
    states: [
      { label: "At rest", render: () => <TerminalKeyBarDemo /> },
      {
        label: "Keyboard up, Ctrl locked",
        render: () => (
          <TerminalKeyBarDemo enter={false} keyboardUp modifiers={{ ctrl: true, alt: false }} />
        ),
      },
      {
        label: "Message box open",
        render: () => <TerminalKeyBarDemo enter={false} messageBoxOpen />,
      },
      {
        label: "Page 2",
        render: () => <TerminalKeyBarDemo pages={TERMINAL_KEY_PAGES.slice(1, 2)} />,
      },
      { label: "Page 3", render: () => <TerminalKeyBarDemo pages={TERMINAL_KEY_PAGES.slice(2)} /> },
      { label: "disabled", render: () => <TerminalKeyBarDemo disabled /> },
    ],
  },
  {
    component: "TerminalArrowPad",
    states: [{ label: "Open", render: () => <TerminalArrowPadDemo /> }],
  },
];
