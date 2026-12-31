// What an agent asked while it worked for a Bot, and what the Bot answered it, as cards show it (design decision 0208).
// Presentational, like review-view.ts. All words of a request are the agent's: untrusted, never Markdown.
import { reviewFields, type ApprovalReview } from "./approval-review.ts";
import type { AgentRequestAnswer, AgentRequestQuestion } from "./local-tasks.ts";
import { guardrailName } from "./policy.ts";
import {
  settledNote,
  type AnswerDelivery,
  type ComputerOfflineView,
  type SettledLine,
  type SettledView,
} from "./review-view.ts";

export type AgentRequestReply =
  /** One answer for every question. */
  | { readonly kind: "answer"; readonly answers: readonly AgentRequestAnswer[] }
  /** For this one time. */
  | { readonly kind: "approve" }
  | { readonly kind: "decline" };

/** How it can be answered here. */
export type AgentRequestAsk =
  | {
      readonly kind: "questions";
      readonly questions: readonly [AgentRequestQuestion, ...AgentRequestQuestion[]];
      /** A permission dialog, where own words decline. */
      readonly permission: boolean;
    }
  /** A Guardrail stopped it. The owner approves or declines, and picks no option. */
  | { readonly kind: "approval"; readonly question: string }
  /** Sigo cannot show or press all of it, so it is answered in the terminal. */
  | {
      readonly kind: "terminal";
      /** It asks nothing: nobody is signed in to the agent. */
      readonly notSignedIn?: boolean;
    };

export type AgentRequestStateView =
  | { readonly state: "open"; readonly delivery: AnswerDelivery<AgentRequestReply["kind"]> }
  | ComputerOfflineView
  | ({ readonly state: "answered"; readonly answer: string } & SettledView)
  /** It is gone, and nothing tells whether another device answered it or somebody typed in the terminal. */
  | { readonly state: "no_longer_needed" };

export interface AgentRequestView {
  readonly taskTitle: string;
  /** How long it has waited, such as `3m`. */
  readonly waiting: string;
  /** The Guardrail that stopped it. */
  readonly guardrail?: string;
  /** Why the Bot passed it to its owner. */
  readonly passedOn?: string;
  /** What stands above the question. */
  readonly about: string;
  /** What happens after a yes, word for word. */
  readonly command: string;
  readonly files: readonly {
    readonly path: string;
    readonly added: number;
    readonly removed: number;
    readonly lines: readonly string[];
  }[];
  readonly ask: AgentRequestAsk;
  readonly state: AgentRequestStateView;
}

/** What a yes allows, without the words of the agent's own dialog. */
const allowed = ({ command, files }: Pick<AgentRequestView, "command" | "files">) =>
  command ? "Run this command?" : files.length === 1 ? "Change this file?" : "Change these files?";

export function requestTitle({ ask, command, files }: AgentRequestView, step = 0): string {
  switch (ask.kind) {
    case "questions":
      return ask.permission && (command || files.length > 0)
        ? allowed({ command, files })
        : (ask.questions[step]?.text ?? ask.questions[0].text);
    case "approval":
      return command || files.length > 0
        ? allowed({ command, files })
        : ask.question || "Allow this?";
    case "terminal":
      return ask.notSignedIn ? "The agent is not signed in" : "Answer the agent in its terminal";
  }
}

/** Why it comes to the owner, under the title: Sigo's own words, or those of the Bot that passed it on. */
export function requestExplanation({
  ask,
  guardrail,
  passedOn,
}: AgentRequestView): string | undefined {
  const rule = guardrail ? `${guardrailName(guardrail)}: this always comes to you.` : passedOn;
  if (ask.kind !== "terminal") return rule;
  if (ask.notSignedIn) return "Open its terminal and sign in there. Then tell it to go on.";
  const why = "Sigo cannot show all of this request, so it cannot be answered here.";
  return rule ? `${rule} ${why}` : why;
}

/**
 * The action word for word. Approving waits until all of it was on the screen; the options of a question
 * wait for nothing, so there it is never cut.
 */
export function requestText(
  { ask, command, files }: AgentRequestView,
  fullTextOpened: boolean,
): ApprovalReview {
  const values = [
    ...(command ? [{ label: "Command", value: command }] : []),
    ...files.map(({ path, added, removed, lines }) => ({
      label: `${path} (+${added} \u2212${removed})`,
      value: lines.join("\n") || "No lines are shown.",
    })),
  ];
  return reviewFields(values, fullTextOpened || ask.kind !== "approval");
}

/** The options as rows. The ID is the place of the option, which is what an answer names. */
export function requestOptions({ options }: AgentRequestQuestion): readonly {
  readonly id: string;
  readonly label: string;
  readonly description: string;
}[] {
  return options.map(({ label, description }, place) => ({
    id: String(place),
    label,
    description,
  }));
}

export interface OwnWords {
  /** The button that opens the field. */
  readonly open: string;
  readonly label: string;
  readonly send: string;
}

/** Undefined when the shown question takes only its options. */
export function ownWords(ask: AgentRequestAsk, step: number): OwnWords | undefined {
  if (ask.kind !== "questions" || !ask.questions[step]?.ownWords) return undefined;
  return ask.permission
    ? {
        open: "Decline with note\u2026",
        label: "What should the agent do instead?",
        send: "Decline",
      }
    : { open: "Answer in your own words\u2026", label: "Your answer", send: "Send" };
}

/** What the button does that goes on with the shown question. `marked` counts its options (rule A19). */
export function sendWord(own: OwnWords | undefined, last: boolean, marked: number): string {
  if (!last) return "Next";
  return marked > 0 ? `Send ${marked}` : (own?.send ?? "Send");
}

/** An answer in the words that a person reads. */
export function replyWords(
  questions: readonly AgentRequestQuestion[],
  reply: AgentRequestReply,
): string {
  if (reply.kind !== "answer") return reply.kind === "approve" ? "Approved" : "Declined";
  return reply.answers
    .flatMap(({ options, text }, at) => [
      ...options.flatMap((place) => questions[at]?.options[place]?.label ?? []),
      ...(text ? [text] : []),
    ])
    .join(", ");
}

/** Undefined while the card itself is shown. */
export function requestLine({ state }: AgentRequestView): SettledLine | undefined {
  if (state.state === "no_longer_needed")
    return { result: "No longer needed", note: "Answered elsewhere, or the agent went on" };
  return state.state === "answered"
    ? { result: state.answer, note: settledNote(state) }
    : undefined;
}

/** An answer that the Bot gave to an agent. */
export interface DelegatedAnswerView {
  readonly requestId: string;
  /** What the agent asked, in one text. */
  readonly asked: string;
  readonly answer: string;
  /** Why, in the words of the Bot. */
  readonly reason?: string;
  readonly when: string;
  /** Set once a person corrected it, which works once. */
  readonly correction?: { readonly text: string; readonly waiting: boolean };
  /** The agent still works, so it can be told more. */
  readonly canCorrect: boolean;
  readonly delivery: AnswerDelivery<"correct">;
}

/** The answers of the Bot in one try of a Task, oldest first and never empty. */
export interface DelegatedAnswersView {
  readonly answers: readonly DelegatedAnswerView[];
}

export interface CorrectAnswer {
  readonly kind: "correct";
  readonly requestId: string;
  readonly text: string;
}

export function delegatedAnswerLine(
  { answer, when, correction }: DelegatedAnswerView,
  botName: string,
): SettledLine {
  if (!correction) return { result: `${botName} answered: ${answer}`, note: when };
  return {
    result: `You corrected ${botName}`,
    note: correction.waiting ? "The agent does not have it yet" : when,
  };
}
