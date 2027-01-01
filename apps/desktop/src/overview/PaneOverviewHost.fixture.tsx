import { mount, setColorScheme, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { LayoutShellSnapshot, PaneChromeVm, ShortcutsSnapshot } from "sigo-native";
import { SigoShortcuts } from "sigo-native";

import { makeFixtureLayoutSnapshot } from "../shell/fixture-snapshots.ts";
import { runComponentCommand } from "../shortcuts/index.ts";
import { askOnce, Button, QuestionDialog } from "../ui/index.ts";
import { makeOverview } from "./pane-fixtures.ts";
import { PaneOverviewHost } from "./PaneOverviewHost.tsx";

setColorScheme("light");

const overview = signal(makeOverview());
const base = makeFixtureLayoutSnapshot("light", false, true);
const [paneShape] = base.panes;
if (!paneShape) throw new Error("The layout fixture has no pane.");
const chrome = (paneId: string): PaneChromeVm => ({ ...paneShape, paneId, terminalId: paneId });
/** The layout has the panes of the tab in front only. */
const inFrontWith = (focusedPaneId: string): LayoutShellSnapshot => {
  const { panes } = overview();
  const tab = panes.find(({ paneId }) => paneId === focusedPaneId)?.tabId;
  const beside = panes.filter(({ tabId }) => tabId === tab);
  return { ...base, focusedPaneId, panes: beside.map(({ paneId }) => chrome(paneId)) };
};
const layout = signal<LayoutShellSnapshot>(inFrontWith("p5"));
const native = await SigoShortcuts.snapshot();
const shortcuts = signal<ShortcutsSnapshot>(native());
const twice = signal(0);

const focus = (focusedPaneId: string) => layout.set(inFrontWith(focusedPaneId));
const change = (part: Partial<ShortcutsSnapshot>) => shortcuts.set({ ...shortcuts(), ...part });

const STEPS: Readonly<Record<string, () => void>> = {
  twice: () => twice.set(twice() + 1),
  command: () => void runComponentCommand("show-all-panes"),
  "focus-p1": () => focus("p1"),
  "focus-p4": () => focus("p4"),
  "other-space": () => focus("pane-of-another-space"),
  "close-p1": () => {
    overview.set({
      ...overview(),
      panes: overview().panes.filter(({ paneId }) => paneId !== "p1"),
    });
    focus("p2");
  },
  palette: () => change({ palette: { ...shortcuts().palette, open: !shortcuts().palette.open } }),
  settings: () => change({ dialogs: { ...shortcuts().dialogs, settingsOpen: true } }),
  off: () => change({ preferences: { ...shortcuts().preferences, doubleCommand: false } }),
  "ask-twice": () => {
    askOnce({
      title: "End it?",
      description: "Its program stops.",
      action: "End",
      busy: "Ending",
      onConfirm: () => Promise.resolve(),
    });
    // The question covers these buttons, so Command is pressed twice from here.
    setTimeout(() => twice.set(twice() + 1), 50);
  },
};

mount(() => (
  <Window id="main" title="PaneOverviewHost Fixture" defaultSize={{ width: 1440, height: 900 }}>
    {() => (
      <View class="flex-1 bg-surface-ground">
        <PaneOverviewHost
          overview={overview}
          layout={layout}
          shortcuts={shortcuts}
          commandTwice={twice}
        />
        <QuestionDialog />
        {/* Above the overview, so a test can do from outside what the app does. */}
        <View class="absolute bottom-0 left-0 z-50 flex-row">
          {Object.entries(STEPS).map(([name, run]) => (
            <Button testID={`do-${name}`} size="sm" label={name} onPress={run} />
          ))}
          <Text testID="front">{layout().focusedPaneId}</Text>
        </View>
      </View>
    )}
  </Window>
));
