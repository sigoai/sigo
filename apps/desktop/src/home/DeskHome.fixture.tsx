import { mount, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import type {
  InboxEntrySliceVm,
  ComputerGroupSliceVm,
  OperationApprovalSliceVm,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
} from "sigo-native";

import { DesktopShell } from "../DesktopShell.tsx";
import { DECISION_NOT_CONFIRMED } from "../inbox/index.ts";
import {
  makeFixtureComputerSnapshot,
  makeFixtureInboxEntry,
  makeFixtureLayoutSnapshot,
  makeFixtureQuestion,
  makeFixtureShellSnapshot,
  makeFixtureSidebarInbox,
  makeFixtureSidebarSpaces,
  makeFixtureWebSurface,
  makeFixtureWindowChrome,
} from "../shell/fixture-snapshots.ts";
import { runComponentCommand } from "../shortcuts/index.ts";
import { makeFixtureBotsSlice } from "../sidebar/bots-fixture-data.ts";
import type { HomeSendResult } from "./home-store.ts";

/**
 * Screenshot and interaction fixture for Home (`docs/design/DeskHome.dc.html`, decisions 0169,
 * 0173 and 0174). An answer that starts with `Fail` cannot be sent. States that are not on the
 * board are for tests: `approval*` has nothing but a request, `guardrailLost` loses the decision and
 * `guardrailSlow` never gets a reply.
 */
export const FIXTURE_BOARD = "DeskHome";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 1440, height: 900 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { state: "needsYou" },
  { state: "longOptions" },
  { state: "guardrail" },
  { state: "writing" },
  { state: "terminalOnly" },
  { state: "result" },
  { state: "calm" },
  { state: "offline" },
  { state: "firstUse" },
] as const;

const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;

async function stored(key: string): Promise<string | null> {
  // Tests open the fixture with nothing stored.
  return Storage.getItem(key).catch(() => null);
}

async function readState(): Promise<string> {
  const raw = await stored("sigo_fixture_state");
  const parsed: unknown = raw ? JSON.parse(raw) : null;
  return typeof parsed === "object" && parsed !== null && "state" in parsed
    ? String(parsed.state)
    : "needsYou";
}

const state = await readState();
const theme = (await stored("sigo_fixture_theme")) === "light" ? "light" : "dark";

const WRAP_UP = {
  terminalId: "wrap-up",
  title: "SIGO-13 wrap-up",
  message:
    "All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.",
  since: minutesAgo(12),
};
const SLOWDOWN = makeFixtureInboxEntry({
  terminalId: "slowdown",
  title: "Computer slowdown check",
  agent: "antigravity",
  message: "Reading powermetrics needs sudo.",
  since: minutesAgo(4),
});
const IRIS = makeFixtureInboxEntry({
  computerName: "Cloud computer",
  spaceName: "",
  target: { kind: "botTask", environmentId: "cloud", botId: "bot-iris", taskId: "task-iris" },
  botAvatar: { seed: 1, tone: 1 },
  title: "Iris",
  agent: "",
  message: "Fix only Safari this time, or both?",
  since: minutesAgo(9),
});
const RESULT = makeFixtureInboxEntry({
  terminalId: "shortcuts",
  title: "Audit terminal shortcuts",
  group: "Done",
  state: "Done",
  message: "Two wrong shortcuts are fixed",
  since: minutesAgo(60),
});
const working = (over: Parameters<typeof makeFixtureInboxEntry>[0]) =>
  makeFixtureInboxEntry({ group: "In progress", state: "In progress", unread: false, ...over });
const RUNS = [
  working({
    terminalId: "review",
    title: "Review MR 769",
    agent: "codex",
    message: "Reading src/routes/orders.ts",
  }),
  working({
    target: { kind: "botTask", environmentId: "mini", botId: "bot-sentry", taskId: "task-sentry" },
    botAvatar: { seed: 3, tone: 3 },
    title: "Sentry on-call",
    agent: "",
    message: "Tracing checkout error 8F21",
  }),
  working({
    environmentId: "tokyo",
    terminalId: "metrics",
    title: "Metrics API",
    agent: "antigravity",
    message: "cargo test --package api",
  }),
];
const GUARDRAIL: OperationApprovalSliceVm = {
  id: "op-1",
  origin: "local",
  agent: "claude",
  environmentId: "local",
  computerName: "MacBook Pro",
  computerOffline: false,
  coreId: "core",
  terminalId: "orders",
  action: "Add an index to the orders table",
  target: "cloud-1",
  createdAt: minutesAgo(20),
  expiresAt: Date.now() + 600_000,
  state: "pending",
  decidedBy: null,
  explainer: null,
};

const isAlone = state.startsWith("approval");

function approvalsOf(): OperationApprovalSliceVm[] {
  if (state === "approvalOffline") {
    return [{ ...GUARDRAIL, computerName: "Mac mini", computerOffline: true }];
  }
  return isAlone || state.startsWith("guardrail") ? [GUARDRAIL] : [];
}

