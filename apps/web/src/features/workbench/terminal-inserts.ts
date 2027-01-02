import { terminalImageTypes, type TerminalReference } from "@sigo/terminals/contract";

// The terminals on this page that take text from elsewhere on it, such as a path from Files.

/** Takes the text at the cursor, or returns false while it cannot. */
type Insert = (text: string) => boolean;

interface TerminalTarget {
  readonly insert: Insert;
  readonly image: (file: File) => void;
}

const terminals = new Map<string, TerminalTarget>();

const keyOf = ({ environmentId, coreId, terminalId }: TerminalReference) =>
  JSON.stringify([environmentId, coreId, terminalId]);

export function acceptInserts(reference: TerminalReference, target: TerminalTarget): () => void {
  const key = keyOf(reference);
  terminals.set(key, target);
  return () => {
    if (terminals.get(key) === target) terminals.delete(key);
  };
}

/** A chooser can outlive its pane. Only the same terminal on the same page may receive the file. */
export function pickTerminalImage(reference: TerminalReference) {
  const key = keyOf(reference);
  const target = terminals.get(key);
  if (!target) return false;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = terminalImageTypes.join(",");
  input.addEventListener(
    "change",
    () => {
      const file = input.files?.[0];
      if (file && terminals.get(key) === target) target.image(file);
    },
    { once: true },
  );
  input.click();
  return true;
}

/** Puts text into a terminal, or into the message of its Chat, without sending it. */
export const insertInto = (reference: TerminalReference, text: string): boolean =>
  terminals.get(keyOf(reference))?.insert(text) ?? false;
