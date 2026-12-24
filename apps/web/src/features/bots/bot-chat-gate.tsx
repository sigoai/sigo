import { Link } from "@tanstack/react-router";

import { Button, buttonVariants, cn, Skeleton } from "../../ui/index.ts";
import { useRestoredFallback } from "../shell/restore-location.ts";
import { BOT_STATUS_CARD } from "./bot-chat-cards.tsx";

export interface BotChatFailure {
  readonly kind?: string | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly retryable?: boolean | undefined;
}

/**
 * Loading and load-failure states for the Bot conversation view.
 */
export function BotChatGate({
  environmentId: _environmentId,
  loading,
  failure,
  onRetry,
}: {
  readonly environmentId: string;
  readonly loading: boolean;
  readonly failure: BotChatFailure | undefined;
  readonly onRetry: () => void;
}) {
  useRestoredFallback(!loading && failure?.kind === "not_found");
  if (loading) {
    return (
      <main
        aria-label="Loading Bot session"
        className={cn(
          BOT_STATUS_CARD,
          "col-span-full row-span-full items-center justify-center gap-3 p-8",
        )}
      >
        <Skeleton className="h-8 w-48 rounded-capsule" />
        <Skeleton className="h-4 w-72" />
      </main>
    );
  }

  const title = failure?.title ?? "Could not load the Bot conversation";
  return (
    <main
      data-slot={failure?.kind === "not_found" ? "bot-not-found" : "bot-conversation-error"}
      aria-label={title}
      className={cn(
        BOT_STATUS_CARD,
        "col-span-full row-span-full items-center justify-center gap-3 p-8 text-center",
      )}
    >
      <h1 className="m-0 text-title font-semibold text-fg">{title}</h1>
      {failure && <p className="m-0 text-body text-fg-muted">{failure.description}</p>}
      <div className="flex flex-wrap justify-center gap-2">
        {failure?.retryable && (
          <Button type="button" variant="secondary" onClick={onRetry}>
            Try again
          </Button>
        )}
        <Link
          to="/"
          className={cn(buttonVariants({ variant: "secondary" }), "text-fg! no-underline")}
        >
          Back to My computers
        </Link>
      </div>
    </main>
  );
}
