import { CONVERSATIONS_MAX_SUGGESTION_CHARS } from "../../../contract.ts";

// Claude Code's next-message suggestion (decision 0127): after some turns it drafts one and draws it faint in its own
// input, `❯ run the tests` between the box's two rules, and writes it nowhere else (checked on 2.1.346). Screen text
// has no styles, so a lone line there counts; a draft typed in the terminal reads the same.

const PROMPT = "❯";
const RULE = /^\s*─{8,}\s*$/u;
/** A new conversation's example, such as `Try "fix lint errors"`: not about anything said yet. */
const EXAMPLE = /^Try ".*"$/u;

/** The suggestion in Claude Code's input on `screen`, if it shows one. */
export function claudeSuggestion(screen: string): string | undefined {
  const lines = screen.split("\n");
  // Earlier messages on screen start with the prompt too; only the input sits between the box's rules.
  const row = lines.findLastIndex((line) => line.trimStart().startsWith(PROMPT));
  if (row < 1 || !RULE.test(lines[row - 1] ?? "") || !RULE.test(lines[row + 1] ?? ""))
    return undefined;
  const text = (lines[row] ?? "").trimStart().slice(PROMPT.length).trim();
  if (!text || EXAMPLE.test(text)) return undefined;
  return text.slice(0, CONVERSATIONS_MAX_SUGGESTION_CHARS);
}
