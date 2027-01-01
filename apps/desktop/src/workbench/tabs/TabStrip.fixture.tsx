import { mount, setColorScheme, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { TabBarSliceVm, TabItemSliceVm } from "sigo-native";

import type { FilesView } from "../../files/index.ts";
import { makeFixtureInboxEntry, makeFixtureSidebarInbox } from "../../shell/fixture-snapshots.ts";
import { makeFixtureTabBar } from "../../shell/fixture-tabs.ts";
import { terminalKey } from "../../shell/terminal-ref.ts";
import {
  createTabKeys,
  DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
  registerComponentCommand,
  runComponentCommand,
} from "../../shortcuts/index.ts";
import {
  Button,
  getLastPopupMenuSnapshot,
  QuestionDialog,
  selectLastPopupMenuItem,
} from "../../ui/index.ts";
import type { TabIntent } from "./tab-strip-actions.ts";
import { TabStrip } from "./TabStrip.tsx";

/** How many tabs, by the `tabs` of the board DeskShell. */
const COUNTS: Readonly<Record<string, number>> = { none: 0, one: 1, several: 4, many: 10 };

const state = JSON.parse((await Storage.getItem("sigo_fixture_state")) ?? "{}") as Record<
  string,
  unknown
>;
setColorScheme((await Storage.getItem("sigo_fixture_theme")) === "dark" ? "dark" : "light");

const tabBar = signal<TabBarSliceVm>(makeFixtureTabBar(COUNTS[String(state["tabs"])] ?? 4));
const inbox = signal(
  makeFixtureSidebarInbox({
    entries: [
      // Another computer has a terminal of the same number.
      makeFixtureInboxEntry({ environmentId: "mini", terminalId: "terminal-2", pinned: true }),
      makeFixtureInboxEntry({ terminalId: "terminal-2" }),
    ],
  }),
);
const filesView = signal<FilesView | null>(null);
const last = signal("");
/** Command goes down or a key is pressed with it: always a new number, as from the native side. */
let presses = 0;
const hold = signal(0);
const paletteOpen = signal(false);
const tabKeys = createTabKeys(hold, () => ({
  palette: { open: paletteOpen(), actionsOpen: false },
  preferences: DEFAULT_DESKTOP_KEYBOARD_PREFERENCES,
}));

function withFront(tabs: readonly TabItemSliceVm[], id: string | undefined): TabItemSliceVm[] {
  return tabs.map((tab) =>
    tab.active === (tab.id === id) ? tab : { ...tab, active: !tab.active },
  );
}

/** What the Host does with an intent, as far as the strip shows it. */
function apply(intent: TabIntent): void {
  const { tabs } = tabBar();
  const put = (next: TabItemSliceVm[]) => tabBar.set({ ...tabBar(), tabs: next });
  switch (intent.type) {
    case "selectTab":
      put(withFront(tabs, intent.tabId));
      return;
    case "closeTab": {
      const rest = tabs.filter((tab) => tab.id !== intent.tabId);
      put(withFront(rest, (rest.find((tab) => tab.active) ?? rest[0])?.id));
      return;
    }
    case "renameTab":
      put(
        tabs.map((tab) =>
          tab.id === intent.tabId ? { ...tab, title: intent.name, explicitName: intent.name } : tab,
        ),
      );
      return;
    case "moveTab": {
      const moved = tabs.filter((tab) => tab.id === intent.tabId);
      const rest = tabs.filter((tab) => tab.id !== intent.tabId);
      put([...rest.slice(0, intent.index), ...moved, ...rest.slice(intent.index)]);
      return;
    }
    default:
  }
}

const menuText = () =>
  getLastPopupMenuSnapshot()
    .items.map((item) => (item.disabled ? `(${item.label ?? "-"})` : (item.label ?? "-")))
    .join(" | ");

registerComponentCommand("show-all-panes", () => {
  last.set("show-all-panes");
  return true;
});

mount(() => (
  <Window id="fixture" title="TabStrip Fixture" defaultSize={{ width: 1168, height: 160 }}>
    {() => (
      <View class="flex-1 bg-surface-ground">
        <TabStrip
          tabBar={tabBar}
          leadInset={() => (typeof state["lead"] === "number" ? state["lead"] : 0)}
          files={{
            view: filesView,
            changedFiles: () => (filesView() ? 5 : 0),
            press: (view) => filesView.set(filesView() === view ? null : view),
            showChanges: () => undefined,
            changes: () => null,
          }}
          inbox={inbox}
          keys={tabKeys}
          onOpenNewTerminal={() => last.set("newTerminal")}
          skipNativePopup
          actions={{
            dispatch: async (intent) => {
              last.set(JSON.stringify(intent));
              apply(intent);
            },
            markAgent: (target, mark) => last.set(`${mark} ${terminalKey(target)}`),
            lend: ({ title }) => last.set(`lend ${title}`),
            takeBack: ({ title }) => last.set(`takeBack ${title}`),
            toggleScratch: async () => last.set("toggleScratch"),
            agentAvailability: async () => ({
              claude: "available",
              codex: "available",
              opencode: "missing",
              antigravity: "available",
              pi: "available",
            }),
          }}
        />
        {() =>
          state["bare"] === true ? null : (
            <View class="flex-row flex-wrap items-center gap-2 p-2">
              <Button
                testID="btn-menu"
                size="sm"
                label="Read menu"
                onPress={() => last.set(menuText())}
              />
              <Button
                testID="btn-rename-command"
                size="sm"
                label="Rename command"
                onPress={() => runComponentCommand("rename-tab")}
              />
              <Button
                testID="btn-command-down"
                size="sm"
                label="Command down"
                onPress={() => {
                  presses += 1;
                  hold.set(presses);
                }}
              />
              <Button
                testID="btn-command-up"
                size="sm"
                label="Command up"
                onPress={() => hold.set(0)}
              />
              <Button
                testID="btn-palette"
                size="sm"
                label="Palette"
                onPress={() => paletteOpen.set(!paletteOpen())}
              />
              {["create-agent-codex", "tab-rename", "tab-move-end", "tab-close", "agent-pin"].map(
                (id) => (
                  <Button
                    testID={`pick-${id}`}
                    size="sm"
                    label={id}
                    onPress={() => selectLastPopupMenuItem(id)}
                  />
                ),
              )}
              <Text testID="last" class="text-(--text-caption) text-fg-muted">
                {last()}
              </Text>
            </View>
          )
        }
        <QuestionDialog />
      </View>
    )}
  </Window>
));
