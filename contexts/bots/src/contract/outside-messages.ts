import type { BotAttachment, SkippedAttachment } from "./attachments.ts";
import { botReplyText, type BotActivityEntry } from "./bot-summary-schemas.ts";
import type { BotConversationTranscript } from "./bot-wire-schemas.ts";

export type OutsideMessage =
  | { readonly id: string; readonly kind: "notice"; readonly text: string }
  | {
      readonly id: string;
      readonly kind: "message";
      readonly speaker: string;
      readonly bot: boolean;
      readonly createdAt: number;
      /** Can be empty when something came with the message. */
      readonly text: string;
      readonly attachments: readonly BotAttachment[];
      readonly skippedAttachments: readonly SkippedAttachment[];
      readonly activity: readonly string[];
      readonly working: string | undefined;
    };

function activityLines(entries: readonly BotActivityEntry[]) {
  return entries.flatMap((entry) => (entry.kind === "tool_activity" ? [entry.summary] : []));
}

/** Only public conversation items are rendered. Decision references never disclose the owner's cards. */
export function outsideMessages(
  transcript: BotConversationTranscript,
  botName: string,
): readonly OutsideMessage[] {
  const rows: OutsideMessage[] = [];
  const activity = new Map<string, string[]>();
  for (const item of transcript.items) {
    if (item.kind === "user_message") {
      rows.push({
        id: item.id,
        kind: "message",
        speaker: item.speaker ?? "Someone",
        bot: false,
        createdAt: item.createdAt,
        text: item.text,
        attachments: item.attachments ?? [],
        skippedAttachments: item.skippedAttachments ?? [],
        activity: [],
        working: undefined,
      });
    } else if (item.kind === "system_notice") {
      rows.push({ id: item.id, kind: "notice", text: item.text });
    } else if (item.kind === "activity_summary") {
      activity.set(item.turnId, activityLines(item.entries));
    } else if (item.kind === "assistant_message") {
      const reads = item.parts.flatMap((part) =>
        part.kind === "activity" ? activityLines(part.entries) : [],
      );
      rows.push({
        id: item.id,
        kind: "message",
        speaker: botName,
        bot: true,
        createdAt: item.createdAt,
        text: botReplyText(item.parts),
        attachments: item.attachments ?? [],
        skippedAttachments: item.skippedAttachments ?? [],
        activity: [...new Set([...(activity.get(item.turnId) ?? []), ...reads])],
        working: undefined,
      });
      activity.delete(item.turnId);
    }
  }
  const active = transcript.activeTurn;
  if (
    active &&
    !transcript.items.some(
      (item) => item.kind === "assistant_message" && item.turnId === active.turnId,
    )
  ) {
    const status = active.parts.find((part) => part.kind === "status");
    const reads = active.parts.flatMap((part) =>
      part.kind === "activity" ? activityLines(part.entries) : [],
    );
    rows.push({
      id: `working:${active.turnId}`,
      kind: "message",
      speaker: botName,
      bot: true,
      createdAt: active.startedAt,
      text: botReplyText(active.parts),
      attachments: [],
      skippedAttachments: [],
      activity: reads,
      working:
        status?.status === "tool" && status.toolName
          ? status.toolName
          : status?.status === "writing"
            ? "Writing…"
            : "Thinking…",
    });
  }
  return rows;
}
