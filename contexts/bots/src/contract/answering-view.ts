// Whom an agent's question goes to, and what Sigo guarantees about it (ADR-0104, design decision 0208). The words of
// Bot settings on Web and mobile.
import type { BotAutonomyLevel } from "./policy.ts";

export const ANSWERING_TITLE: string = "Asks you";

export function answeringLevels(
  botName: string,
): readonly { readonly id: BotAutonomyLevel; readonly label: string; readonly about: string }[] {
  return [
    {
      id: "answer_for_me",
      label: "When unsure",
      about: `${botName} answers what it can judge and brings you the rest.`,
    },
    {
      id: "ask_everything",
      label: "Every time",
      about: "Every question of an agent comes to you.",
    },
  ];
}

/** The sentence of ADR-0104. It stands on the page itself, never behind a link. */
export function answeringSentence(botName: string, level: BotAutonomyLevel): string {
  const who =
    level === "answer_for_me"
      ? `${botName} answers your agents for you.`
      : "Every question of an agent comes to you.";
  return `${who} The agent keeps your access; Sigo does not sandbox it.`;
}

export const GUARANTEES_TITLE: string = "What Sigo makes sure of";

export interface GuaranteeGroup {
  /** Unset for the first, which the title of the page names. */
  readonly title?: string;
  readonly lines: readonly string[];
}

/** What holds at both levels, and what Sigo has no way to hold. */
export function sigoGuarantees(botName: string): readonly GuaranteeGroup[] {
  return [
    {
      lines: [
        `${botName} runs no command and writes no file itself.`,
        "Only you answer a guardrail, at either level.",
        `${botName} never allows an agent something from now on.`,
        `${botName} never stops a terminal you lent.`,
        `Every answer ${botName} gives is listed in the conversation, with Correct.`,
      ],
    },
    {
      title: "What Sigo cannot make sure of",
      lines: [
        "What an agent does with access it already has. It works as you, with your accounts. A guardrail sees only what the agent asks for.",
      ],
    },
  ];
}
