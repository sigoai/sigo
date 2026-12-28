import type { LendingBot, LendTaskView, ProposalView, TaskDetailsView } from "@sigo/bots/contract";
import {
  lendDialogView,
  type CannotLendReason,
  type Lendable,
  type LendDialogInput,
} from "@sigo/commands/lending";
import { useState } from "react";

import {
  Button,
  LendDialog,
  LendProposalCard,
  LentLine,
  LendTaskCard,
  TaskDetailsCard,
  TaskFields,
} from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { BotDock } from "./bot-dock.tsx";

// Lending a terminal to a Bot (boards LendDialog and BotLendCard, decision 0209).

const noop = () => undefined;
const PR: LendingBot = {
  botId: "pr",
  name: "PR acceptance",
  avatar: { seed: 4111, tone: 1 },
  modelReady: true,
};
const NOVA: LendingBot = { ...PR, botId: "nova", name: "Nova", avatar: { seed: 77, tone: 3 } };

const input = {
  terminal: "SIGO-13 wrap-up",
  computer: "MacBook Pro",
  offline: false,
  progress: "ready",
  lendable: {
    reason: null,
    agentName: "Claude Code",
    machineName: "",
    permissionMode: "asks",
    bots: [PR],
    loan: null,
  },
  now: 0,
} satisfies LendDialogInput<LendingBot>;

const { lendable } = input;
const cannot = (
  reason: CannotLendReason,
  more: Partial<Lendable<LendingBot>> = {},
): LendDialogInput<LendingBot> => ({ ...input, lendable: { ...lendable, reason, ...more } });

/** One for each state of the board, by its name there. */
const DIALOGS = {
  confirm: { ...input, lendable },
  severalBots: { ...input, lendable: { ...lendable, bots: [PR, NOVA] } },
  neverAsks: { ...input, lendable: { ...lendable, permissionMode: "doesNotAsk" } },
  mayNotAsk: { ...input, lendable: { ...lendable, permissionMode: "mayActWithoutAsking" } },
  botNotReady: { ...input, lendable: { ...lendable, bots: [{ ...PR, modelReady: false }] } },
  lending: { ...input, lendable, progress: "lending" },
  notConfirmed: { ...input, lendable, progress: "unconfirmed" },
  refused: { ...input, lendable, progress: "refused" },
  offline: { ...input, lendable, offline: true },
  noConversation: cannot("noConversation"),
  conversationUnknown: cannot("conversationUnknown", { agentName: "Codex" }),
  agentTooNew: cannot("agentTooNew"),
  noBotHere: { ...cannot("noBotHere", { bots: [] }), computer: "vps-tokyo" },
  remoteMachine: cannot("remoteMachine", { machineName: "build-box" }),
  alreadyLent: cannot("alreadyLent", {
    loan: { botName: "PR acceptance", since: -120_000, lentOn: "iPhone" },
  }),
} satisfies Record<string, LendDialogInput<LendingBot>>;

function LendDialogGallery() {
  const [shown, setShown] = useState<keyof typeof DIALOGS>("severalBots");
  const [open, setOpen] = useState(true);
  const [chosenBotId, setChosen] = useState("pr");
  return (
    // A modal covers the page, so the page shows one state at a time.
    <GalleryState title="Lend to a Bot" code="LendDialog">
      {(Object.keys(DIALOGS) as (keyof typeof DIALOGS)[]).map((state) => (
        <Button
          key={state}
          onClick={() => {
            setShown(state);
            setOpen(true);
          }}
        >
          {state}
        </Button>
      ))}
      <LendDialog
        open={open}
        view={lendDialogView({ ...DIALOGS[shown], chosenBotId })}
        onClose={() => setOpen(false)}
        onChoose={setChosen}
        onLend={noop}
        onStep={noop}
        withoutSteps={["updateSigo"]}
      />
    </GalleryState>
  );
}

const terminal = (terminalId: string) => ({ coreId: "core", terminalId });
const pick = {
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
} satisfies ProposalView;
/** The same rows before any of them ended. */
const candidates = {
  ...pick,
  rows: pick.rows.map(({ problem: _ended, ...row }) => ({ ...row, off: false })),
} satisfies ProposalView;
const candidatesAway = candidates.rows.map((row) => Object.assign({}, row, { off: true }));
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
};
const waits: LendTaskView = {
  ...draft,
  says: "The agent gets this when it next waits for a message. Until then it goes on with what it does.",
};

const handed: TaskDetailsView = {
  what: "Working",
  version: 1,
  title: draft.title,
  about: draft.about,
  checks: draft.checks,
  says: "The agent at work does not get what you change here. It counts from the next time that an agent starts on this Task.",
  canEdit: true,
  canTell: false,
};
const { says: _says, ...quiet } = handed;

