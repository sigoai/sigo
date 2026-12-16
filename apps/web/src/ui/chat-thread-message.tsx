import { mentionParts, sentImages, type ChatEntry } from "@sigo/conversations/headless";
import { Check, Copy, File, ImageIcon } from "lucide-react";
import type * as React from "react";

import type { EntryRenderers } from "./chat-thread-types.ts";
import type { ChatToolOpen } from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";
import { useCopied } from "./use-copied.ts";

/**
 * A message's time and Copy (decision 0102), shown while the message is hovered or holds focus. The row keeps its
 * height when hidden, so the list does not move under the pointer.
 */
/**
 * A message the user sent (decisions 0089, 0090): the images it was sent with above it, as thumbnails that open in the
 * file peek, and its `@` file references as chips. Sent while the agent works and not in its transcript yet, it is
 * dimmed with nothing to act on (decision 0117); the board's 55% opacity reads 3.7:1 (WCAG 1.4.3), so a fainter bubble
 * and fg-muted text dim it instead.
 */
export function UserMessage({
  entry,
  onOpenFile,
  onCopy,
  renderImage,
}: { entry: Extract<ChatEntry, { kind: "user" }> } & Pick<
  EntryRenderers,
  "onOpenFile" | "onCopy" | "renderImage"
>) {
  const { images, text } = sentImages(entry.text);
  const open = entry.queued ? undefined : onOpenFile;
  const words = mentionParts(text).map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- the parts of one fixed text, so order is identity
      <FileChip key={index} path={part.mention} onOpenFile={open} />
    ),
  );
  return (
    <div className="group flex max-w-[78%] flex-col items-end gap-1 self-end">
      {images.length > 0 && (
        <div
          role="group"
          aria-label={images.length === 1 ? "1 image" : `${images.length} images`}
          className="mb-0.5 flex flex-wrap justify-end gap-1.5"
        >
          {images.map((path) => (
            <ImageThumbnail key={path} path={path} onOpenFile={open} renderImage={renderImage} />
          ))}
        </div>
      )}
      {entry.queued ? (
        <div className="rounded-bubble bg-fill-faint px-4 py-2.5 text-fg-muted">
          <span className="block text-caption">Queued</span>
          {words}
        </div>
      ) : (
        <>
          {text && <div className="rounded-bubble bg-fill-regular px-4 py-2.5">{words}</div>}
          <MessageActions text={entry.text} time={entry.time} onCopy={onCopy} side="end" />
        </>
      )}
    </div>
  );
}

/** The last part of a path, which a chip or thumbnail is named by. */
export function baseName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/u, "")
      .split(/[\\/]/u)
      .at(-1) || path
  );
}

/** An `@` file reference in a sent message (decision 0089): its name, the whole path on hover; opens in the file peek. */
function FileChip({
  path,
  onOpenFile,
}: {
  path: string;
  onOpenFile: ((open: ChatToolOpen) => void) | undefined;
}) {
  const look =
    "inline-flex h-5 items-center gap-1 rounded-inner bg-fill-strong px-1.5 align-top font-mono text-label text-fg";
  const content = (
    <>
      <File aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
      {baseName(path)}
    </>
  );
  return onOpenFile ? (
    <button
      type="button"
      title={path}
      onClick={() => onOpenFile({ file: path })}
      className={cn(
        look,
        "cursor-pointer border-0 hover:bg-fill-strong/80 focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
      )}
    >
      {content}
    </button>
  ) : (
    <span title={path} className={look}>
      {content}
    </span>
  );
}

/** An image a message was sent with (decision 0089): a thumbnail that opens it in the file peek. */
function ImageThumbnail({
  path,
  onOpenFile,
  renderImage,
}: {
  path: string;
  onOpenFile: ((open: ChatToolOpen) => void) | undefined;
  renderImage: ((path: string) => React.ReactNode) | undefined;
}) {
  const look =
    "relative grid h-24 w-38 flex-none place-items-center overflow-hidden rounded-row bg-surface-ground p-0 ring-[0.5px] ring-line-hair";
  // The icon stays under the image, so a thumbnail still loading, gone or unreadable shows it.
  const content = (
    <>
      <ImageIcon aria-hidden="true" className="size-5 text-fg-subtle" />
      {renderImage && <span className="absolute inset-0">{renderImage(path)}</span>}
    </>
  );
  return onOpenFile ? (
    <button
      type="button"
      aria-label={`Open image ${baseName(path)}`}
      title={path}
      onClick={() => onOpenFile({ file: path })}
      className={cn(
        look,
        "cursor-zoom-in border-0 focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
      )}
    >
      {content}
    </button>
  ) : (
    <div role="img" aria-label={`Image ${baseName(path)}`} title={path} className={look}>
      {content}
    </div>
  );
}

export function MessageActions({
  text,
  time,
  onCopy,
  side,
}: {
  text: string;
  time: string | undefined;
  onCopy: EntryRenderers["onCopy"];
  /** `end` under the user's bubble (time first), `start` under the agent's message (Copy first). */
  side: "start" | "end";
}) {
  const [copied, copy] = useCopied();
  if (!time && !onCopy) return null;
  const timeLabel = time && <span className="px-1.5">{time}</span>;
  return (
    <div
      data-slot="message-actions"
      className={cn(
        "flex h-7 items-center gap-0.5 text-label text-fg-subtle opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100",
        // The check keeps the row shown until it goes back to Copy.
        copied && "opacity-100",
        side === "end" && "flex-row-reverse",
      )}
    >
      {onCopy && (
        <button
          type="button"
          aria-label={copied ? "Copied" : "Copy message"}
          onClick={() => copy(() => onCopy(text))}
          className="flex size-7 cursor-pointer items-center justify-center rounded-row border-0 bg-transparent p-0 text-fg-subtle transition-colors hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          {copied ? (
            <Check aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
          ) : (
            <Copy aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
          )}
        </button>
      )}
      {timeLabel}
    </div>
  );
}
