import type { ChatCommand } from "./chat-state.ts";

/** The word that a list is open for: `/` at the start of a message, `$` at the start of a word. */
export interface CompletionTrigger {
  readonly mark: string;
  /** Lowercase, without its mark. */
  readonly query: string;
  readonly start: number;
}

export function completionTrigger(draft: string): CompletionTrigger | null {
  const word = /(?:^|\s)([/$]\S*)$/.exec(draft)?.[1];
  if (word === undefined) return null;
  const start = draft.length - word.length;
  const mark = word.charAt(0);
  // A `/` means a command only at the very start, as in the agents' own fields.
  if (mark === "/" && start > 0) return null;
  return { mark, query: word.slice(1).toLowerCase(), start };
}

/** Commands whose name has what was typed, those that start with it first. */
export function matchingCommands(
  commands: readonly ChatCommand[],
  { mark, query }: CompletionTrigger,
): readonly ChatCommand[] {
  const at = ({ name }: ChatCommand) => name.slice(1).toLowerCase().indexOf(query);
  const marked = commands.filter(({ name }) => name.startsWith(mark));
  return [
    ...marked.filter((command) => at(command) === 0),
    ...marked.filter((command) => at(command) > 0),
  ];
}
