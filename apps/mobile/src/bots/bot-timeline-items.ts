// The rows of a Bot's conversation on the phone.
import {
  aroundAnswer,
  messageKey,
  timelineItems,
  withOutgoing,
  withTimed,
  type TurnProgress,
  type BotConversationItem,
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

/** A message keeps its row when it arrives, and when it is canceled. */
export function timelineKey(item: BotTimelineItem): string {
  return item.kind === "report" || item.kind === "outgoing" || item.kind === "live_reply"
    ? item.id
    : messageKey(item);
}

/** The rows of the conversation, with the answer that is being written above what is answered after it. */
export function botTimelineItems(
  items: readonly BotConversationItem[],
  shown: Parameters<typeof timelineItems>[1],
  /** The turn whose answer is being written and is not in `items` yet. */
  liveTurnId: string | undefined,
  progress: TurnProgress,
  reports: readonly RoutineSelection[] = [],
  outgoing: readonly OutgoingMessage[] = [],
): readonly BotTimelineItem[] {
  const said = withTimed(
    timelineItems(items, shown),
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
