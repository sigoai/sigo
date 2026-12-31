import type { BotConversationItem } from "@sigo/bots/contract";
import { ChevronRight } from "lucide-react";

import { ReplyMarkdown } from "../../ui/code/reply-markdown.tsx";
import { MessageActions } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";

/** What the result of a Task says, where the owner asked for it (ADR-0116). Its name leads to the Task. */
export function TaskResultMessage({
  item,
  onOpenTask,
}: {
  readonly item: Extract<BotConversationItem, { readonly kind: "task_result" }>;
  readonly onOpenTask: (taskId: string) => void;
}) {
  return (
    <div data-slot="bot-task-result" className="group flex min-w-0 flex-col items-start gap-1.5">
      <ReplyMarkdown text={item.text} />
      <button
        type="button"
        onClick={() => onOpenTask(item.taskId)}
        className="-mx-1 flex max-w-full cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent px-1 py-0.5 text-label text-fg-subtle transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <span className="truncate">{item.title}</span>
        <ChevronRight aria-hidden="true" className="size-3 flex-none" />
      </button>
      <MessageActions onCopy={() => copyText(item.text, "Could not copy the message.")} />
    </div>
  );
}
