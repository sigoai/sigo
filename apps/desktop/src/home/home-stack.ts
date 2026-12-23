import type {
  InboxDeviceApproval,
  InboxEntrySliceVm,
  OperationApprovalSliceVm,
  InboxTargetVm,
  SidebarBotsSliceVm,
  SidebarInboxSliceVm,
} from "sigo-native";

import { inboxTargetKey, sameDestination } from "../inbox/index.ts";
import { entryNeedsYou } from "../sidebar/sidebar-row.ts";
import { formatApprovalCode } from "../sidebar/spaces-model.ts";
import { resolveAgentMark } from "../ui/index.ts";

/** An answer that leaves the computer: keys for a terminal, or a decision for the Host. */
export type HomeSend =
  | { readonly kind: "keys"; readonly keys: readonly string[] }
  | { readonly kind: "decide"; readonly decision: "approve" | "decline" };

export interface HomeAnswer {
  readonly label: string;
  /** Number key that gives this answer. Empty when there is only one, and on a guardrail. */
  readonly key: string;
  readonly send: HomeSend;
}

export type HomeCardSource =
  | { readonly kind: "agent"; readonly entry: InboxEntrySliceVm }
  | { readonly kind: "operation"; readonly approval: OperationApprovalSliceVm }
  | { readonly kind: "device"; readonly request: InboxDeviceApproval };

export interface HomeCard {
  /** Names this very question: the next question of the same agent is another card. */
  readonly key: string;
  readonly kind: "ask" | "result";
  readonly source: HomeCardSource;
  /** Agent program, or empty for a Bot and a device. */
  readonly program: string;
  /** Color of the Bot, or `null` when a Bot does not ask. */
  readonly botTone: number | null;
  readonly name: string;
  readonly place: string;
  /** Unix time it started to wait, or 0 when unknown. */
  readonly since: number;
  /** An action that needs approval: no number keys, `⌘⏎` only (decision 0173). */
  readonly guardrail: boolean;
  readonly title: string;
  readonly note: string;
  readonly command: string;
  readonly facts: string;
  /** Long answers are rows, so no word is cut. */
  readonly rows: boolean;
  /** Empty when Sigo cannot give the answer from here: the card then has `Open`. */
  readonly answers: readonly HomeAnswer[];
}

export interface HomeStackInput {
  readonly inbox: SidebarInboxSliceVm | undefined;
  readonly devices: readonly InboxDeviceApproval[];
  /** This computer. Only its Host takes an answer from here. */
  readonly selfEnvironmentId: string;
  /** The computer in front, whose Host decides on operations. */
  readonly activeEnvironmentId: string;
}

/** Short enough for a row of buttons (decision 0169). */
const SHORT_ANSWERS = 3;
const SHORT_ANSWER_LENGTH = 28;
/** A longer last message is context, not a headline. */
const HEADLINE_LENGTH = 90;

function milliseconds(time: number): number {
  return time < 10_000_000_000 ? time * 1000 : time;
}

/** Whether the options read well as buttons: at most three, and none longer than 28 characters. */
export function hasShortAnswers(labels: readonly string[]): boolean {
  return (
    labels.length <= SHORT_ANSWERS && labels.every((label) => label.length <= SHORT_ANSWER_LENGTH)
  );
}

function agentAnswers(entry: InboxEntrySliceVm, selfEnvironmentId: string): readonly HomeAnswer[] {
  if (!entry.request || !entry.permission || entry.target.environmentId !== selfEnvironmentId)
    return [];
  const { options } = entry.permission;
  return options.map((option) => ({
    label: option.text,
    key: options.length > 1 ? option.key : "",
    send: { kind: "keys", keys: [option.key] },
  }));
}

function agentTitle(entry: InboxEntrySliceVm, isBot: boolean): string {
  if (entry.permission?.question) return entry.permission.question;
  if (entry.state === "Error") return "Stopped with an error";
  return isBot ? "Waiting for your answer" : "Waiting for an answer in the terminal";
}

class StackBuilder {
  readonly #input: HomeStackInput;

  constructor(input: HomeStackInput) {
    this.#input = input;
  }

  #agent(entry: InboxEntrySliceVm, kind: "ask" | "result"): HomeCard {
    const { request } = entry;
    const botTone = entry.botAvatar?.tone ?? null;
    const message = entry.message?.trim() ?? "";
    const headline = kind === "result" && message !== "" && message.length <= HEADLINE_LENGTH;
    const title =
      kind === "ask" ? agentTitle(entry, botTone !== null) : headline ? message : "Finished";
    const answers = kind === "ask" ? agentAnswers(entry, this.#input.selfEnvironmentId) : [];
    const mark = request
      ? `${request.createdAt}:${request.turn}:${request.blockedAt}`
      : `${entry.turn}:${entry.since}`;
    return {
      key: `${kind}:${inboxTargetKey(entry.target)}:${mark}`,
      kind,
      source: { kind: "agent", entry },
      program: botTone === null ? entry.agent : "",
      botTone,
      name: entry.title || resolveAgentMark(entry.agent).label,
      place: [entry.spaceName, entry.computerName].filter(Boolean).join(" · "),
      since: entry.since,
      guardrail: false,
      title,
      note: headline || message === title ? "" : message,
      command: kind === "ask" ? (entry.permission?.command ?? "") : "",
      facts: "",
      rows: !hasShortAnswers(answers.map((answer) => answer.label)),
      answers,
    };
  }

