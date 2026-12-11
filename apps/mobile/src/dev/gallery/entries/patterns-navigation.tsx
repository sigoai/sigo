// Gallery: composite patterns -- form fields, menus, sheet content, headers, and navigation.
import { useState } from "react";
import { Text, View } from "react-native";

import {
  ActionMenu,
  BackButton,
  Button,
  ChoiceSheet,
  ContextMenu,
  Field,
  FilterChips,
  FilterHeader,
  Header,
  HomeTabBar,
  InfoSheet,
  Menu,
  SearchField,
  SheetHeader,
  SwipeTabs,
  TerminalKeyBar,
  TextareaField,
  TopAppBar,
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

function SearchFieldDemo({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  return <SearchField value={value} onChangeText={setValue} placeholder="Search terminals" />;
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

function FilterHeaderDemo() {
  const [value, setValue] = useState<string>("all");
  return (
    <FilterHeader
      title="Inbox"
      filter={{
        label: "Filter",
        options: FILTER_OPTIONS,
        value,
        onSelect: setValue,
        testID: "gallery-filter",
      }}
      actions={[{ icon: "search", accessibilityLabel: "Search", onPress: noop }]}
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

type TabKey = "inbox" | "bots" | "spaces";

function HomeTabBarDemo() {
  const [selected, setSelected] = useState<TabKey>("inbox");
  return (
    <View className="h-[360px]">
      <HomeTabBar
        items={[
          {
            key: "inbox",
            label: "Inbox",
            icon: { sf: "tray.fill", md: "inbox" },
            badge: 3,
            badgeLabel: "3 need you",
          },
          {
            key: "bots",
            label: "Bots",
            icon: { sf: "circle.hexagongrid.fill", md: "hub" },
          },
          {
            key: "spaces",
            label: "Spaces",
            icon: { sf: "square.stack.fill", md: "view_agenda" },
          },
        ]}
        selected={selected}
        onSelect={setSelected}
        inbox={
          <Text className="p-4 text-body text-fg">Inbox · Native glass tab bar · 3 need you</Text>
        }
        bots={<Text className="p-4 text-body text-fg">Bots · Chat list</Text>}
        spaces={<Text className="p-4 text-body text-fg">Spaces · Native tab</Text>}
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
    component: "SearchField",
    states: [
      { label: "Empty", render: () => <SearchFieldDemo initial="" /> },
      { label: "With query", render: () => <SearchFieldDemo initial="herdbeat" /> },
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
    component: "Header",
    states: [
      { label: "Title", render: () => <Header title="My computers" /> },
      {
        label: "large + trailing icon",
        render: () => (
          <Header
            title="Inbox"
            large
            rightIcons={[{ name: "search", accessibilityLabel: "Search", onPress: noop }]}
          />
        ),
      },
      {
        label: "Back + trailing label + subtitle",
        render: () => (
          <Header
            title={SPACE}
            left={<BackButton onPress={noop} />}
            rightLabel="Done"
            onRightLabelPress={noop}
            sub={<Text className="text-caption text-fg-muted">MacBook Pro · Online</Text>}
            border
          />
        ),
      },
    ],
  },
  {
    component: "FilterHeader",
    states: [{ label: "Filter + actions", render: () => <FilterHeaderDemo /> }],
  },
  {
    component: "FilterChips",
    states: [{ label: "Content row under native bar", render: () => <FilterChipsDemo /> }],
  },
  {
    component: "TopAppBar",
    states: [
      { label: "Title", render: () => <TopAppBar title="Settings" /> },
      {
        label: "Back + actions",
        render: () => (
          <TopAppBar
            title={SPACE}
            onBack={noop}
            actions={[{ icon: "ellipsis-vertical", accessibilityLabel: "More", onPress: noop }]}
          />
        ),
      },
    ],
  },
  { component: "HomeTabBar", states: [{ label: "With badge", render: () => <HomeTabBarDemo /> }] },
  {
    component: "SwipeTabs",
    states: [{ label: "Four swipeable pages", render: () => <SwipeTabsDemo /> }],
  },
  {
    component: "TerminalKeyBar",
    states: [
      { label: "Page 1 + arrows + Enter", render: () => <TerminalKeyBar onKeys={noop} /> },
      {
        label: "Page 2 + Ctrl locked",
        render: () => (
          <TerminalKeyBar
            initialPage={1}
            initialModifiers={{ ctrl: true, alt: false }}
            onKeys={noop}
          />
        ),
      },
      {
        label: "Page 3 + Alt locked",
        render: () => (
          <TerminalKeyBar
            initialPage={2}
            initialModifiers={{ ctrl: false, alt: true }}
            onKeys={noop}
          />
        ),
      },
      { label: "disabled", render: () => <TerminalKeyBar disabled onKeys={noop} /> },
    ],
  },
];
