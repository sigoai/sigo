import { Text, View, mount, setColorScheme, signal } from "nsh";
import { Window } from "nsh/desktop";

import {
  AgentMark,
  Button,
  Command,
  CutText,
  CutTooltip,
  Dialog,
  ExternalLink,
  Icon,
  IconButton,
  List,
  Overlay,
  Popover,
  Scroll,
  Sheet,
  Tab,
  Tabs,
  TitleBar,
  ToastViewport,
  Tooltip,
  createToastController,
  getLastPopupMenuSnapshot,
  popupMenu,
  selectLastPopupMenuItem,
  setApplicationMenuThrottled,
  type DesktopMenuEntry,
} from "./index.ts";

interface DemoRow {
  readonly id: string;
  readonly title: string;
}

/** A row 120px wide with a name in it. */
function NamedRow(props: { readonly name: string; readonly testID: string }) {
  const hovered = signal(false);
  const cut = signal(false);
  return (
    <View
      testID={props.testID}
      class="w-[120px] flex-row"
      tooltip={<CutTooltip cut={cut()} text={props.name} />}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
    >
      <CutText
        text={props.name}
        class="flex-1 min-w-0 text-(--text-body) text-fg truncate select-none"
        hovered={hovered()}
        onCut={(value) => cut.set(value)}
      />
    </View>
  );
}

const INITIAL_ROWS: readonly DemoRow[] = [
  { id: "row-1", title: "Workspace Alpha" },
  { id: "row-2", title: "Workspace Beta" },
  { id: "row-3", title: "Workspace Gamma" },
];

function triggerMenuSelect() {
  selectLastPopupMenuItem("split-right");
}

