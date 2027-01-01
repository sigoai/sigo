// The rows of a Bot's conversation on the phone.
import {
  aroundAnswer,
  isStoppedReply,
  isToldByMessage,
  messageKey,
  toldActivity,
  withOutgoing,
  withTimed,
  type TurnProgress,
  type BotConversationItem,
  type BotDecisionCardView,
  type OutgoingMessage,
  type OutgoingRow,
} from "@sigo/bots/contract";

import type { RoutineSelection } from "./bot-routine-conversation.tsx";

export type BotTimelineItem =
  | {
      readonly kind: "report";
      readonly id: string;
      readonly selection: RoutineSelection;
      readonly createdAt: number;
      readonly preview: string;
    }
  | BotConversationItem
  | OutgoingRow
  | { readonly kind: "live_reply"; readonly id: string; readonly turnId: string };

/** A message keeps its row when it arrives. */
export function timelineKey(item: BotTimelineItem): string {
  return item.kind === "user_message" ? messageKey(item) : item.id;
}

/** The rows of the conversation, with the answer that is being written above what is answered after it. */
export function botTimelineItems(
  items: readonly BotConversationItem[],
  cardsById: ReadonlyMap<string, BotDecisionCardView>,
  /** The turn whose answer is being written and is not in `items` yet. */
  liveTurnId: string | undefined,
  progress: TurnProgress,
  reports: readonly RoutineSelection[] = [],
  outgoing: readonly OutgoingMessage[] = [],
): readonly BotTimelineItem[] {
  const visible = items.filter((item, index) => {
    // It stands under the answer.
    if (isStoppedReply(items[index - 1], item)) return false;
    if (item.kind === "activity_summary") {
      const { steps, remembered } = toldActivity(item.entries);
      return steps.length + remembered.length > 0;
    }
    if (item.kind !== "decision_card") return true;
    const card = cardsById.get(item.cardId);
    // What waits stands in the card at the bottom; in the text it only leaves its line.
    return (
      card !== undefined &&
      (card.status !== "pending" || card.kind === "delivery") &&
      !isToldByMessage(card)
    );
  });
  const said = withTimed(
    visible,
    reports.flatMap((selection) =>
      selection.hit.state.kind === "reported"
        ? [
            {
              kind: "report" as const,
              id: "report:" + selection.hit.id,
              selection,
              preview: selection.hit.state.report.trim().split(/\r?\n/, 1)[0] ?? "",
              createdAt: selection.hit.createdAt,
            },
          ]
        : [],
    ),
  );
  const { above, below } = aroundAnswer(withOutgoing(said, outgoing), progress);
  return liveTurnId === undefined
    ? [...above, ...below]
    : [...above, { kind: "live_reply", id: `live:${liveTurnId}`, turnId: liveTurnId }, ...below];
}
