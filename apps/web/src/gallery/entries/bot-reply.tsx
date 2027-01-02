import type { BotDocument, MemoryReceipt } from "@sigo/bots/contract";
import { useLayoutEffect, useRef } from "react";

import { BotNowLine } from "../../features/bots/bot-activity-row.tsx";
import { BotMemoryLines } from "../../features/bots/bot-memory-lines.tsx";
import type { AttachmentReach } from "../../features/bots/bot-message-attachments.tsx";
import { BotReplyBody } from "../../features/bots/bot-reply-body.tsx";
import { ReplyMarkdown } from "../../ui/code/reply-markdown.tsx";
import { BotReplyNote } from "../../ui/index.ts";
import { createFreshWords } from "../../ui/lib/fresh-words.ts";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_NOW } from "../fixtures-shell.ts";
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

/** What it does now, with the seconds since it began. */
const STEPS: Readonly<Record<string, readonly [string, number]>> = {
  thinking: ["Thinking", 1],
  step: ["Reading what was merged", 8],
  stepLong: ["Waiting for Linear", 80],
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

const NOTES = "Sigo 0.2.0 lets a Bot look after several conversations at once.";
const NEWEST = " And a terminal opens the way you left it";

const TEXTS = {
  stopped: { kind: "text", text: NOTES },
  withdrawn: {
    kind: "withdrawn",
    text: "The release notes are done. I also posted them in #eng, so that the team can read along.",
  },
} as const;

const REACH = {
  target: { environmentKey: "gallery", rpc: undefined },
  online: true,
  computerName: "MacBook Pro",
} as unknown as AttachmentReach;

/** A moment of an answer that is being written. */
function WritingReply() {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const words = createFreshWords();
    words.show(root.current, NEWEST.length);
    return () => words.show(null, 0);
  }, []);
  return (
    <div ref={root}>
      <ReplyMarkdown text={NOTES + NEWEST} live />
    </div>
  );
}

/** What a Bot does now, an answer that is not a plain finished text, and what it did with its memory (BotReply board, decision 0272). */
export const botReplyEntries = {
  "bot-reply": {
    covers: [BotReplyNote],
    render: () => [
      ...Object.entries(STEPS).map(([state, [words, seconds]]) => (
        <GalleryState key={state} title={state} code={`state=${state}`}>
          <div className="box-border w-full max-w-170 bg-surface-pane p-5">
            <BotNowLine words={words} since={GALLERY_NOW.getTime() - seconds * 1000} />
          </div>
        </GalleryState>
      )),
      <GalleryState key="writing" title="writing" code="state=writing">
        <div className="box-border w-full max-w-170 bg-surface-pane p-5">
          <WritingReply />
        </div>
      </GalleryState>,
      ...Object.entries(TEXTS).map(([state, { kind, text }]) => (
        <GalleryState key={state} title={state} code={`state=${state}`}>
          <div className="box-border w-full max-w-170 bg-surface-pane p-5">
            <BotReplyBody
              item={{
                kind: "assistant_message",
                id: state,
                botId: "iris",
                conversationId: "iris",
                seq: 1,
                turnId: state,
                createdAt: 0,
                parts: [{ kind, id: "reply", text }],
              }}
              botName="Iris"
              reach={REACH}
              stopped={state === "stopped"}
              onTryAgain={noop}
            />
          </div>
        </GalleryState>
      )),
      ...Object.entries(STATES).map(([state, receipts]) => (
        <GalleryState key={state} title={state} code={`state=${state}`}>
          <div className="box-border w-full max-w-170 bg-surface-pane p-5">
            <BotMemoryLines
              receipts={receipts}
              memory={{ documents: [MEMORY], onOpen: noop, onUndo: noop }}
            />
          </div>
        </GalleryState>
      )),
    ],
  },
} satisfies GalleryGroup;
