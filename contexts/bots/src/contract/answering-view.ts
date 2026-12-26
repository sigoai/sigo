// Whom an agent's question goes to, and what Sigo guarantees about it (ADR-0104, design decision 0208). The words of
// Bot settings on Web and mobile.
import type { BotAutonomyLevel } from "./task-schemas.ts";

export type AnsweringLevel = "answer_for_me" | "ask_me_everything";

// The stored level still has the three values of before until SIGO-1330. Both of the levels that let a Bot answer show as
// one, and the one that is written is the more careful.
const FROM_STORED: Readonly<Record<BotAutonomyLevel, AnsweringLevel>> = {
  ask_everything: "ask_me_everything",
  routine_questions: "answer_for_me",
  all_except_guardrails: "answer_for_me",
};

export const answeringLevelOf = (stored: BotAutonomyLevel): AnsweringLevel => FROM_STORED[stored];

export const autonomyLevelOf = (level: AnsweringLevel): BotAutonomyLevel =>
  level === "answer_for_me" ? "routine_questions" : "ask_everything";

export const ANSWERING_TITLE: string = "When an agent asks";

export function answeringLevels(
  botName: string,
): readonly { readonly id: AnsweringLevel; readonly label: string; readonly about: string }[] {
  return [
    {
      id: "answer_for_me",
      label: "Answer for me",
      about: `${botName} answers what it can judge and brings you the rest.`,
    },
    {
      id: "ask_me_everything",
      label: "Ask me everything",
      about: "Every question of an agent comes to you.",
    },
  ];
}

/** The sentence of ADR-0104. It stands on the page itself, never behind a link. */
export function answeringSentence(botName: string, level: AnsweringLevel): string {
  const who =
    level === "answer_for_me"
      ? `${botName} answers your agents for you.`
      : "Every question of an agent comes to you.";
  return `${who} The agent keeps your access; Sigo does not sandbox it.`;
}

export const GUARANTEES_TITLE: string = "What Sigo guarantees";

export interface GuaranteeGroup {
  readonly title: string;
  readonly lines: readonly string[];
}

/** What holds at both levels, and what Sigo has no way to hold. */
export function sigoGuarantees(botName: string): readonly GuaranteeGroup[] {
  return [
    {
      title: "Sigo makes sure",
      lines: [
        `${botName} runs no command and writes no file itself.`,
        "Only you answer a guardrail, at either level.",
        `${botName} never allows an agent something from now on.`,
        `${botName} never stops a terminal you lent.`,
        `Every answer ${botName} gives is listed in the conversation, with Correct.`,
      ],
    },
    {
      title: "Sigo cannot make sure",
      lines: [
        "What an agent does with access it already has. It works as you, with your accounts. A guardrail sees only what the agent asks for.",
      ],
    },
  ];
}
