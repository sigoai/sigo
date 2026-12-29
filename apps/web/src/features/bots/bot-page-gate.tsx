import type { ComponentProps } from "react";

import {
  BotChatFailed,
  BotChatLoading,
  botFailureTitle,
  type BotChatFailure,
} from "./bot-chat-gate.tsx";
import { BotHomeSkeleton } from "./bot-home-card.tsx";
import { BotPageLayout } from "./bot-page-layout.tsx";

/** The Bot's page while there is no Bot to show on it: it loads, or it says why not and what to do. */
export function BotPageGate({
  page,
  failure,
  homeOpen,
  onRetry,
}: {
  readonly page: Pick<
    ComponentProps<typeof BotPageLayout>,
    "open" | "tab" | "onOpenChange" | "onOpenTab" | "notRead" | "panelHost"
  >;
  /** Set when the page did not load. `of` says why, as far as that is known. */
  readonly failure: { readonly of: BotChatFailure | undefined } | undefined;
  readonly homeOpen: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <BotPageLayout
      {...page}
      label={failure ? botFailureTitle(failure.of) : "Loading Bot session"}
      title={null}
      home={failure ? undefined : homeOpen ? <BotHomeSkeleton /> : null}
      homeLabel={failure ? "Bot home" : "Loading Bot home"}
    >
      {failure ? <BotChatFailed failure={failure.of} onRetry={onRetry} /> : <BotChatLoading />}
    </BotPageLayout>
  );
}
