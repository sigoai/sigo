import { mount, setColorScheme, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ComputerFoldVm, SidebarSpaceSliceVm, SidebarSpacesSliceVm } from "sigo-native";

import {
  makeFixtureInboxEntry,
  makeFixtureLayoutSnapshot,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
} from "../shell/fixture-snapshots.ts";
import { QuestionDialog } from "../ui/index.ts";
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

const entry = (
  terminalId: string,
  minutes: number,
  over: Parameters<typeof makeFixtureInboxEntry>[0],
) => makeFixtureInboxEntry({ terminalId, since: ago(minutes), unread: false, ...over });

// A target reads as `computer:core:id`.
const say = (arg: unknown) =>
  typeof arg === "object" && arg !== null
    ? ["environmentId", "coreId", "botId", "spaceId", "terminalId", "taskId"]
        .flatMap((key) => {
          const part: unknown = Reflect.get(arg, key);
          return typeof part === "string" ? [part] : [];
        })
        .join(":")
    : String(arg);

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
    terminals: terminalIds.map((terminalId) => ({
      coreId: "core",
      terminalId,
      title: terminalId,
      givenName: null,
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
        // As macOS reports it. The row says `This computer`.
        name: "alexs-MacBook-Pro.local",
        remoteMachines: [
          {
            environmentId: self.environmentId,
            id: "build-box",
            name: "build-box",
            state: "offline",
            why: "ssh could not reach it",
            sinceMs: ago(2),
            host: null,
            online: false,
            freshness: "fresh",
            terminalCount: 0,
            spaceCount: 0,
          },
        ],
        spaces: [
          space("space-1", ["t1", "slow", "audit", "dev"], {
            displayName: "sigo",
            branch: "feat/sigo-13",
            worktree: { ...first.worktree, isDefaultBranch: false },
          }),
          space("edgex-web", ["review"], { behind: 4 }),
          space("fix/safari-pay", ["pay"], {
            branch: "fix/safari-pay",
            worktree: { ...first.worktree, isDefaultBranch: false, nested: true },
            parentSpaceId: "edgex-web",
          }),
          space("acme-app", ["runner"], {
            branch: "develop",
            worktree: { ...first.worktree, isDefaultBranch: false },
          }),
        ],
      },
      other("mini", "Mac mini", [space("explainers", [])]),
      other("tokyo", "vps-tokyo", [space("service-api", ["metrics"])]),
      { ...other("studio", "Studio", [space("media", [])]), online: false, status: "offline" },
    ],
  };
}

const spaces = signal(makeSpaces());
const question = (botId: string, taskId: string) =>
  ({ kind: "botConversation", environmentId: "env-local", botId, taskId }) as const;
const inbox = signal(
  makeFixtureSidebarInbox({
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
      // No tab shows these two, so they are left over.
      entry("left-1", 300, { title: "SIGO-19 mobile forms", state: "Idle" }),
      entry("left-2", 3000, { title: "SIGO-20 mobile overlays", state: "Done" }),
      entry("", 9, {
        title: "Add an index to the orders table",
        target: question("bot-iris", "1"),
        spaceName: "Iris",
      }),
      entry("", 2, {
        title: "Checkout error 8F21",
        target: question("bot-sentry", "2"),
        spaceName: "Sentry on-call",
        state: "In progress",
      }),
    ],
  }),
);
const folds = signal<readonly ComputerFoldVm[]>([]);
const bots = signal(makeFixtureBotsSlice("populated", "solo", true, false, false));
const layout = signal(makeFixtureLayoutSnapshot(theme, false, true));
const waiting = signal(false);
const lastAction = signal("");
const actionCount = signal(0);
let failsOnce = true;
let finishReconnect: () => void = () => undefined;

function DeskSidebarFixture() {
  const log =
    (name: string) =>
    (...args: readonly unknown[]) => {
      actionCount.update((count) => count + 1);
      lastAction.set([name, ...args.filter((arg) => typeof arg !== "function").map(say)].join(" "));
    };
  return (
    <View class="flex-1 px-2.5 pt-4 pb-2.5 flex-col bg-surface-ground">
      <DeskSidebar
        spaces={spaces}
        computerFolds={folds}
        inbox={inbox}
        bots={bots}
        layout={layout}
        stageMode={() => "workbench"}
        deviceWaiting={waiting}
        nowMs={NOW}
        onOpenNewTerminal={log("newTerminal")}
        actions={{
          openTarget: (target) => {
            log("openTarget")(target);
            if (target.kind !== "terminal") return;
            const { environmentId, coreId, terminalId } = target;
            layout.set({
              ...layout(),
              environmentId,
              coreId,
              panes: layout().panes.map((pane) => Object.assign({}, pane, { terminalId })),
            });
          },
          setComputerOpen: (environmentId, open) =>
            folds.set([
              ...folds().filter((fold) => fold.environmentId !== environmentId),
              { environmentId, open },
            ]),
          openSpace: (space, next) => {
            log("openSpace")(space);
            if (!next) return;
            const opened = lastAction();
            next();
            lastAction.set(`${opened}, ${lastAction()}`);
          },
          createSpace: log("createSpace"),
          openPage: log("openPage"),
          openSettings: log("openSettings"),
          signOut: log("signOut"),
          renameSpace: log("renameSpace"),
          renameAgent: log("renameAgent"),
          closeSpace: log("closeSpace"),
          markAgent: log("markAgent"),
          deleteAgents: async (agents) => {
            log("deleteAgents")(...agents);
            // The first try fails, so the question says so and stays.
            if (failsOnce) {
              failsOnce = false;
              throw new Error("1 of 2 still run. Check the computer and try again.");
            }
          },
          reconnectMachine: async (_, machineId) => {
            log("reconnectMachine")(machineId);
            await new Promise<void>((done) => {
              finishReconnect = done;
            });
          },
          removeMachine: async (_, machineId) => log("removeMachine")(machineId),
          worktreeState: async () => ({
            path: "/repo/pay",
            branch: "fix/safari-pay",
            changedFiles: 3,
            removable: true,
            reason: "",
          }),
          removeWorktree: async (space, discard) => log("removeWorktree")(space, discard),
        }}
      />
      <View
        testID="fixture-device"
        accessible
        accessibilityLabel={`Last action: ${lastAction()}`}
        accessibilityDescription={`${actionCount()} actions`}
        class="absolute top-0 left-0 w-2 h-2"
        onPress={() => {
          waiting.set(!waiting());
          finishReconnect();
        }}
      />
      <View
        testID="fixture-mention"
        accessible
        class="absolute top-0 left-2 w-2 h-2"
        onPress={() => bots.set({ ...bots(), mentionWaiting: !bots().mentionWaiting })}
      />
      <View
        testID="fixture-workspaces-unread"
        accessible
        class="absolute top-0 left-4 w-2 h-2"
        onPress={() => bots.set(makeFixtureBotsSlice("populated", "unread", false, false, false))}
      />
      <View
        testID="fixture-workspaces-none"
        accessible
        class="absolute top-0 left-6 w-2 h-2"
        onPress={() => bots.set(makeFixtureBotsSlice("populated", "off", false, false, false))}
      />
      <QuestionDialog />
    </View>
  );
}

mount(() => (
  <Window id="fixture" title="Sidebar" defaultSize={{ width: 264, height: 900 }}>
    <DeskSidebarFixture />
  </Window>
));
