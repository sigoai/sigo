import type { BotDocument, MemoryReceipt } from "@sigo/bots/contract";

import { BotMemoryLines } from "../../features/bots/bot-memory-lines.tsx";
import { BotReplyNote } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

const noop = () => undefined;

const receipt = (id: string, words: Pick<MemoryReceipt, "before" | "after">): MemoryReceipt => ({
  kind: "memory_receipt",
  id,
  createdAt: 0,
  ...words,
});

const STATES: Readonly<Record<string, readonly MemoryReceipt[]>> = {
  remembered: [receipt("added", { after: "Use pnpm, never npm" })],
  corrected: [
    receipt("corrected", { before: "Release on Fridays", after: "Release on Thursdays" }),
  ],
  forgot: [receipt("forgot", { before: "Ken is away until January 12" })],
  undone: [receipt("undone", { after: "Use pnpm, never npm" })],
  rememberedMany: ["1", "2", "3", "4", "5"].map((id) => receipt(id, { after: id })),
};

const MEMORY: BotDocument = {
  kind: "memory",
  fileName: "MEMORY.md",
  content: "",
  updatedAt: 0,
  updatedBy: "bot",
  undoableChanges: ["added", "corrected", "forgot"],
  undoneChanges: ["undone"],
};

/** What a Bot did with its memory (BotReply board, decision 0272). */
export const botReplyEntries = {
  "bot-reply": {
    covers: [BotReplyNote],
    render: () =>
      Object.entries(STATES).map(([state, receipts]) => (
        <GalleryState key={state} title={state} code={`state=${state}`}>
          <div className="box-border w-full max-w-170 bg-surface-pane p-5">
            <BotMemoryLines
              receipts={receipts}
              memory={{ documents: [MEMORY], onOpen: noop, onUndo: noop }}
            />
          </div>
        </GalleryState>
      )),
  },
} satisfies GalleryGroup;
