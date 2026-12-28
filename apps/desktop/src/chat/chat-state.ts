// The messages of `sigo.chat.v1`, as `sigo-chat-client` hands them over. An empty message or oneof
// is null. What is shown is drawn as it comes: nothing here is regrouped, counted or worded.

import type { AgentCommand } from "@sigo/commands/agent";
import type {
  ChatLineKind,
  ChatStepKind,
  ChatWorkState,
  ChatNoticeTone,
  ChatRefusalCode,
  ChatCommandsProblemReason,
} from "sigo-native";

/** `ChatWorkState`; Unspecified while something waits. */
export const WORK = {
  running: "running",
  done: "done",
  failed: "failed",
  stopped: "stopped",
} as const;
/** `ChatStepKind`: the ones that look or read differently. */
export const STEP = {
  command: "command",
  file: "file",
  edit: "edit",
  search: "search",
  thinking: "thinking",
  other: "other",
} as const;
/** `ChatLineKind`. */
export const LINE = {
  plain: "plain",
  added: "added",
  removed: "removed",
  head: "head",
  quiet: "quiet",
} as const;
/** `ChatNoticeTone`. */
export const TONE = { failed: "failed", divider: "divider" } as const;
/** `ChatRefusalCode`: the terminal has text that nobody sent. */
export const REFUSED_FOR_DRAFT = "draft";

export interface ChatLine {
  readonly text: string;
  readonly number: number;
  readonly kind: ChatLineKind;
}

export interface ChatFileChange {
  /** As shown, from the agent's folder. */
  readonly path: string;
  /** The whole path, to open it. */
  readonly file: string;
  readonly added: number;
  readonly removed: number;
  readonly lines: readonly ChatLine[];
}

export interface ChatTurnEnd {
  readonly at: number;
  readonly durationMs: number;
  readonly files: readonly ChatFileChange[];
}

export interface ChatStep {
  readonly id: string;
  readonly kind: ChatStepKind;
  readonly verb: string;
  readonly subject: string;
  readonly note: string;
  readonly problem: string;
  readonly added: number;
  readonly removed: number;
  readonly state: ChatWorkState;
  readonly durationMs: number;
  readonly opens: boolean;
}

export interface ChatYou {
  readonly text: string;
  readonly images: readonly string[];
  readonly command: boolean;
  readonly sendId: string;
}

export interface ChatSteps {
  readonly line: string;
  readonly problem: string;
  readonly running: boolean;
  /** Set for a single step, which is drawn itself. */
  readonly step: ChatStep | null;
}

export interface ChatAgent {
  readonly name: string;
  readonly task: string;
  readonly line: string;
  readonly state: ChatWorkState;
}

export interface ChatNotice {
  readonly text: string;
  readonly code: string;
  readonly tone: ChatNoticeTone;
}

export interface ChatRow {
  readonly id: string;
  readonly at: number;
  readonly kind:
    | { readonly case: "you"; readonly value: ChatYou }
    | { readonly case: "reply"; readonly value: { readonly text: string } }
    | { readonly case: "steps"; readonly value: ChatSteps }
    | { readonly case: "agent"; readonly value: ChatAgent }
    | { readonly case: "notice"; readonly value: ChatNotice }
    | null;
  readonly end: ChatTurnEnd | null;
  readonly opens: boolean;
}

/** What a row or a step opens to. */
export interface ChatDetail {
  readonly steps: readonly ChatStep[];
  readonly lines: readonly ChatLine[];
  readonly text: string;
  readonly foot: string;
  readonly file: string;
  readonly line: number;
  readonly diff: boolean;
}

export interface ChatOption {
  readonly id: string;
  readonly label: string;
  readonly description: string;
}

export interface ChatQuestion {
  readonly id: string;
  readonly text: string;
  readonly several: boolean;
  readonly options: readonly ChatOption[];
  readonly ownWords: boolean;
}

export interface ChatRequest {
  readonly id: string;
  readonly about: string;
  readonly command: string;
  readonly files: readonly ChatFileChange[];
  readonly questions: readonly ChatQuestion[];
}

export interface ChatSpan {
  readonly text: string;
  /** 0xRRGGBB; null is the terminal's own. */
  readonly color: number | null;
  readonly background: number | null;
  readonly style: {
    readonly bold: boolean;
    readonly dim: boolean;
    readonly underline: boolean;
  };
  readonly inverse: boolean;
}

export interface ChatScreen {
  readonly lines: readonly { readonly spans: readonly ChatSpan[] }[];
  /** From 0; -1 while the cursor is hidden. */
  readonly cursorLine: number;
  readonly cursorColumn: number;
}

