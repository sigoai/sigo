import { mount, setColorScheme, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { InboxEntrySliceVm, SidebarSpaceSliceVm, SidebarSpacesSliceVm } from "sigo-native";

import {
  makeFixtureInboxEntry,
  makeFixtureLayoutSnapshot,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
} from "../shell/fixture-snapshots.ts";
import { makeFixtureBotsSlice } from "./bots-fixture-data.ts";
import { DeskSidebar } from "./DeskSidebar.tsx";

/** 2026-12-23T12:00:00Z */
const NOW = 1_798_027_200_000;
const ago = (minutes: number) => NOW - minutes * 60_000;

const theme = (await Storage.getItem("sigo_fixture_theme")) === "dark" ? "dark" : "light";
setColorScheme(theme);

const PROGRAMS: Readonly<Record<string, string>> = {
  dev: "pnpm",
  slow: "agy",
  review: "codex",
  metrics: "agy",
};

const entry = (terminalId: string, minutes: number, over: Partial<InboxEntrySliceVm>) =>
  makeFixtureInboxEntry({ terminalId, since: ago(minutes), unread: false, ...over });

function makeSpaces(): SidebarSpacesSliceVm {
  const slice = makeFixtureSidebarSpaces();
  const [self] = slice.computers;
  const [first] = self?.spaces ?? [];
  if (!self || !first) return slice;
  const space = (
    spaceId: string,
    terminalIds: readonly string[],
    over: Partial<SidebarSpaceSliceVm> = {},
  ): SidebarSpaceSliceVm => ({
    ...first,
    spaceId,
    displayName: spaceId,
    active: false,
    terminals: terminalIds.map((terminalId) => ({
      coreId: "core",
      terminalId,
      title: terminalId,
      programKey: PROGRAMS[terminalId] ?? "claude",
      isAgent: terminalId !== "dev",
      resting: false,
    })),
    ...over,
  });
  const other = (environmentId: string, name: string, spaces: SidebarSpaceSliceVm[]) => ({
    ...self,
    environmentId,
    name,
    isSelf: false,
    spaces: spaces.map((one) => ({ ...one, environmentId })),
  });
  return {
    ...slice,
    signedIn: true,
    computers: [
      {
        ...self,
        name: "MacBook Pro",
        spaces: [
          space("space-1", ["t1", "slow", "audit", "dev"], {
            displayName: "sigo",
            branch: "feat/sigo-13",
            isDefaultBranch: false,
            active: true,
          }),
          space("edgex-web", ["review"], { behind: 4 }),
          space("fix/safari-pay", ["pay"], {
            branch: "fix/safari-pay",
            isDefaultBranch: false,
            nested: true,
            parentSpaceId: "edgex-web",
          }),
          space("acme-app", ["runner"], { branch: "develop", isDefaultBranch: false }),
        ],
      },
      other("mini", "Mac mini", [space("explainers", [])]),
      other("tokyo", "vps-tokyo", [space("service-api", ["metrics"])]),
      { ...other("studio", "Studio", [space("media", [])]), online: false, status: "offline" },
    ],
  };
}

const spaces = signal(makeSpaces());
const inbox = signal({
  ...makeFixtureSidebarInbox(),
  entries: [
    entry("t1", 12, { title: "SIGO-13 wrap-up" }),
    entry("slow", 4, { title: "Computer slowdown check", agent: "agy" }),
    entry("audit", 60, { title: "Audit terminal shortcuts", state: "Done", unread: true }),
    entry("review", 6, { title: "Review MR 769", agent: "codex", state: "In progress" }),
    entry("e2e", 5, {
      title: "Run e2e regression",
      agent: "codex",
      state: "In progress",
      parentCoreId: "core",
      parentTerminalId: "review",
    }),
    entry("pay", 30, { title: "Pay sheet on Safari", state: "Idle" }),
    entry("runner", 60, { title: "Check GitHub Runner", state: "In progress", snoozed: true }),
    entry("metrics", 23, {
      title: "Metrics API",
      agent: "agy",
      state: "In progress",
      environmentId: "tokyo",
    }),
    entry("bot:bot-iris:1", 9, {
      title: "Add an index to the orders table",
      coreId: "bot:bot-iris",
      spaceName: "Iris",
    }),
    entry("bot:bot-sentry:2", 2, {
      title: "Checkout error 8F21",
      coreId: "bot:bot-sentry",
      spaceName: "Sentry on-call",
      state: "In progress",
    }),
  ],
});
const bots = signal(makeFixtureBotsSlice("populated", "solo", true, false, false));
const layout = signal(makeFixtureLayoutSnapshot(theme, false, false, true));
const waiting = signal(false);
const lastAction = signal("");

function DeskSidebarFixture() {
  const log =
    (name: string) =>
    (...args: readonly unknown[]) =>
      lastAction.set([name, ...args.filter((arg) => typeof arg !== "function")].join(" "));
  return (
    <View class="flex-1 px-2.5 pt-4 pb-2.5 flex-col bg-surface-ground">
      <DeskSidebar
        spaces={spaces}
        inbox={inbox}
        bots={bots}
        layout={layout}
        stageMode={() => "workbench"}
        deviceWaiting={waiting}
        nowMs={NOW}
        onOpenNewTerminal={log("newTerminal")}
        skipNativePopup
        actions={{
          openAgent: (coreId, terminalId) => {
            log("openAgent")(coreId, terminalId);
            layout.set({
              ...layout(),
              panes: layout().panes.map((pane) => Object.assign({}, pane, { terminalId })),
            });
          },
          openSpace: log("openSpace"),
          createSpace: log("createSpace"),
          openPage: log("openPage"),
          openSettings: log("openSettings"),
          renameSpace: log("renameSpace"),
        }}
      />
      <View
        testID="fixture-device"
        accessible
        accessibilityLabel={`Last action: ${lastAction()}`}
        class="absolute top-0 left-0 w-2 h-2"
        onPress={() => waiting.set(!waiting())}
      />
    </View>
  );
}

mount(() => (
  <Window id="fixture" title="Sidebar" defaultSize={{ width: 264, height: 900 }}>
    <DeskSidebarFixture />
  </Window>
));