function UiPrimitivesFixture() {
  const scheme = signal<"light" | "dark">("dark");
  const activeTab = signal<"overview" | "files" | "chat">("overview");
  const rows = signal<readonly DemoRow[]>(INITIAL_ROWS);
  const dialogOpen = signal(false);
  const popoverOpen = signal(false);
  const sheetOpen = signal(false);
  const lastMenuAction = signal("none");
  const menuSyncCount = signal(0);
  const toastController = createToastController();

  const toggleScheme = () => {
    const next = scheme() === "dark" ? "light" : "dark";
    scheme.set(next);
    setColorScheme(next);
  };

  const appendRow = () => {
    const list = rows();
    rows.set([...list, { id: `row-${list.length + 1}`, title: `Workspace ${list.length + 1}` }]);
  };

  const triggerPopupMenu = () => {
    const entries: DesktopMenuEntry[] = [
      {
        id: "new-terminal",
        label: "Terminal",
        icon: "terminal",
        shortcut: "mod+t",
        onSelect: () => lastMenuAction.set("new-terminal"),
      },
      { type: "separator" },
      {
        id: "more",
        label: "More",
        submenu: [
          {
            id: "split-right",
            label: "Split right",
            icon: "columns-2",
            onSelect: () => lastMenuAction.set("split-right"),
          },
          {
            id: "unavailable",
            label: "Not installed",
            disabled: true,
            onSelect: () => lastMenuAction.set("unavailable"),
          },
        ],
      },
    ];
    void popupMenu(entries, { menuId: "fixture-create", skipNativePopup: true });
  };

  const syncAppMenuTwice = () => {
    let applied = 0;
    const fakeApply = () => {
      applied++;
    };
    const entries: DesktopMenuEntry[] = [
      {
        label: "File",
        submenu: [
          {
            label: "New Tab",
            shortcut: "mod+t",
            onSelect: () => lastMenuAction.set("app-menu-v1"),
          },
        ],
      },
    ];
    setApplicationMenuThrottled(entries, fakeApply);
    setApplicationMenuThrottled(entries, fakeApply);
    menuSyncCount.set(applied);
  };

  return (
    <View class="flex-1 bg-surface-ground text-fg" testID="ui-fixture-root">
      <TitleBar testID="fixture-titlebar" class="px-3 justify-between border-b border-line-hair">
        <View class="flex-row items-center gap-2">
          <AgentMark agent="sigo" size="md" testID="brand-sigo" />
          <Text class="text-(--text-body) font-medium select-none">Sigo UI Fixture</Text>
        </View>
        <View class="flex-row items-center gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            icon="sun"
            label={`Theme: ${scheme()}`}
            testID="toggle-theme-btn"
            onPress={toggleScheme}
          />
          <IconButton
            icon="plus"
            size="sm"
            accessibilityLabel="Add workspace row"
            testID="append-row-btn"
            tooltip={<Tooltip>Add row</Tooltip>}
            onPress={appendRow}
          />
        </View>
      </TitleBar>

      <View class="flex-col px-3 py-2">
        <NamedRow testID="name-fits" name="Short name" />
        <NamedRow testID="name-cut" name="A name that has no room here" />
      </View>

      <View class="flex-row items-center gap-2 px-3 py-2 border-b border-line-hair">
        <Tabs variant="pill" accessibilityLabel="Fixture views" testID="fixture-tabs">
          <Tab
            selected={activeTab() === "overview"}
            testID="tab-overview"
            onPress={() => activeTab.set("overview")}
          >
            <Icon name="home" size="sm" tone="muted" />
            <Text class="select-none">Overview</Text>
          </Tab>
          <Tab
            selected={activeTab() === "files"}
            testID="tab-files"
            onPress={() => activeTab.set("files")}
          >
            <Icon name="folder" size="sm" tone="muted" />
            <Text class="select-none">Files</Text>
          </Tab>
          <Tab
            selected={activeTab() === "chat"}
            testID="tab-chat"
            onPress={() => activeTab.set("chat")}
          >
            <Icon name="message-circle" size="sm" tone="muted" />
            <Text class="select-none">Chat</Text>
          </Tab>
        </Tabs>
        <Text class="text-(--text-label) text-fg-muted" testID="active-tab-label">
          {`Active tab: ${activeTab()}`}
        </Text>
      </View>

      <View class="flex-row items-center gap-3 px-3 py-2 border-b border-line-hair">
        <AgentMark agent="claude" testID="brand-claude" />
        <AgentMark agent="codex" testID="brand-codex" />
        <AgentMark agent="opencode" testID="brand-opencode" />
        <AgentMark agent="antigravity" testID="brand-antigravity" />
        <AgentMark agent="pi" testID="brand-pi" />
        <AgentMark agent={null} fallback="shell" testID="brand-shell" />
        <ExternalLink label="Docs" trailingIcon="external-link" testID="external-link" />
      </View>

      <View class="flex-row flex-wrap items-center gap-2 px-3 py-2">
        <Button
          size="sm"
          label="Open Dialog"
          testID="open-dialog-btn"
          onPress={() => dialogOpen.set(true)}
        />
        <Button
          size="sm"
          label="Open Sheet"
          testID="open-sheet-btn"
          onPress={() => sheetOpen.set(true)}
        />
        <Popover
          open={popoverOpen()}
          onOpenChange={(e) => popoverOpen.set(e.open)}
          trigger={<Button size="sm" label="Toggle Popover" testID="toggle-popover-btn" />}
        >
          <Text class="text-(--text-label) text-fg-on-popover" testID="popover-body">
            Popover content ready
          </Text>
        </Popover>
        <Button
          size="sm"
          label="Show Toast"
          testID="show-toast-btn"
          onPress={() =>
            toastController.push({
              id: "undo-close",
              title: "Pane closed",
              description: "Press Undo to restore",
              tone: "default",
            })
          }
        />
        <Button size="sm" label="Open Menu" testID="open-menu-btn" onPress={triggerPopupMenu} />
        <Button
          size="sm"
          label="Select Menu Item"
          testID="select-menu-btn"
          onPress={triggerMenuSelect}
        />
        <Button
          size="sm"
          label="Sync App Menu"
          testID="sync-app-menu-btn"
          onPress={syncAppMenuTwice}
        />
      </View>

      <Text class="px-3 text-(--text-label) text-fg-muted" testID="menu-status">
        {`Menu action: ${lastMenuAction()} | Syncs: ${menuSyncCount()} | Last: ${getLastPopupMenuSnapshot().menuId ?? "none"}`}
      </Text>

      <Scroll
        horizontal={true}
        fadingEdgeLength={24}
        smoothWheel={true}
        class="h-[36px] px-3"
        testID="fixture-scroll"
      >
        <View class="flex-row items-center gap-2">
          <Each of={rows()} key={(item) => item.id}>
            {(item) => (
              <View
                class="px-2 py-1 bg-surface-card rounded-(--radius-row) corner-squircle"
                testID={item().id}
              >
                <Text class="text-(--text-label) text-fg">{item().title}</Text>
              </View>
            )}
          </Each>
        </View>
      </Scroll>

      <List
        each={rows()}
        keyExtractor={(item) => item.id}
        estimatedItemSize={28}
        class="flex-1 px-3 py-2"
        testID="fixture-list"
      >
        {(item) => (
          <View class="h-[28px] flex-row items-center gap-2 px-2 rounded-(--radius-row)">
            <Icon name="terminal" size="sm" tone="muted" />
            <Text class="text-(--text-label) text-fg">{item().title}</Text>
          </View>
        )}
      </List>

      <Dialog
        open={dialogOpen()}
        size="palette"
        accessibilityLabel="Quick command"
        testID="fixture-dialog"
        onOpenChange={(e) => dialogOpen.set(e.open)}
      >
        <Command
          accessibilityLabel="Fixture command list"
          placeholder="Search commands..."
          items={[
            { id: "cmd-1", label: "Open Settings", group: "General" },
            { id: "cmd-2", label: "Toggle Sidebar", group: "View" },
          ]}
          testID="fixture-command"
          onCancel={() => dialogOpen.set(false)}
          onSelect={() => dialogOpen.set(false)}
        />
        <View class="p-2 border-t border-line-hair flex-row justify-end">
          <Button
            size="sm"
            label="Close Dialog"
            testID="close-dialog-btn"
            onPress={() => dialogOpen.set(false)}
          />
        </View>
      </Dialog>

      <Sheet
        open={sheetOpen()}
        side="right"
        accessibilityLabel="Fixture sheet"
        testID="fixture-sheet"
        onOpenChange={(e) => sheetOpen.set(e.open)}
      >
        <View class="p-4 gap-2">
          <Text class="text-(--text-title) text-fg">Inspector Sheet</Text>
          <Button
            size="sm"
            label="Close Sheet"
            testID="close-sheet-btn"
            onPress={() => sheetOpen.set(false)}
          />
        </View>
      </Sheet>

      <Overlay class="pointer-events-none" testID="fixture-overlay" />
      <ToastViewport controller={toastController} testID="fixture-toast-viewport" />
    </View>
  );
}

mount(() => (
  <Window id="ui-primitives-fixture" title="UI Primitives Fixture">
    {() => <UiPrimitivesFixture />}
  </Window>
));
