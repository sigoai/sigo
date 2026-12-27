import { ArrowDown } from "lucide-react";

import { cn } from "../../ui/index.ts";
import type { NewComments } from "./use-new-comments.ts";

/** Says that comments came in, since they never move the page (DeskTaskDetail board, `comment-arrived`). */
export function NewCommentsButton({
  news,
  onShow,
}: {
  readonly news: NewComments | undefined;
  readonly onShow: (commentId: string) => void;
}) {
  return (
    <div aria-live="polite">
      {news && (
        <button
          type="button"
          data-slot="new-comments"
          onClick={() => onShow(news.firstId)}
          className="pointer-events-auto flex h-7 cursor-pointer items-center gap-1.75 rounded-capsule border-0 bg-surface-popover px-3 text-label font-medium text-fg-on-popover tabular-nums shadow-overlay ring-1 ring-line-overlay outline-none hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <ArrowDown
            aria-hidden="true"
            className={cn("size-2.5", news.isAbove && "rotate-180")}
            strokeWidth={2.7}
          />
          {news.count === 1 ? "1 new comment" : `${String(news.count)} new comments`}
        </button>
      )}
    </div>
  );
}