function makeInbox(): SidebarInboxSliceVm {
  const question = makeFixtureQuestion(
    "Mark the Android items as unverified and move on to done?",
    state === "longOptions"
      ? ["Mark as unverified, advance to done", "Wait for me to finish testing on Android"]
      : ["Mark as unverified", "Fail to send"],
    WRAP_UP,
  );
  const asks: Readonly<Record<string, readonly InboxEntrySliceVm[]>> = {
    terminalOnly: [{ ...SLOWDOWN, since: minutesAgo(30) }, question, IRIS],
    result: [RESULT],
    calm: [],
    firstUse: [],
    approvalAlone: [],
    approvalFallback: [],
    approvalOffline: [],
  };
  const slice = makeFixtureSidebarInbox({
    entries: [
      ...(asks[state] ?? [question, IRIS, SLOWDOWN]),
      ...(state === "firstUse" || isAlone ? [] : RUNS),
    ],
    approvals: approvalsOf(),
  });
  // No agent has reported: the Host lists plain terminals instead.
  return state === "approvalFallback"
    ? {
        ...slice,
        hasFallback: true,
        fallback: [
          {
            environmentId: "local",
            computerName: "MacBook Pro",
            computerOffline: false,
            coreId: "core",
            terminalId: "orders",
            title: "zsh",
          },
        ],
      }
    : slice;
}

function makeSpaces(): SidebarSpacesSliceVm {
  const base = makeFixtureSidebarSpaces();
  const computer = (
    environmentId: string,
    name: string,
    spaces: readonly string[],
    over: Partial<ComputerGroupSliceVm> = {},
  ): ComputerGroupSliceVm[] =>
    base.computers.map((self) => ({
      ...self,
      environmentId,
      name,
      spaces: spaces.flatMap((displayName, index) =>
        self.spaces.map((space) => ({
          ...space,
          environmentId,
          spaceId: environmentId === "local" && index === 0 ? "space-1" : displayName,
          displayName,
        })),
      ),
      ...over,
    }));
  if (state === "firstUse") {
    return { ...base, computers: computer("local", "MacBook Pro", ["sigo"]) };
  }
  const offline = state === "offline";
  return {
    ...base,
    signedIn: true,
    computers: [
      ...computer("local", "MacBook Pro", ["sigo", "edgex-web", "acme-app"]),
      ...computer("mini", "Mac mini", ["explainers", "media"], { isSelf: false }),
      ...computer("tokyo", "vps-tokyo", ["service-api", "relay"], {
        isSelf: false,
        ...(offline && {
          online: false,
          serviceOnline: false,
          status: "offline",
          freshness: "stale",
          lastSeenAtMs: minutesAgo(12),
        }),
      }),
    ],
  };
}

const inbox = signal(makeInbox());
const spaces = signal(makeSpaces());
const bots = signal(
  makeFixtureBotsSlice(
    state === "firstUse" ? "signedOut" : "populated",
    "off",
    false,
    false,
    false,
  ),
);
const chrome = signal(makeFixtureWindowChrome(theme));
const shell = signal(makeFixtureShellSnapshot(true));
const layout = signal(makeFixtureLayoutSnapshot(theme, false, state !== "firstUse"));
const computer = signal(makeFixtureComputerSnapshot("connected"));
// On first use nobody chose Home: it stands in for the panes while there is no Space.
const web = signal({
  ...makeFixtureWebSurface(theme),
  presentation: { kind: state === "firstUse" ? ("workbench" as const) : ("home" as const) },
});

/** What Home asked the native side to do, for the tests. */
const log: string[] = [];
const record = (line: string) => {
  log.push(line);
  void Storage.setItem("home_log", log.join("\n"));
};

mount(() => (
  <Window
    id={FIXTURE_WINDOW_ID}
    title="Sigo"
    titleBar={{ style: "hidden", height: 60, controlsOffset: { x: 18, y: 23 } }}
    defaultSize={FIXTURE_SIZE}
  >
    {() => (
      <DesktopShell
        snapshot={shell}
        windowChrome={chrome}
        sidebarSpaces={spaces}
        sidebarInbox={inbox}
        sidebarBots={bots}
        layout={layout}
        computerSnapshot={computer}
        webSurface={web}
        homeActions={{
          send: (card, answer) => {
            record(`send ${card.name}: ${answer.label}`);
            if (state === "guardrailSlow") return new Promise<HomeSendResult>(() => {});
            if (state === "guardrailLost") {
              return Promise.resolve({ status: "problem", text: DECISION_NOT_CONFIRMED });
            }
            return Promise.resolve(
              answer.label.startsWith("Fail")
                ? { status: "problem", text: "Not sent. The terminal did not reply." }
                : { status: "sent" },
            );
          },
          start: ({ agent, space, elsewhere, text }) => {
            record(
              `start ${agent.label} in ${space.spaceId}${elsewhere ? " elsewhere" : ""}: ${text}`,
            );
            return Promise.resolve();
          },
          open: (source) => record(`open ${source.kind}`),
          openTarget: (target) => record(`open ${target.kind}`),
          availability: () =>
            Promise.resolve({
              claude: "available",
              codex: "available",
              opencode: "missing",
              antigravity: "available",
            }),
        }}
      />
    )}
  </Window>
));

// As `⌘N` does: the message field has the keyboard while things wait.
if (state === "writing") runComponentCommand("home");
