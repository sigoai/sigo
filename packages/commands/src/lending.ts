// What `Lend to a Bot…` says on every client (design decision 0209, board LendDialog). The computer
// says whether a terminal can be lent; this turns it into the words and the next step.

export const CANNOT_LEND_REASONS = [
  "noConversation",
  "conversationUnknown",
  "agentTooNew",
  "remoteMachine",
  "noBotHere",
  "alreadyLent",
  "startedByBot",
  "noAgent",
  /** A reason of a newer computer. */
  "other",
] as const;
export type CannotLendReason = (typeof CANNOT_LEND_REASONS)[number];

/** How much an agent does without asking anyone, as its own conversation says. */
export type AgentPermissionMode = "asks" | "mayActWithoutAsking" | "doesNotAsk" | "unknown";

export interface LendableBot {
  readonly botId: string;
  readonly name: string;
  /** Without a working model, every question of the agent goes to the person. */
  readonly modelReady: boolean;
}

/** What the computer says about a terminal. */
export interface Lendable<Bot extends LendableBot = LendableBot> {
  /** `null` when it can be lent. */
  readonly reason: CannotLendReason | null;
  readonly agentName: string;
  /** The Remote machine that the terminal is on, or empty. */
  readonly machineName: string;
  readonly permissionMode: AgentPermissionMode;
  /** The Bot that a terminal was lent to last comes first. */
  readonly bots: readonly Bot[];
  readonly loan: {
    readonly botName: string;
    readonly since: number;
    readonly lentOn: string;
  } | null;
}

export type LendStep = "openTerminal" | "newTerminal" | "updateSigo" | "newBot" | "takeBack";

export type LendDialogView<Bot extends LendableBot = LendableBot> =
  | {
      readonly kind: "lend";
      readonly title: string;
      /** Unset while the computer cannot say which Bot it is. */
      readonly text?: string;
      /** More than one: the person chooses. */
      readonly bots: readonly Bot[];
      readonly chosen?: Bot;
      /** What the person has to know first. It is no error and does not stop them. */
      readonly notes: readonly string[];
      readonly problem?: string;
      readonly button: { readonly label: string; readonly off: boolean };
    }
  | {
      readonly kind: "cannot";
      readonly title: string;
      readonly text: string;
      readonly next?: { readonly step: LendStep; readonly label: string };
    };

export type LendProgress =
  /** The computer is being asked about the terminal. */
  | "checking"
  | "ready"
  | "lending"
  /** The computer did not answer, so nobody knows. Sending the same click again is safe. */
  | "unconfirmed"
  /** The computer said no to the last click, and gives no reason why the terminal cannot be lent now. */
  | "refused";

export interface LendDialogInput<Bot extends LendableBot> {
  readonly terminal: string;
  readonly computer: string;
  readonly offline: boolean;
  readonly progress: LendProgress;
  readonly lendable?: Lendable<Bot> | undefined;
  readonly chosenBotId?: string | undefined;
  readonly now: number;
}

/** The one sentence about access that every loan shows (ADR-0104). */
export function lendingSentence(botName: string, agent = "this agent"): string {
  return `${botName} answers ${agent} for you. The agent keeps your access; Sigo does not sandbox it.`;
}

const MODE_NOTES: Readonly<Record<AgentPermissionMode, string | undefined>> = {
  asks: undefined,
  doesNotAsk: "This agent does not ask before it acts, so guardrails will not see what it does.",
  mayActWithoutAsking: "This agent may act without asking. Guardrails see only what it asks.",
  // Not known is never the same as safe.
  unknown: "This agent may act without asking. Guardrails see only what it asks.",
};

/** The same, for one row of a card that lists several terminals. */
export function candidateNote(mode: AgentPermissionMode): string | undefined {
  if (mode === "asks") return undefined;
  return mode === "doesNotAsk"
    ? "Does not ask before it acts, so guardrails will not see what it does."
    : "May act without asking. Guardrails see only what it asks.";
}

