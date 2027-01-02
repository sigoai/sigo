// What a Bot's chat opens over itself: a live preview, one Outside conversation, and the changes of a result.
import { GONE_CONVERSATION_NOTICE, UNSENT_WORDS_BACK_NOTICE } from "@sigo/bots/contract";
import type { ReviewChangesRef } from "@sigo/bots/headless";
import { Text } from "react-native";

import { BotOutsidePage } from "./bot-outside-conversation.tsx";
import { LivePreviewModal } from "./live-preview-sheet.tsx";
import { LocalTaskChangesPage } from "./local-task-card.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { useLivePreview } from "./use-live-preview.ts";

export function BotChatOverlays({
  place,
  conv,
  livePreview,
  outside,
  changes,
  onCloseChanges,
}: {
  readonly place: { readonly service: URL; readonly environmentId: string };
  readonly conv: BotConversationActions;
  readonly livePreview: ReturnType<typeof useLivePreview>;
  readonly outside: {
    /** None is open. */
    readonly id: string | undefined;
    readonly offline: boolean;
    readonly computerName: string;
    readonly now: number;
    readonly onBack: () => void;
  };
  readonly changes: ReviewChangesRef | undefined;
  readonly onCloseChanges: () => void;
}) {
  const { bot, outsideConversations } = conv.state;
  const { id, ...page } = outside;
  return (
    <>
      <LivePreviewModal {...place} grant={livePreview.grant} onClose={livePreview.close} />
      {bot && id !== undefined && (
        <BotOutsidePage
          {...page}
          key={id}
          bot={bot}
          target={conv.target}
          conversation={conv.liveConversation}
          conversations={outsideConversations}
          saved={conv.savedOutside}
          id={id}
        />
      )}
      {changes && (
        <LocalTaskChangesPage
          target={conv.localTasks.target}
          changes={changes}
          onClose={onCloseChanges}
        />
      )}
    </>
  );
}

/** What a link could not show, in plain text above the message field. */
/** Why the field or the page is not what the person left or asked for. */
export function BotChatNotice({
  wordsBack = false,
  gone,
  link,
}: {
  readonly wordsBack?: boolean | undefined;
  /** The conversation that a link named. */
  readonly gone: boolean;
  /** What became of the decision that a link named. */
  readonly link: string | undefined;
}) {
  let text = gone ? GONE_CONVERSATION_NOTICE : link;
  if (wordsBack) text = UNSENT_WORDS_BACK_NOTICE;
  if (text === undefined) return null;
  return (
    <Text accessibilityLiveRegion="polite" className="px-[36px] pb-1.5 text-body text-fg-muted">
      {text}
    </Text>
  );
}
