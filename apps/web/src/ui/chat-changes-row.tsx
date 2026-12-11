import type { ChatEntry } from "@sigo/conversations/headless";
import { ChevronRight, File } from "lucide-react";
import { useState } from "react";

import { CHAT_TOOL_ROW_CLASS, type ChatToolOpen } from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";

function Counts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="flex flex-none gap-1.5 font-mono text-caption">
      <span className="text-fg-diff-added">+{added}</span>
      <span className="text-fg-diff-removed">{`−${removed}`}</span>
    </span>
  );
}

const ROW_ACTION =
  "cursor-pointer hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none";

/**
 * The files a finished turn changed, after its last message (decision 0113): `2 files changed +18 −4`, opening to one
 * row per file; a file row shows its changes in the file peek.
 */
export function ChatChangesRow({
  entry,
  onOpenFile,
}: {
  entry: Extract<ChatEntry, { kind: "changes" }>;
  onOpenFile?: ((open: ChatToolOpen) => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(false);
  const count = entry.files.length;
  return (
    <div className="flex flex-col gap-0.5">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className={cn(
          CHAT_TOOL_ROW_CLASS,
          ROW_ACTION,
          expanded ? "bg-fill-hover" : "bg-transparent",
        )}
      >
        <ChevronRight
          aria-hidden="true"
          strokeWidth={2}
          className={cn("size-2.5 flex-none text-fg-subtle", expanded && "rotate-90")}
        />
        <File aria-hidden="true" strokeWidth={1.5} className="size-3.25 flex-none text-fg-subtle" />
        <span className="flex-none">
          {count === 1 ? "1 file changed" : `${count} files changed`}
        </span>
        <Counts added={entry.added} removed={entry.removed} />
      </button>
      {expanded && (
        <ul className="m-0 ml-6.5 flex list-none flex-col gap-0.5 p-0">
          {entry.files.map((file) => {
            const open = onOpenFile && file.open;
            const body = (
              <>
                <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
                <Counts added={file.added} removed={file.removed} />
              </>
            );
            return (
              <li key={file.path}>
                {open ? (
                  <button
                    type="button"
                    onClick={() => onOpenFile(open)}
                    className={cn(CHAT_TOOL_ROW_CLASS, ROW_ACTION, "bg-transparent")}
                  >
                    {body}
                  </button>
                ) : (
                  <div className={CHAT_TOOL_ROW_CLASS}>{body}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
