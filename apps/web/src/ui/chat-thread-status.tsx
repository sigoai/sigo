import { MessageSquare, SquareTerminal, TriangleAlert } from "lucide-react";

import { Button } from "./button.tsx";
import { cn } from "./lib/utils.ts";

// ChatThread's stand-ins for the message list (decision 0091): loading skeleton and the centred status message.

/** First page loading: a conversation-shaped skeleton, bottom-aligned like the list (decision 0091). */
export function ChatSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading conversation"
      className="mx-auto box-border flex min-h-0 w-full max-w-180 flex-1 flex-col justify-end gap-3.5 px-5 pt-4 pb-3.5"
    >
      <div className="h-9 w-[46%] self-end rounded-bubble bg-fill-faint" />
      <div className="flex flex-col gap-2">
        <div className="h-3 w-[92%] rounded-inner bg-fill-faint" />
        <div className="h-3 w-[84%] rounded-inner bg-fill-faint" />
        <div className="h-3 w-[58%] rounded-inner bg-fill-faint" />
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="h-5 w-[44%] rounded-row bg-fill-faint" />
        <div className="h-5 w-[36%] rounded-row bg-fill-faint" />
      </div>
      <div className="h-9 w-[30%] self-end rounded-bubble bg-fill-faint" />
      <div className="flex flex-col gap-2">
        <div className="h-3 w-[88%] rounded-inner bg-fill-faint" />
        <div className="h-3 w-[40%] rounded-inner bg-fill-faint" />
      </div>
    </div>
  );
}

const STATUS_NOTICES = {
  notStarted: {
    Icon: MessageSquare,
    title: "No conversation yet",
    detail: "Messages you send here start one in this terminal.",
  },
  unavailable: {
    Icon: SquareTerminal,
    title: "Chat isn't available for this terminal",
    detail: "The terminal view still works.",
  },
  error: {
    Icon: TriangleAlert,
    title: "Couldn't load this conversation",
    detail: "Reading the transcript failed. The terminal is unaffected.",
  },
} as const;

/** One centred message when Chat cannot show a conversation, then the way forward (decision 0091). */
export function ChatStatusNotice({
  status,
  detail,
  onRetry,
  onTerminal,
}: {
  status: keyof typeof STATUS_NOTICES;
  detail: string | undefined;
  onRetry: (() => void) | undefined;
  onTerminal: () => void;
}) {
  const notice = STATUS_NOTICES[status];
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-10 py-6 text-center"
    >
      <div className="grid size-10 place-items-center rounded-capsule bg-fill-faint">
        <notice.Icon
          aria-hidden="true"
          strokeWidth={1.75}
          className={cn("size-4.5", status === "error" ? "text-danger" : "text-fg-muted")}
        />
      </div>
      <div className="flex max-w-90 flex-col gap-0.5">
        <span className="text-body leading-5 font-medium">{notice.title}</span>
        <span className="text-body-sm text-fg-subtle">{detail ?? notice.detail}</span>
      </div>
      {status !== "notStarted" && (
        <div className="mt-0.5 flex items-center gap-1">
          {status === "error" && onRetry && (
            <Button variant="secondary" size="small" className="h-7 px-3" onClick={onRetry}>
              Try again
            </Button>
          )}
          <Button variant="link" size="small" className="h-7 px-3" onClick={onTerminal}>
            Open in terminal
          </Button>
        </div>
      )}
    </div>
  );
}
