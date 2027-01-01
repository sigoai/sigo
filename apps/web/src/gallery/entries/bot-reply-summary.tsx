import { summaryFailedLine } from "@sigo/bots/contract";

import { BotUserMessage } from "../../features/bots/bot-user-message.tsx";
import { BotDecisionCard, BotReplyNote } from "../../ui/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";
import { GALLERY_MESSAGE, GALLERY_REACH } from "./bot-attachments-fixtures.ts";
import { BotDock } from "./bot-dock.tsx";

const noopGalleryAction = () => undefined;

function SummaryFailed({ pending = false }: { readonly pending?: boolean }) {
  return (
    <BotReplyNote
      slot="bot-summary-failed"
      action={{ label: "Try again", pending, run: noopGalleryAction }}
    >
      {summaryFailedLine("Iris")}
    </BotReplyNote>
  );
}

function BotReplySummaryGallery() {
  return (
    <>
      <GalleryState title="The older messages were not summed up" code="state=summaryFailed">
        <div className="box-border w-full max-w-170 bg-surface-pane p-5">
          <SummaryFailed />
        </div>
        <div className="box-border w-full max-w-90 bg-surface-pane p-5">
          <SummaryFailed />
        </div>
      </GalleryState>
      <GalleryState title="It is tried again" code="state=summaryFailed pending">
        <div className="box-border w-full max-w-170 bg-surface-pane p-5">
          <SummaryFailed pending />
        </div>
      </GalleryState>
      <GalleryState title="No room for the next message" code="state=full">
        <div className="flex w-180 flex-col bg-surface-pane p-3">
          <BotUserMessage
            botName="Iris"
            reach={GALLERY_REACH}
            delivery={{
              state: "waiting",
              for: { kind: "room", newest: true },
              kept: "computer",
              changeable: true,
            }}
            onAction={noopGalleryAction}
            botId="bot-iris"
            item={{
              ...GALLERY_MESSAGE,
              kind: "user_message",
              id: "ask",
              seq: 1,
              turnId: "ask",
              createdAt: 0,
              text: "Write the release notes for 0.2.0 from what was merged.",
              source: { kind: "trusted_device" },
            }}
          />
        </div>
        <BotDock>
          <BotDecisionCard
            botName="Iris"
            currentDeviceLabel="MacBook Pro"
            when="2m"
            onAnswer={noopGalleryAction}
            onStartFresh={noopGalleryAction}
            card={{
              id: "card-full",
              botId: "bot-iris",
              conversationId: "bot-iris",
              kind: "error",
              status: "pending",
              version: 1,
              payload: {
                title: "This conversation is full",
                summary:
                  "Iris could not sum up the older messages, so there is no room for a new one. Nothing was deleted.",
                cause: "context_full",
                retryItemId: "ask",
              },
              createdAt: 1_000,
              updatedAt: 1_000,
            }}
          />
        </BotDock>
      </GalleryState>
    </>
  );
}

export const botReplySummaryEntries = {
  "bot-reply-summary": { covers: [], render: BotReplySummaryGallery },
} satisfies GalleryGroup;
