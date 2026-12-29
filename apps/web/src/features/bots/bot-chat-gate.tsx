import { Link } from "@tanstack/react-router";

import { Button, buttonVariants, cn } from "../../ui/index.ts";
import { BotHomeSkeleton } from "./bot-home-card.tsx";
import { BotPageLayout, type BotPageFrame } from "./bot-page-layout.tsx";

export interface BotChatFailure {
  readonly kind?: string | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly retryable?: boolean | undefined;
}

function botFailureTitle(failure: BotChatFailure | undefined): string {
  return failure?.title ?? "This conversation did not load";
}

/** The shape of a conversation while it loads (DeskBotChat `state=loading`). */
export function BotChatLoading() {
  const bar = "h-2.5 animate-pulse rounded-capsule bg-fill-faint motion-reduce:animate-none";
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading the conversation"
      className="mx-auto flex w-full max-w-180 min-w-0 flex-1 flex-col justify-end gap-5.5 px-5 pt-5 pb-6"
    >
      <span className={cn(bar, "h-10.5 w-2/5 self-end rounded-bubble")} />
      <span className="flex flex-col gap-3">
        <span className={cn(bar, "w-11/12")} />
        <span className={cn(bar, "w-2/5")} />
      </span>
      <span className={cn(bar, "h-45 rounded-panel")} />
    </div>
  );
}

/** There is no conversation to show: the page says why and what to do. */
export function BotChatFailed({
  failure,
  onRetry,
}: {
  readonly failure: BotChatFailure | undefined;
  readonly onRetry: () => void;
}) {
  return (
    <div
      data-slot={failure?.kind === "not_found" ? "bot-not-found" : "bot-conversation-error"}
      className="flex flex-1 flex-col items-center justify-center px-8 pb-11 text-center"
    >
      <h2 className="m-0 text-title-lg font-semibold text-fg">{botFailureTitle(failure)}</h2>
      {failure?.description && (
        <p className="m-0 mt-1 max-w-[52ch] text-body-lg text-pretty text-fg-muted">
          {failure.description}
        </p>
      )}
      <div className="mt-4">
        {failure?.retryable ? (
          <Button type="button" variant="primary" onClick={onRetry}>
            Try again
          </Button>
        ) : (
          <Link to="/" className={cn(buttonVariants({ variant: "primary" }), "no-underline")}>
            Back to My computers
          </Link>
        )}
      </div>
    </div>
  );
}

/** The page while there is no Bot to show: it loads, or it says why there is none. */
export function BotPageGate({
  page,
  failed,
  failure,
  onRetry,
}: {
  readonly page: BotPageFrame;
  readonly failed: boolean;
  readonly failure: BotChatFailure | undefined;
  readonly onRetry: () => void;
}) {
  return (
    <BotPageLayout
      {...page}
      label={failed ? botFailureTitle(failure) : "Loading Bot session"}
      title={null}
      home={failed ? undefined : page.open ? <BotHomeSkeleton /> : null}
      homeLabel={failed ? "Bot home" : "Loading Bot home"}
    >
      {failed ? <BotChatFailed failure={failure} onRetry={onRetry} /> : <BotChatLoading />}
    </BotPageLayout>
  );
}