  #operation(approval: OperationApprovalSliceVm): HomeCard {
    const { inbox, activeEnvironmentId } = this.#input;
    const asker = inbox?.entries.find(
      ({ target }) =>
        target.kind === "terminal" &&
        target.coreId === approval.coreId &&
        target.terminalId === approval.terminalId,
    );
    const answerable =
      approval.action.trim() !== "" &&
      approval.state === "pending" &&
      !approval.computerOffline &&
      approval.environmentId === activeEnvironmentId;
    return {
      key: `operation:${approval.id}`,
      kind: "ask",
      source: { kind: "operation", approval },
      program: approval.agent,
      botTone: null,
      name: asker?.title || resolveAgentMark(approval.agent).label,
      place: [asker?.spaceName, approval.computerName].filter(Boolean).join(" · "),
      since: approval.createdAt,
      guardrail: true,
      title: approval.action || "Something needs your approval",
      note: "",
      command: "",
      facts: approval.target ? `On ${approval.target}` : "",
      rows: false,
      answers: answerable
        ? [
            { label: "Approve", key: "", send: { kind: "decide", decision: "approve" } },
            { label: "Decline", key: "", send: { kind: "decide", decision: "decline" } },
          ]
        : [],
    };
  }

  #device(request: InboxDeviceApproval): HomeCard {
    return {
      key: `device:${request.environmentId}:${request.deviceId}:${request.code}:${request.expiresAtMs}`,
      kind: "ask",
      source: { kind: "device", request },
      program: "",
      botTone: null,
      name: request.name || "New device",
      place: "",
      since: 0,
      guardrail: false,
      title: "Let this device in?",
      note: `Verification code ${formatApprovalCode(request.code) ?? ""}. Approve only when the device shows the same code.`,
      command: "",
      facts: "",
      rows: false,
      answers: [{ label: "Approve", key: "", send: { kind: "decide", decision: "approve" } }],
    };
  }

  build(): readonly HomeCard[] {
    const { inbox, devices } = this.#input;
    const entries = inbox?.entries ?? [];
    const waited = (one: HomeCard, other: HomeCard) =>
      milliseconds(one.since) - milliseconds(other.since);
    const asks = [
      ...devices.map((request) => this.#device(request)),
      ...(inbox?.approvals ?? []).map((approval) => this.#operation(approval)),
      ...entries.filter(entryNeedsYou).map((entry) => this.#agent(entry, "ask")),
    ];
    const results = entries
      .filter(
        (entry) =>
          entry.group === "Done" &&
          entry.unread &&
          entry.depth === 0 &&
          !entry.snoozed &&
          !entry.computerOffline,
      )
      .map((entry) => this.#agent(entry, "result"));
    return [...asks.toSorted(waited), ...results.toSorted(waited)];
  }
}

/** What waits, in order: what needs you, longest wait first, then results not opened yet. */
export function buildHomeStack(input: HomeStackInput): readonly HomeCard[] {
  return new StackBuilder(input).build();
}

/** What a card opens, or `null` for a device, which is let in on Home. */
export function targetOf(source: HomeCardSource): InboxTargetVm | null {
  if (source.kind === "agent") return source.entry.target;
  if (source.kind === "device") return null;
  const { environmentId, coreId, terminalId } = source.approval;
  return { kind: "terminal", environmentId, coreId, terminalId };
}

/** Tells whether the main area shows a target: the terminal in it, or the Bot of its page. */
export function inFront(
  terminalId: string,
  route: string,
  bots?: SidebarBotsSliceVm,
): (target: InboxTargetVm) => boolean {
  const bot = [...(bots?.activeBots ?? []), ...(bots?.pausedBots ?? [])].find(
    (one) => one.route === route,
  );
  return (target) =>
    target.kind === "terminal"
      ? target.terminalId === terminalId
      : target.botId === bot?.botId && target.environmentId === bot.environmentId;
}

/**
 * The question after the place in front, round and round, longest wait first. A terminal or a Bot
 * with several questions is one stop, so it never holds the round in place. A device is let in on
 * Home, so it is not one of them.
 */
export function nextAsk(
  cards: readonly HomeCard[],
  isHere: (target: InboxTargetVm) => boolean,
): HomeCard | undefined {
  const stops: { readonly card: HomeCard; readonly target: InboxTargetVm }[] = [];
  for (const card of cards) {
    const target = card.kind === "ask" ? targetOf(card.source) : null;
    if (!target || stops.some((stop) => sameDestination(stop.target, target))) continue;
    stops.push({ card, target });
  }
  const here = stops.findIndex((stop) => isHere(stop.target));
  const next = stops[(here + 1) % stops.length];
  return next && !isHere(next.target) ? next.card : undefined;
}

/** The title says how things are (`DeskHome`). */
export function homeTitle(cards: readonly HomeCard[]): string {
  const asks = cards.filter((card) => card.kind === "ask").length;
  if (asks > 0) return asks === 1 ? "1 thing needs you" : `${asks} things need you`;
  if (cards.length > 0) {
    return cards.length === 1 ? "1 result to look at" : `${cards.length} results to look at`;
  }
  return "What should we work on?";
}
