import {
  attachmentSize,
  cutAttachmentName,
  missingBytesReason,
  pictureFact,
  pictureSize,
  type BotAttachment,
  type BotAttachmentData,
  type BotPicture,
  type SkippedAttachmentLine,
} from "@sigo/bots/contract";
import type { ShownPicture } from "@sigo/bots/headless";
import { ArrowDownToLine, ChevronLeft, ChevronRight, File, X } from "lucide-react";
import { useRef, type KeyboardEvent, type ReactNode, type Ref } from "react";

import { Dialog, DialogClose, DialogContent, DialogTitle } from "./dialog.tsx";
import { useBlobSource } from "./lib/use-blob-source.ts";
import { cn } from "./lib/utils.ts";

// The images and files of one message with a Bot (BotAttachments board, decision 0237). Only an image is drawn. A file
// is only saved, so an SVG or a web page runs nowhere in Sigo.

/** At the side of whoever wrote. */
export type MessageSide = "start" | "end";

/** Characters of a name before its middle is cut out. */
const NAME = 30;
/** The place of a picture that is alone. The height is for the long screenshot of a phone. */
const ALONE = { width: 320, height: 400 };

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

const TOOL = cn(
  "grid size-7 flex-none cursor-pointer place-items-center rounded-row border-0 bg-transparent p-0 text-fg-muted hover:bg-fill-hover hover:text-fg",
  FOCUS,
);

function PictureBytes({
  picture: { data, mediaType },
  name,
  className,
}: {
  readonly picture: BotAttachmentData;
  readonly name: string;
  readonly className: string;
}) {
  const image = useBlobSource(data, mediaType);
  return <img ref={image} alt={name} draggable={false} className={className} />;
}

export function MessagePictures({
  count,
  side,
  children,
}: {
  readonly count: number;
  readonly side: MessageSide;
  readonly children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={count === 1 ? "1 picture" : `${String(count)} pictures`}
      data-slot="message-pictures"
      className={cn(
        "flex max-w-full flex-wrap gap-1.5",
        // Three squares in a row.
        count > 1 && "w-102",
        side === "end" && "justify-end",
      )}
    >
      {children}
    </div>
  );
}

/** Its place comes from the record, so nothing moves when the picture comes. */
export function PictureTile({
  ref,
  picture,
  alone,
  shown: { data, failed, retry },
  missing,
  onOpen,
}: {
  readonly ref?: Ref<HTMLDivElement>;
  readonly picture: BotPicture;
  readonly alone: boolean;
  readonly shown: ShownPicture;
  /** Why it cannot be read now. */
  readonly missing: string | undefined;
  readonly onOpen: () => void;
}) {
  const { name, kind } = picture;
  const { width, height } = pictureSize(kind, ALONE);
  return (
    <div
      ref={ref}
      data-slot="message-picture"
      className={cn(
        "relative max-w-full flex-none overflow-hidden rounded-card bg-fill-regular",
        !alone && "size-33",
      )}
      style={alone ? { width, aspectRatio: `${String(width)} / ${String(height)}` } : undefined}
    >
      {data ? (
        <button
          type="button"
          aria-label={`Open ${name}`}
          onClick={onOpen}
          className="group/picture block size-full cursor-zoom-in border-0 bg-surface-ground p-0 outline-none after:absolute after:inset-0 after:rounded-card after:ring-[0.5px] after:ring-line after:ring-inset focus-visible:after:ring-2 focus-visible:after:ring-line-focus"
        >
          <PictureBytes
            picture={data}
            name=""
            className="block size-full object-cover object-top"
          />
        </button>
      ) : failed && !missing ? (
        <button
          type="button"
          onClick={retry}
          className={cn(
            "flex size-full cursor-pointer flex-col items-center justify-center rounded-card border-0 bg-transparent p-2.5 text-center text-label text-fg hover:bg-fill-hover focus-visible:ring-inset",
            FOCUS,
          )}
        >
          <span className="sr-only">{`Try again with ${name}`}</span>
          <bdi aria-hidden="true" className="max-w-full truncate font-medium">
            {name}
          </bdi>
          <span aria-hidden="true" className="max-w-full text-balance text-fg-muted">
            Did not load. Try again
          </span>
        </button>
      ) : (
        <div
          role="img"
          aria-label={missing ? `${name}. ${missing}` : name}
          className="flex size-full flex-col items-center justify-center p-2.5 text-center text-label text-fg"
        >
          <bdi className="max-w-full truncate font-medium">{name}</bdi>
          {missing && <span className="max-w-full text-balance text-fg-muted">{missing}</span>}
        </div>
      )}
    </div>
  );
}