/** Such as `2 minutes`. */
export function lentFor(since: number, now: number): string {
  const minutes = Math.floor((now - since) / 60_000);
  if (minutes < 1) return "less than a minute";
  const [count, unit] =
    minutes < 60
      ? [minutes, "minute"]
      : minutes < 48 * 60
        ? [Math.floor(minutes / 60), "hour"]
        : [Math.floor(minutes / (24 * 60)), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

export function lendDialogView<Bot extends LendableBot>(
  input: LendDialogInput<Bot>,
): LendDialogView<Bot> {
  const { terminal, computer, offline, progress, lendable, chosenBotId, now } = input;
  if (lendable?.reason && !offline) return cannotLend(lendable.reason, lendable, computer, now);
  const bots = lendable?.bots ?? [];
  const chosen = bots.find(({ botId }) => botId === chosenBotId) ?? bots[0];
  const mode = lendable && MODE_NOTES[lendable.permissionMode];
  const notes = chosen
    ? [
        ...(mode ? [mode] : []),
        ...(chosen.modelReady
          ? []
          : [
              `${chosen.name} has no working model right now, so everything this agent asks still comes to you.`,
            ]),
      ]
    : [];
  const problem = offline
    ? `Computer offline. You can lend this terminal when ${computer} is back.`
    : progress === "unconfirmed"
      ? `${computer} did not confirm it. Check the connection and try again.`
      : progress === "refused"
        ? "Not lent. Look at the terminal and try again."
        : undefined;
  const label = progress === "lending" ? "Lending…" : problem && !offline ? "Try again" : "Lend";
  return {
    kind: "lend",
    title: `Lend ${terminal}?`,
    ...(chosen
      ? { text: lendingSentence(chosen.name), chosen }
      : progress === "checking" && !offline && { text: `Asking ${computer} about this terminal…` }),
    bots,
    notes,
    ...(problem && { problem }),
    button: { label, off: offline || progress === "lending" || progress === "checking" },
  };
}

function cannotLend(
  reason: CannotLendReason,
  { agentName, loan, machineName }: Lendable,
  computer: string,
  now: number,
): Extract<LendDialogView, { kind: "cannot" }> {
  const cannot = "This terminal cannot be lent";
  const agent = agentName || "this agent";
  switch (reason) {
    case "noConversation":
      return {
        kind: "cannot",
        title: "Nothing to look after yet",
        text: "This agent has not been told what to do. Write to it first, then lend its terminal.",
        next: { step: "openTerminal", label: "Open terminal" },
      };
    case "conversationUnknown":
      return {
        kind: "cannot",
        title: cannot,
        text: agentName
          ? `Sigo cannot tell which conversation is open here, because ${agent} was not started from Sigo. Start ${agent} in a new terminal and resume the conversation there.`
          : "Sigo cannot read the conversations of this agent. Start Claude Code, Codex or Antigravity in a new terminal to lend it.",
        next: { step: "newTerminal", label: "New terminal…" },
      };
    case "agentTooNew":
      return {
        kind: "cannot",
        title: "This terminal cannot be lent yet",
        text: `Sigo cannot read this version of ${agent}. Update Sigo on ${computer}, then lend it.`,
        next: { step: "updateSigo", label: "Update Sigo" },
      };
    case "remoteMachine":
      return {
        kind: "cannot",
        title: cannot,
        text: `It is on ${machineName || "another machine"}, a Remote machine, where a Bot cannot read or answer agents yet. Start the agent on ${computer} to lend it.`,
      };
    case "noBotHere":
      return {
        kind: "cannot",
        title: `No Bot on ${computer}`,
        text: "A Bot looks after terminals on its own computer only. Create one there, then lend this terminal to it.",
        next: { step: "newBot", label: "New Bot…" },
      };
    case "alreadyLent":
      return {
        kind: "cannot",
        title: "Already lent",
        text: loan
          ? `${loan.botName} has looked after this terminal for ${lentFor(loan.since, now)}.${loan.lentOn ? ` It was lent on ${loan.lentOn}.` : ""}`
          : "A Bot looks after this terminal already.",
        next: { step: "takeBack", label: "Take back" },
      };
    case "startedByBot":
      return {
        kind: "cannot",
        title: cannot,
        text: "A Bot started this terminal and looks after it already.",
      };
    case "noAgent":
      return {
        kind: "cannot",
        title: cannot,
        text: "No agent runs here now. Start one first, then lend its terminal.",
        next: { step: "openTerminal", label: "Open terminal" },
      };
    case "other":
      return {
        kind: "cannot",
        title: cannot,
        text: `${computer} gave a reason that this version of Sigo does not know. Update Sigo here to read it.`,
      };
  }
}

/** The notice after a click on `Lend`. */
export function lentNotice(terminal: string, botName: string): string {
  return `${botName} looks after ${terminal} now`;
}

/** The notice after `Take back`. */
export function takenBackNotice(terminal: string, botName: string): string {
  return `You took back ${terminal}. ${botName} no longer types there.`;
}

/** What the title row of a Lent terminal says. */
export function loanLabel(loan: { readonly botName: string; readonly answering: boolean }): string {
  return loan.answering ? `${loan.botName} is answering` : `Lent to ${loan.botName}`;
}

export interface LoanOffer {
  readonly label: string;
  /** Set when the terminal is lent: the Bot that it is taken back from. */
  readonly takeBackFrom?: string;
}

/** What the menu of an agent offers about lending. A terminal without an agent has nothing. */
export function loanOffer(entry: {
  readonly agent?: unknown;
  readonly loan?: { readonly botName: string } | null | undefined;
}): LoanOffer | undefined {
  if (entry.loan) return { label: "Take back", takeBackFrom: entry.loan.botName };
  return entry.agent ? { label: "Lend to a Bot\u2026" } : undefined;
}
