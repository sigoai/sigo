import type { ChatEntry } from "@sigo/conversations/headless";
import { useState } from "react";

import {
  CHAT_TOOL_ROW_ACTION,
  CHAT_TOOL_ROW_CLASS,
  ChatDiffCounts,
  ChatRowChevron,
  type ChatToolOpen,
} from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";

/**
 * The files a finished turn changed, after its last message (decision 0117): `2 files changed +18 −4`, opening to one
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
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className={cn(CHAT_TOOL_ROW_CLASS, CHAT_TOOL_ROW_ACTION, expanded && "text-fg-muted")}
      >
        <span className="flex-none">
          {count === 1 ? "1 file changed" : `${count} files changed`}
        </span>
        <ChatDiffCounts added={entry.added} removed={entry.removed} />
        <ChatRowChevron open={expanded} />
      </button>
      {expanded && (
        <ul className="m-0 ml-3 flex list-none flex-col gap-1 p-0">
          {entry.files.map((file) => {
            const open = onOpenFile && file.open;
            const body = (
              <>
                <span className="min-w-0 truncate font-mono">{file.path}</span>
                <ChatDiffCounts added={file.added} removed={file.removed} />
              </>
            );
            return (
              <li key={file.path}>
                {open ? (
                  <button
                    type="button"
                    onClick={() => onOpenFile(open)}
                    className={cn(CHAT_TOOL_ROW_CLASS, CHAT_TOOL_ROW_ACTION)}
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
