import type { TerminalReference } from "@sigo/terminals/contract";

// The terminals on this page that take text from elsewhere on it, such as a path from Files.

/** Takes the text at the cursor, or returns false while it cannot. */
type Insert = (text: string) => boolean;

const terminals = new Map<string, Insert>();

const keyOf = ({ environmentId, coreId, terminalId }: TerminalReference) =>
  JSON.stringify([environmentId, coreId, terminalId]);

export function acceptInserts(reference: TerminalReference, insert: Insert): () => void {
  const key = keyOf(reference);
  terminals.set(key, insert);
  return () => {
    if (terminals.get(key) === insert) terminals.delete(key);
  };
}

/** Puts text into a terminal, or into the message of its Chat, without sending it. */
export const insertInto = (reference: TerminalReference, text: string): boolean =>
  terminals.get(keyOf(reference))?.(text) ?? false;
