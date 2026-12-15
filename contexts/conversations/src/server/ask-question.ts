import type { ConversationAsk } from "../contract.ts";

type AskQuestion = NonNullable<ConversationAsk["questions"]>[number];

/**
 * One question of an agent's question tool as a conversation entry carries it, text capped: Claude Code's
 * AskUserQuestion and Codex's `request_user_input` (decision 0141). Only Claude Code's take several answers.
 */
export function askQuestion(question: {
  readonly header?: string | undefined;
  readonly question: string;
  readonly options?:
    | readonly { readonly label: string; readonly description?: string | undefined }[]
    | null
    | undefined;
  readonly multiSelect?: boolean | undefined;
}): AskQuestion {
  return {
    ...(question.header && { header: question.header.slice(0, 256) }),
    question: question.question.slice(0, 4096),
    options: (question.options ?? []).slice(0, 16).map(askOption),
    ...(question.multiSelect === true && { multiple: true as const }),
  };
}

function askOption({
  label,
  description,
}: {
  readonly label: string;
  readonly description?: string | undefined;
}) {
  return description
    ? { label: label.slice(0, 512), description: description.slice(0, 4096) }
    : { label: label.slice(0, 512) };
}
