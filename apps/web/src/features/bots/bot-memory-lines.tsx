import { memoryLines, type BotDocument, type MemoryReceipt } from "@sigo/bots/contract";

import { BotReplyNote } from "../../ui/index.ts";

/** What the Bot remembers, for the lines that say what it changed there. */
export interface TimelineMemory {
  readonly documents: readonly BotDocument[];
  readonly onOpen: () => void;
  /** Undefined while its computer is away. */
  readonly onUndo: ((receipt: MemoryReceipt) => void) | undefined;
  /** The receipt whose change is taken back now. */
  readonly undoing?: string | undefined;
}

/** What one turn changed in Memory, where it happened (BotReply board, decision 0277). The words open Memory. */
export function BotMemoryLines({
  receipts,
  memory: { documents, onOpen, onUndo, undoing },
}: {
  readonly receipts: readonly MemoryReceipt[];
  readonly memory: TimelineMemory;
}) {
  const told = memoryLines(receipts, documents);
  if (told.kind === "many")
    return (
      <BotReplyNote slot="bot-memory-changes" action={{ label: "Show", run: onOpen }}>
        {told.text}
      </BotReplyNote>
    );
  return told.lines.map(({ receipt, lead, old, words, undoable }) => (
    <BotReplyNote
      key={receipt.id}
      slot="bot-memory-change"
      action={
        undoable && onUndo
          ? {
              label: "Undo",
              name: `Undo: ${words}`,
              pending: undoing === receipt.id,
              run: () => onUndo(receipt),
            }
          : undefined
      }
    >
      {lead}{" "}
      {old && (
        <>
          <s className="mr-1">{old}</s>{" "}
        </>
      )}
      <button
        type="button"
        onClick={onOpen}
        className="inline cursor-pointer rounded-row border-0 bg-transparent p-0 text-left text-body text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        {words}
      </button>
    </BotReplyNote>
  ));
}
