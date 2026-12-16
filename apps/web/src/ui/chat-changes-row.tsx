import type { ChatChangedFile, ChatEntry } from "@sigo/conversations/headless";

import { ChatDiffCounts, type ChatToolOpen } from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";

/**
 * The changes card after a finished turn (ChatThread board, decision 0150): `Edited 2 files +18 −4` with Undo on the
 * conversation's latest turn, then one row per file, its name in fg and its folder quieter; a file row opens its diff
 * in the file peek. Undo sends the agent a message asking it to restore the files.
 */
export function ChatChangesRow({
  entry,
  onOpenFile,
  onUndo,
}: {
  entry: Extract<ChatEntry, { kind: "changes" }>;
  onOpenFile?: ((open: ChatToolOpen) => void) | undefined;
  onUndo?: ((files: readonly ChatChangedFile[]) => void) | undefined;
}) {
  const count = entry.files.length;
  return (
    <section
      aria-label="Files changed in this turn"
      className="overflow-hidden rounded-card shadow-[inset_0_0_0_1px_var(--line-hair)]"
    >
      <div className="flex h-11 items-center gap-2 pr-2 pl-3.5 text-body-lg">
        <span className="flex-none text-fg">
          {count === 1 ? "Edited 1 file" : `Edited ${count} files`}
        </span>
        <span className="text-body">
          <ChatDiffCounts added={entry.added} removed={entry.removed} />
        </span>
        <span className="flex-1" />
        {entry.undo && onUndo && (
          <button
            type="button"
            onClick={() => onUndo(entry.files)}
            className="h-7 cursor-pointer rounded-capsule border-0 bg-transparent px-2.5 text-label font-medium text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
          >
            Undo
          </button>
        )}
      </div>
      <ul className="m-0 flex list-none flex-col p-0 py-1 shadow-[inset_0_1px_0_var(--line-hair)]">
        {entry.files.map((file) => (
          <li key={file.path}>
            <ChangedFileRow file={file} onOpenFile={onOpenFile} />
          </li>
        ))}
      </ul>
    </section>
  );
}

const ROW_CLASS = "flex h-7.5 w-full items-center gap-2 px-3.5 text-left text-body";

function ChangedFileRow({
  file,
  onOpenFile,
}: {
  file: ChatChangedFile;
  onOpenFile?: ((open: ChatToolOpen) => void) | undefined;
}) {
  const slash = file.path.lastIndexOf("/");
  const body = (
    <>
      <span className="flex-none text-fg">{file.path.slice(slash + 1)}</span>
      <span className="min-w-0 flex-1 truncate text-fg-subtle">{file.path.slice(0, slash)}</span>
      <ChatDiffCounts added={file.added} removed={file.removed} />
    </>
  );
  const open = onOpenFile && file.open;
  return open ? (
    <button
      type="button"
      aria-label={`${file.path}, ${file.added} added, ${file.removed} removed`}
      onClick={() => onOpenFile(open)}
      className={cn(
        ROW_CLASS,
        "cursor-pointer border-0 bg-transparent hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none focus-visible:ring-inset",
      )}
    >
      {body}
    </button>
  ) : (
    <div className={ROW_CLASS}>{body}</div>
  );
}
