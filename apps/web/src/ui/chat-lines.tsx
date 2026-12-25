import { ChatLineKind, type ChatFileChange, type ChatLine } from "@sigo/daemon-protocol";

import { cn } from "./lib/utils.ts";

// Files and lines a conversation and a request card both show. No Markdown here, so the first page stays light.

/** A file on the terminal's computer; `diff` shows what changed in it. */
export interface ChatOpenFile {
  readonly file: string;
  readonly line?: number | undefined;
  readonly diff?: boolean | undefined;
}

export type OpenChatFile = (file: ChatOpenFile) => void;

/** `+18 −4`. */
export function ChatDiffCounts({
  added,
  removed,
}: {
  readonly added: number;
  readonly removed: number;
}) {
  return (
    <span className="flex-none tabular-nums">
      <span className="text-fg-diff-added">+{added}</span>{" "}
      <span className="text-fg-diff-removed">{`−${removed}`}</span>
    </span>
  );
}

export const QUIET_BUTTON =
  "flex-none cursor-pointer rounded-row border-0 bg-transparent text-body text-fg-muted hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none";

/** A file with what changed in it; it opens there where something can show it. */
export function ChangedFile({
  file: { path, file, added, removed },
  onOpenFile,
}: {
  readonly file: ChatFileChange;
  readonly onOpenFile?: OpenChatFile | undefined;
}) {
  const slash = path.lastIndexOf("/");
  const look = "flex min-h-7.5 w-full items-center gap-2 px-2.5 text-left text-body text-fg-subtle";
  const words = (
    <>
      <span className="flex-none text-fg">{path.slice(slash + 1)}</span>
      <span className="min-w-0 truncate">{path.slice(0, Math.max(0, slash))}</span>
      <ChatDiffCounts added={added} removed={removed} />
    </>
  );
  return onOpenFile && file ? (
    <button
      type="button"
      onClick={() => onOpenFile({ file, diff: true })}
      className={cn(QUIET_BUTTON, look)}
    >
      {words}
    </button>
  ) : (
    <div className={look}>{words}</div>
  );
}

const ADDED = { sign: "+", row: "bg-fill-diff-added", mark: "text-fg-diff-added" };
const REMOVED = { sign: "−", row: "bg-fill-diff-removed", mark: "text-fg-diff-removed" };
const signOf = (kind: ChatLineKind) =>
  kind === ChatLineKind.ADDED ? ADDED : kind === ChatLineKind.REMOVED ? REMOVED : undefined;

/** Lines in monospace on a faint ground. They wrap, so nothing is cut off at the side. */
export function ChatLines({
  lines,
  label,
}: {
  readonly lines: readonly ChatLine[];
  readonly label: string;
}) {
  const signs = lines.some(({ kind }) => signOf(kind));
  return (
    <div
      role="region"
      aria-label={label}
      className="rounded-row bg-fill-faint py-2.5 font-mono text-body-sm leading-4.75 text-fg"
    >
      {lines.map(({ text, number, kind }, index) => {
        const sign = signOf(kind);
        return (
          <div
            // oxlint-disable-next-line react/no-array-index-key -- the lines of one fixed text, so order is identity
            key={index}
            className={cn(
              "flex min-h-4.75 px-3.5",
              sign?.row,
              kind === ChatLineKind.HEAD && "text-fg-muted",
              kind === ChatLineKind.QUIET && "text-fg-subtle",
            )}
          >
            {number > 0 && (
              <span aria-hidden="true" className="w-8.5 flex-none text-fg-muted">
                {number}
              </span>
            )}
            {signs && kind !== ChatLineKind.HEAD && (
              <span aria-hidden="true" className={cn("w-4 flex-none", sign?.mark)}>
                {sign?.sign}
              </span>
            )}
            <span className="min-w-0 flex-1 wrap-anywhere whitespace-pre-wrap">{text}</span>
          </div>
        );
      })}
    </div>
  );
}