function BotLendCardGallery() {
  const proposal = { onLend: noop, onDismiss: noop, onNewTerminal: noop };
  const task = {
    onSave: async () => "conflict" as const,
    onTakeBack: noop,
    onOpenTerminal: noop,
    onLendAgain: noop,
    onCancelTask: noop,
  };
  const details = {
    botName: "PR acceptance",
    onSave: task.onSave,
    onTell: noop,
    onCancelTask: noop,
    onClose: noop,
  };
  return (
    <div className="flex w-170 max-w-full flex-col gap-5">
      <GalleryState title="Terminals to choose from" code="state=candidates">
        <BotDock>
          <LendProposalCard {...proposal} view={candidates} />
        </BotDock>
      </GalleryState>
      <GalleryState title="One of them ended" code="state=candidateGone">
        <BotDock>
          <LendProposalCard {...proposal} view={pick} />
        </BotDock>
      </GalleryState>
      <GalleryState title="Their computer is offline" code="state=candidatesOffline">
        <BotDock>
          <LendProposalCard
            {...proposal}
            view={{
              ...candidates,
              rows: candidatesAway,
              offline: "You can lend a terminal when MacBook Pro is back.",
            }}
          />
        </BotDock>
      </GalleryState>
      <GalleryState title="Nothing can be lent" code="state=candidatesNone">
        <BotDock>
          <LendProposalCard
            {...proposal}
            view={{
              kind: "none",
              title: "No terminal here can be lent",
              about:
                "No agent that can be lent is at work on MacBook Pro. Start one and lend it, or tell PR acceptance what to do and it starts one itself.",
            }}
          />
        </BotDock>
      </GalleryState>
      <GalleryState title="Lent" code="state=lent">
        <LentLine title="SIGO-13 wrap-up" note="2m" />
      </GalleryState>
      <GalleryState title="Lent on another device" code="state=lentElsewhere">
        <LentLine title="SIGO-13 wrap-up" note={"on iPhone \u00b7 2m"} />
      </GalleryState>
      <GalleryState title="The Bot reads the conversation" code="state=reading">
        <LendTaskCard
          {...task}
          view={{
            ...draft,
            phase: "reading",
            time: "just now",
            says: "PR acceptance already answers this agent.",
          }}
        />
      </GalleryState>
      <GalleryState title="The Task it wrote" code="state=draft">
        <LendTaskCard {...task} view={waits} />
      </GalleryState>
      <GalleryState title="Your words are in the field" code="state=draftWaits">
        <LendTaskCard
          {...task}
          view={{
            ...draft,
            time: "4m",
            says: "Your text is in the message field of the terminal. The agent gets this Task after you send or clear it.",
          }}
        />
      </GalleryState>
      <GalleryState title="The agent has it" code="state=given">
        <LendTaskCard
          {...task}
          view={{ ...draft, time: "9m", says: "The agent got this 2 minutes ago." }}
        />
      </GalleryState>
      <GalleryState title="Taken back" code="state=takenBack">
        <LendTaskCard
          {...task}
          view={{
            ...draft,
            phase: "ended",
            time: "9m",
            says: "You took the terminal back. Its agent goes on, and nobody works on this Task now.",
          }}
        />
      </GalleryState>
      <GalleryState title="The agent ended" code="state=lost">
        <LendTaskCard
          {...task}
          view={{
            ...draft,
            phase: "ended",
            time: "9m",
            says: "The agent in this terminal has ended, so nobody works on this Task now. Lend it a terminal again, or cancel it.",
          }}
        />
      </GalleryState>
      <GalleryState title="Computer offline" code="state=taskOffline">
        <LendTaskCard
          {...task}
          view={{
            ...draft,
            time: "9m",
            offline: "You can change this or take the terminal back when MacBook Pro is back.",
          }}
        />
      </GalleryState>
      <GalleryState title="A Task that an agent works on" code="state=handed">
        <TaskDetailsCard {...details} view={handed} onShowInChat={noop} />
      </GalleryState>
      <GalleryState title="Its words as fields">
        <TaskFields view={handed} onSave={async () => "conflict"} onDone={noop} />
      </GalleryState>
      <GalleryState title="A Task that needs you" code="state=asks">
        <TaskDetailsCard {...details} view={{ ...quiet, what: "Needs you" }} onShowInChat={noop} />
      </GalleryState>
      <GalleryState title="Nobody works on it" code="state=nobody">
        <TaskDetailsCard
          {...details}
          view={{
            ...quiet,
            what: "Nobody working",
            says: "Nobody works on this Task now. Tell PR acceptance what to do next, or cancel it.",
            canTell: true,
          }}
        />
      </GalleryState>
      <GalleryState title="Its computer is offline" code="state=handedOffline">
        <TaskDetailsCard
          {...details}
          view={{
            ...quiet,
            offline: "You can change or cancel this when MacBook Pro is back.",
          }}
          onShowInChat={noop}
        />
      </GalleryState>
    </div>
  );
}

export const lendingEntries = {
  "bot-lend-card": {
    covers: [LendProposalCard, LentLine, LendTaskCard, TaskDetailsCard, TaskFields],
    render: BotLendCardGallery,
  },
  "lend-dialog": { covers: [LendDialog], render: LendDialogGallery },
} satisfies GalleryGroup;
