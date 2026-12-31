import {
  BotChatFailed,
  BotChatLoading,
  botFailureTitle,
  type BotChatFailure,
} from "./bot-chat-gate.tsx";
import { BotHomeSkeleton } from "./bot-home-card.tsx";
import { BotPageLayout, type BotPageFrame } from "./bot-page-layout.tsx";

/** The Bot's page while there is no Bot to show on it: it loads, or it says why not and what to do. */
export function BotPageGate({
  page,
  failure,
  onRetry,
}: {
  readonly page: BotPageFrame;
  /** Set when the page did not load. `of` says why, as far as that is known. */
  readonly failure: { readonly of: BotChatFailure | undefined } | undefined;
  readonly onRetry: () => void;
}) {
  return (
    <BotPageLayout
      {...page}
      label={failure ? botFailureTitle(failure.of) : "Loading Bot session"}
      title={undefined}
      home={failure ? undefined : page.open ? <BotHomeSkeleton /> : null}
      homeLabel={failure ? "Bot home" : "Loading Bot home"}
    >
      {failure ? <BotChatFailed failure={failure.of} onRetry={onRetry} /> : <BotChatLoading />}
    </BotPageLayout>
  );
}
