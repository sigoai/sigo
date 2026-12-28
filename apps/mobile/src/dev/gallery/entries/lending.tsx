// Lending a terminal to a Bot (boards LendDialog and BotLendCard, decision 0209).
import type { LendingBot, LendTaskView, ProposalView, TaskDetailsView } from "@sigo/bots/contract";
import {
  lendDialogView,
  type CannotLendReason,
  type Lendable,
  type LendDialogInput,
} from "@sigo/commands/lending";
import { View } from "react-native";

import { LendProposalCard, LendSheet, LendTaskCard, TaskDetailsCard } from "../../../ui/index.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const PR: LendingBot = {
  botId: "pr",
  name: "PR acceptance",
  avatar: { seed: 4111, tone: 1 },
  modelReady: true,
};
const NOVA: LendingBot = { ...PR, botId: "nova", name: "Nova", avatar: { seed: 77, tone: 3 } };

const LENDABLE: Lendable<LendingBot> = {
  reason: null,
  agentName: "Claude Code",
  machineName: "",
  permissionMode: "doesNotAsk",
  bots: [PR, NOVA],
  loan: null,
};

const input: LendDialogInput<LendingBot> = {
  terminal: "SIGO-13 wrap-up",
  computer: "MacBook Pro",
  offline: false,
  progress: "ready",
  lendable: LENDABLE,
  now: 0,
};

const terminal = (terminalId: string) => ({ coreId: "core", terminalId });
const pick: ProposalView = {
  kind: "pick",
  title: "Which terminal should PR acceptance look after?",
  about:
    "PR acceptance answers that agent for you. The agent keeps your access; Sigo does not sandbox it.",
  rows: [
    {
      key: "1",
      terminal: terminal("1"),
      title: "SIGO-13 wrap-up",
      agent: "claude-code",
      place: "sigo \u00b7 Needs you",
      off: false,
    },
    {
      key: "2",
      terminal: terminal("2"),
      title: "Review MR 769",
      agent: "codex",
      place: "edgex-web \u00b7 Working",
      note: "Does not ask before it acts, so guardrails will not see what it does.",
      off: false,
    },
    {
      key: "3",
      terminal: terminal("3"),
      title: "Audit terminal shortcuts",
      agent: "claude-code",
      place: "sigo \u00b7 Done",
      problem: "Not lent. This terminal has ended.",
      off: true,
    },
  ],
  others:
    "Metrics API cannot be lent here. It is on vps-tokyo, and PR acceptance looks after terminals on MacBook Pro only.",
};
const draft: LendTaskView = {
  what: "Task for SIGO-13 wrap-up",
  time: "1m",
  phase: "written",
  version: 1,
  title: "Finish the mobile sub-tickets of SIGO-13",
  about: "Check the four merged sub-tickets and write down what was not tested.",
  checks: [
    "SIGO-19 to SIGO-22 are merged",
    "pnpm check passes",
    "The Android items are marked as unverified",
  ],
  says: "The agent gets this when it next waits for a message. Until then it goes on with what it does.",
};

function renderSheet(over: Partial<LendDialogInput<LendingBot>>) {
  return (
    <View className="bg-surface-modal">
      <LendSheet
        view={lendDialogView({ ...input, ...over })}
        onChoose={noop}
        onLend={noop}
        onStep={noop}
      />
    </View>
  );
}

const renderProposal = (view: ProposalView) => (
  <LendProposalCard view={view} onLend={noop} onDismiss={noop} onNewTerminal={noop} />
);

const renderTask = (over: Partial<LendTaskView>) => (
  <LendTaskCard
    view={{ ...draft, ...over }}
    onSave={async () => "conflict"}
    onTakeBack={noop}
    onOpenTerminal={noop}
    onLendAgain={noop}
    onCancelTask={noop}
  />
);

const refused = (reason: CannotLendReason) => renderSheet({ lendable: { ...LENDABLE, reason } });

const renderDetails = (change: Partial<TaskDetailsView>) => (
  <View className="p-4">
    <TaskDetailsCard
      view={{
        what: "Working",
        version: 1,
        title: "Finish the mobile sub-tickets of SIGO-13",
        about: "Check the four merged sub-tickets and write down what was not tested.",
        checks: ["pnpm check passes"],
        ...(change.offline === undefined && {
          says: "The agent at work does not get what you change here. It counts from the next time that an agent starts on this Task.",
        }),
        canEdit: true,
        canTell: false,
        ...change,
      }}
      botName="PR acceptance"
      onSave={async () => "conflict"}
      onTell={noop}
      onCancelTask={noop}
      onShowInChat={noop}
      onClose={noop}
    />
  </View>
);

export const lendingGalleryEntries: readonly GalleryEntry[] = [
  {
    component: "LendSheet",
    states: [
      { label: "state=neverAsks", render: () => renderSheet({}) },
      {
        label: "state=checking",
        render: () => renderSheet({ progress: "checking", lendable: undefined }),
      },
      { label: "state=unconfirmed", render: () => renderSheet({ progress: "unconfirmed" }) },
      { label: "state=refused", render: () => renderSheet({ progress: "refused" }) },
      { label: "state=offline", render: () => renderSheet({ offline: true }) },
      { label: "state=noConversation", render: () => refused("noConversation") },
      { label: "state=noBot", render: () => refused("noBotHere") },
    ],
  },
  {
    component: "LendProposalCard",
    states: [
      { label: "state=candidateGone", render: () => renderProposal(pick) },
      {
        label: "state=candidatesNone",
        render: () =>
          renderProposal({
            kind: "none",
            title: "No terminal here can be lent",
            about: "Start an agent and lend it.",
          }),
      },
      {
        label: "state=lentElsewhere",
        render: () =>
          renderProposal({
            kind: "settled",
            title: "SIGO-13 wrap-up",
            note: "on iPhone \u00b7 2m",
          }),
      },
    ],
  },
  {
    component: "LendTaskCard",
    states: [
      { label: "state=reading", render: () => renderTask({ phase: "reading", time: "just now" }) },
      { label: "state=draft", render: () => renderTask({}) },
      {
        label: "state=takenBack",
        render: () =>
          renderTask({
            phase: "ended",
            says: "You took the terminal back. The agent is still working on this Task.",
          }),
      },
      {
        label: "state=lost",
        render: () =>
          renderTask({
            phase: "ended",
            says: "The agent in this terminal has ended, so nobody works on this Task now. Lend it a terminal again, or cancel it.",
          }),
      },
      {
        label: "state=taskOffline",
        render: () =>
          renderTask({
            offline: "You can change this or take the terminal back when MacBook Pro is back.",
          }),
      },
    ],
  },
  {
    component: "TaskDetailsCard",
    states: [
      { label: "state=handed", render: () => renderDetails({}) },
      {
        label: "state=nobody",
        render: () =>
          renderDetails({
            what: "Nobody working",
            says: "Nobody works on this Task now. Tell PR acceptance what to do next, or cancel it.",
            canTell: true,
          }),
      },
      {
        label: "state=handedOffline",
        render: () =>
          renderDetails({ offline: "You can change or cancel this when MacBook Pro is back." }),
      },
    ],
  },
];