export interface ChatPanelKey {
  readonly key: string;
  /** Empty for an arrow key. */
  readonly label: string;
}

export interface ChatPanel {
  readonly id: string;
  readonly screen: ChatScreen | null;
  readonly keys: readonly ChatPanelKey[];
  readonly link: string;
  readonly title: string;
  readonly text: string;
  readonly secret: boolean;
}

export interface ChatWorkItem {
  readonly id: string;
  readonly text: string;
  readonly state: ChatWorkState;
  readonly since: number;
}

export interface ChatSetting {
  readonly id: string;
  readonly name: string;
  readonly value: string;
  /** Chosen, and applied when the turn ends. */
  readonly waiting: string;
  readonly problem: string;
}

export interface ChatLimitWindow {
  readonly name: string;
  readonly usedPercent: number | null;
  readonly resetsAt: number;
  readonly paidCredits: boolean;
}

export interface ChatLimits {
  readonly groups: readonly {
    readonly name: string;
    readonly windows: readonly ChatLimitWindow[];
  }[];
  readonly reportedAt: number;
  readonly fromAnother: boolean;
  /** Beside the ring; empty while there is nothing to say. */
  readonly line: string;
  readonly usedPercent: number | null;
  readonly usedUp: boolean;
  /** This very session reported the numbers. */
  readonly own: boolean;
}

export interface ChatAnswered {
  readonly requestId: string;
  readonly question: string;
  readonly answer: string;
  /** Empty when nobody knows which device it was. */
  readonly device: string;
  readonly at: number;
}

export interface ChatWorking {
  readonly since: number;
  readonly line: string;
}

export type ChatPhase =
  | { readonly case: "notStarted"; readonly value: { readonly example: string } }
  | { readonly case: "idle"; readonly value: { readonly suggestion: string } }
  | { readonly case: "working"; readonly value: ChatWorking }
  | { readonly case: "asking"; readonly value: { readonly request: ChatRequest | null } }
  | { readonly case: "panel"; readonly value: ChatPanel }
  | {
      readonly case: "unavailable";
      readonly value: { readonly text: string; readonly panel: ChatPanel | null };
    };

export interface ChatStatus {
  readonly phase: ChatPhase | null;
  readonly tasks: {
    readonly line: string;
    readonly now: string;
    readonly tasks: readonly ChatWorkItem[];
  } | null;
  readonly background: { readonly line: string; readonly items: readonly ChatWorkItem[] } | null;
  readonly queued: readonly { readonly id: string; readonly text: string }[];
  readonly settings: readonly ChatSetting[];
  readonly limits: ChatLimits | null;
  readonly answered: ChatAnswered | null;
}

/** A message this device sent, until the conversation has it. */
export interface ChatSent {
  readonly id: string;
  readonly text: string;
  readonly images: readonly string[];
  /** When it was sent, on this computer's clock. */
  readonly at: number;
}

export interface ChatView {
  readonly connection: "idle" | "waiting" | "live" | "failed" | "ended";
  readonly state: {
    readonly agent: string;
    readonly agentName: string;
    readonly conversation: string;
    readonly older: boolean;
    readonly status: ChatStatus;
    readonly mayType: boolean;
    /** What the computer's clock is ahead of this one's. */
    readonly clock: number;
  } | null;
  readonly sent: readonly ChatSent[];
  readonly answeredHere: string | null;
}

export interface ChatRefusal {
  readonly code: ChatRefusalCode;
  readonly text: string;
  /** The unsent text of the terminal. */
  readonly draft: string;
}

/** `ChatCommand`, as the rules that every client shares know it. */
export type ChatCommand = AgentCommand;

/** `ChatServiceReadCommandsResponse`. */
export interface ChatCommands {
  readonly commands: readonly ChatCommand[];
  /** Why there is no list; null with a list, also an empty one. */
  readonly problem: { readonly reason: ChatCommandsProblemReason; readonly text: string } | null;
}
/** `ChatCommandsProblemReason`: with `unsupported` there is no list for this terminal, and reading it again does not help. */
export const COMMANDS_PROBLEM = { failed: "failed", unsupported: "unsupported" } as const;

export interface ChatChoice {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly current: boolean;
}

export interface ChatChoices {
  readonly choices: readonly ChatChoice[];
  readonly moreCommand: string;
  readonly refusal: ChatRefusal | null;
}

export interface ChatAnswer {
  readonly questionId: string;
  readonly optionIds: readonly string[];
  readonly text: string;
}
