import type { BotDecisionCardView } from "@sigo/bots/contract";
import { ChevronRight } from "lucide-react";

export interface DecisionOriginProps {
  readonly origin: BotDecisionCardView["origin"];
  readonly onOpenOutside?: ((id: string) => void) | undefined;
}

/** Both names come from the chat app. Keep the entire source visible and isolate each name. */
export function DecisionOrigin({ origin, onOpenOutside }: DecisionOriginProps) {
  if (!origin) return null;
  const label = (
    <>
      Asked by <bdi>{origin.speaker}</bdi> in <bdi>{origin.sourceLabel}</bdi>
    </>
  );
  if (!onOpenOutside)
    return <span className="text-label wrap-anywhere text-fg-muted">{label}</span>;
  return (
    <button
      type="button"
      onClick={() => onOpenOutside(origin.conversationId)}
      className="flex min-w-0 cursor-pointer items-center gap-1 self-start rounded-row border-0 bg-transparent p-0 text-left text-label text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <span className="min-w-0 wrap-anywhere">{label}</span>
      <ChevronRight aria-hidden="true" className="size-3 flex-none" />
    </button>
  );
}
