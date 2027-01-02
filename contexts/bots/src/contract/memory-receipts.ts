import type { BotActivityEntry } from "./bot-summary-schemas.ts";
import type { BotDocument } from "./conversation-schemas.ts";

/** One change of a note in Memory: new without `before`, gone without `after`. */
export type MemoryReceipt = Extract<BotActivityEntry, { kind: "memory_receipt" }>;

/** What the line of a receipt says (BotReply board, decision 0277). */
export interface MemoryLine {
  readonly receipt: MemoryReceipt;
  readonly lead: "Remembered:" | "Corrected:" | "Forgot:" | "Undone:";
  /** The words that a correction replaced. They stand struck through before the new ones. */
  readonly old?: string;
  readonly words: string;
  /** Nothing changed the note since. */
  readonly undoable: boolean;
}

/** The lines under a turn, or the one line that stands for more than three. */
export type MemoryLines =
  | { readonly kind: "each"; readonly lines: readonly MemoryLine[] }
  | { readonly kind: "many"; readonly text: string };

const MOST_LINES = 3;
/** A whole paragraph of a file written by hand would push the conversation away. Memory has all of it. */
const MOST_WORDS = 240;

function shortened(words: string): string {
  return words.length > MOST_WORDS ? `${words.slice(0, MOST_WORDS).trimEnd()}…` : words;
}

function leadOf({ before, after }: MemoryReceipt): "Remembered:" | "Corrected:" | "Forgot:" {
  if (before === undefined) return "Remembered:";
  return after === undefined ? "Forgot:" : "Corrected:";
}

/** A receipt among the other steps of a turn. */
export function memoryReceiptText(receipt: MemoryReceipt): string {
  return `${leadOf(receipt)} ${shortened(receipt.after ?? receipt.before ?? "")}`;
}

function manyText(receipts: readonly MemoryReceipt[]): string {
  const leads = new Set(receipts.map(leadOf));
  const [lead] = leads;
  // `Remembered` would be untrue for a turn that also took something out.
  const verb = leads.size === 1 && lead ? lead.slice(0, -1) : "Changed";
  return `${verb} ${receipts.length} things`;
}

/** What one turn did with Memory, from its receipts and from what Memory says can still be undone. */
export function memoryLines(
  receipts: readonly MemoryReceipt[],
  documents: readonly BotDocument[],
): MemoryLines {
  if (receipts.length > MOST_LINES) return { kind: "many", text: manyText(receipts) };
  const memory = documents.find(({ kind }) => kind === "memory");
  return {
    kind: "each",
    lines: receipts.map((receipt) => {
      const { id, before, after } = receipt;
      const words = shortened(after ?? before ?? "");
      if (memory?.undoneChanges.includes(id))
        return { receipt, lead: "Undone:", words, undoable: false };
      return {
        receipt,
        lead: leadOf(receipt),
        ...(before !== undefined && after !== undefined && { old: shortened(before) }),
        words,
        undoable: memory?.undoableChanges.includes(id) ?? false,
      };
    }),
  };
}