export type FileSaving = "idle" | "saving" | "failed";

/** A press saves it. It is never opened here. The cross asks before it removes it. */
export function FileRow({
  file,
  saving,
  onSave,
  onRemove,
}: {
  readonly file: BotAttachment;
  readonly saving: FileSaving;
  /** Without it the bytes cannot be read now. */
  readonly onSave: (() => void) | undefined;
  /** Opens the question. Without it nothing can be removed here or now. */
  readonly onRemove?: (() => void) | undefined;
}) {
  const { name, size } = file;
  const reason = missingBytesReason(file);
  const fact = {
    idle: reason ?? attachmentSize(size),
    saving: "Saving\u2026",
    failed: "Not saved. Try again",
  };
  return (
    <div
      data-slot="message-file"
      className="group/file box-border flex w-80 max-w-full items-center rounded-card bg-fill-regular text-fg"
    >
      <button
        type="button"
        title={name}
        disabled={!onSave}
        aria-busy={saving === "saving" || undefined}
        onClick={saving === "saving" ? undefined : onSave}
        className={cn(
          "flex min-h-12 min-w-0 flex-1 items-center gap-2.5 rounded-card border-0 bg-transparent py-1.5 pl-3.5 text-left text-fg enabled:cursor-pointer enabled:hover:bg-fill-hover",
          onRemove ? "pr-1.5" : "pr-3.5",
          FOCUS,
        )}
      >
        <File aria-hidden="true" className="size-4 flex-none text-fg-muted" strokeWidth={1.7} />
        {/* The whole name and what a press does; the eye gets a name that is cut. */}
        <span className="sr-only">
          {reason ? `${name}. ${reason}` : `Save ${name}, ${attachmentSize(size)}`}
        </span>
        <span aria-hidden="true" className="flex min-w-0 flex-1 flex-col">
          <bdi className="truncate text-body">{cutAttachmentName(name, NAME)}</bdi>
          <span className="truncate text-label text-fg-muted">{fact[saving]}</span>
        </span>
        {onSave && (
          <ArrowDownToLine
            aria-hidden="true"
            className="size-4 flex-none text-fg-muted"
            strokeWidth={1.7}
          />
        )}
      </button>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${name}`}
          title="Remove…"
          onClick={onRemove}
          className={cn(
            TOOL,
            // Where nothing points at a row, it is always there.
            "mr-2 opacity-0 group-hover/file:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
          )}
        >
          <X aria-hidden="true" className="size-4" strokeWidth={1.7} />
        </button>
      )}
      <span role="status" className="sr-only">
        {saving === "idle" ? "" : `${name}: ${fact[saving]}`}
      </span>
    </div>
  );
}

/** What was not added, each as one quiet line under the message. */
export function SkippedAttachmentNotes({
  lines,
  side,
}: {
  readonly lines: readonly SkippedAttachmentLine[];
  readonly side: MessageSide;
}) {
  return lines.map(({ name, text }, index) => (
    // Two of them can be the same, and the lines of a message that was sent never change.
    <MessageNote key={`${name}:${String(index)}`} side={side} slot="message-skipped">
      <bdi>{name}</bdi> {text}
    </MessageNote>
  ));
}

/** One quiet line under what it is about. */
export function MessageNote({
  side,
  slot,
  children,
}: {
  readonly side: MessageSide;
  readonly slot: string;
  readonly children: ReactNode;
}) {
  return (
    <p
      data-slot={slot}
      className={cn(
        "m-0 max-w-[82%] text-label text-pretty wrap-anywhere text-fg-subtle",
        side === "end" && "mr-4 text-right",
      )}
    >
      {children}
    </p>
  );
}

/** One picture in full, over the window (rule M19). The arrow keys go to the others of its message. */
export function PictureViewer({
  picture,
  position,
  count,
  original,
  preview,
  online,
  onStep,
  onSave,
  onRemove,
  onClose,
}: {
  readonly picture: BotPicture;
  /** From 0. */
  readonly position: number;
  readonly count: number;
  readonly original: ShownPicture;
  /** Stands in its place until the original is there. */
  readonly preview: BotAttachmentData | undefined;
  readonly online: boolean;
  readonly onStep: (by: 1 | -1) => void;
  readonly onSave: (data: BotAttachmentData) => void;
  /** Opens the question. */
  readonly onRemove: () => void;
  readonly onClose: () => void;
}) {
  const { name, kind } = picture;
  const { data } = original;
  const content = useRef<HTMLDivElement>(null);
  const opener = useRef<Element>(null);
  const bytes = data ?? preview;
  const ratio = kind.width / kind.height;
  function onKeyDown(event: KeyboardEvent) {
    if (count < 2 || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    onStep(event.key === "ArrowRight" ? 1 : -1);
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        ref={content}
        data-slot="picture-viewer"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          opener.current = document.activeElement;
          content.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
        }}
        close={false}
        aria-describedby={undefined}
        onKeyDown={onKeyDown}
        overlayClassName="bg-fill-scrim/40"
        className="flex flex-col gap-0 overflow-hidden bg-surface-popover p-0 sm:w-fit sm:max-w-[calc(100%-2rem)] sm:min-w-120"
      >
        <div className="flex h-11 flex-none items-center gap-2 pr-2 pl-4 text-body">
          <DialogTitle className="m-0 min-w-0 truncate text-body leading-5 font-semibold">
            <bdi>{name}</bdi>
          </DialogTitle>
          <span className="flex-none text-fg-subtle max-sm:hidden">{pictureFact(picture)}</span>
          <span className="flex-1" />
          {count > 1 && (
            <>
              <button
                type="button"
                aria-label="Previous picture"
                title="Previous (←)"
                onClick={() => onStep(-1)}
                className={TOOL}
              >
                <ChevronLeft aria-hidden="true" className="size-4" strokeWidth={1.8} />
              </button>
              <span role="status" className="flex-none text-fg-muted tabular-nums">
                {`${String(position + 1)} of ${String(count)}`}
              </span>
              <button
                type="button"
                aria-label="Next picture"
                title="Next (→)"
                onClick={() => onStep(1)}
                className={TOOL}
              >
                <ChevronRight aria-hidden="true" className="size-4" strokeWidth={1.8} />
              </button>
            </>
          )}
          <button
            type="button"
            disabled={!data}
            onClick={() => data && onSave(data)}
            className={cn(
              "ml-2 h-7 flex-none cursor-pointer rounded-capsule border-0 bg-fill-regular px-3.5 text-body font-medium text-fg hover:bg-fill-strong disabled:cursor-default disabled:text-fg-disabled disabled:hover:bg-fill-regular",
              FOCUS,
            )}
          >
            Save
          </button>
          <button
            type="button"
            disabled={!online}
            onClick={onRemove}
            className={cn(
              "h-7 flex-none cursor-pointer rounded-capsule border-0 bg-transparent px-2.5 text-body font-medium text-fg-muted hover:bg-fill-hover hover:text-fg disabled:cursor-default disabled:bg-transparent disabled:text-fg-disabled",
              FOCUS,
            )}
          >
            Remove…
          </button>
          <DialogClose aria-label="Close" title="Close (esc)" className={TOOL}>
            <X aria-hidden="true" className="size-3.5" strokeWidth={2.2} />
          </DialogClose>
        </div>
        <figure className="m-0 flex min-h-0 flex-1 flex-col items-center gap-2 px-4 pt-1 pb-4">
          {/* Fitted, and never made larger than it is. */}
          <div
            className="max-w-full overflow-hidden rounded-row bg-surface-ground ring-[0.5px] ring-line"
            style={{
              width: `min(${String(kind.width)}px, 100vw - 4rem, (100dvh - 8rem) * ${String(ratio)})`,
              aspectRatio: String(ratio),
            }}
          >
            {bytes && (
              <PictureBytes
                key={picture.id}
                picture={bytes}
                name={name}
                className="block size-full object-contain"
              />
            )}
          </div>
          {!data && (original.failed || !online) && (
            <figcaption role="status" className="flex items-center gap-2 text-label text-fg-muted">
              {online ? "The full picture did not load." : "The computer is offline."}
              {online && (
                <button
                  type="button"
                  onClick={original.retry}
                  className={cn(
                    "h-6 cursor-pointer rounded-capsule border-0 bg-fill-regular px-2.5 text-label font-medium text-fg hover:bg-fill-strong",
                    FOCUS,
                  )}
                >
                  Try again
                </button>
              )}
            </figcaption>
          )}
        </figure>
      </DialogContent>
    </Dialog>
  );
}
