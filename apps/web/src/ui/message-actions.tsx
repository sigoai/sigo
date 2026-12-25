import { Check, Copy } from "lucide-react";

import { cn } from "./lib/utils.ts";
import { useCopied, type CopyAction } from "./use-copied.ts";

/**
 * Copy under a Bot's message (decision 0102), shown while the message is hovered or holds focus. The row keeps its
 * height when hidden, so the list does not move under the pointer.
 */
export function MessageActions({ onCopy }: { readonly onCopy: CopyAction }) {
  const [copied, copy] = useCopied();
  return (
    <div
      data-slot="message-actions"
      className={cn(
        "flex h-7 items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100",
        // The check keeps the row shown until it goes back to Copy.
        copied && "opacity-100",
      )}
    >
      <button
        type="button"
        aria-label={copied ? "Copied" : "Copy message"}
        onClick={() => copy(onCopy)}
        className="flex size-7 cursor-pointer items-center justify-center rounded-row border-0 bg-transparent p-0 text-fg-subtle transition-colors hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        {copied ? (
          <Check aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
        ) : (
          <Copy aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
        )}
      </button>
    </div>
  );
}
