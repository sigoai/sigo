import {
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  attachmentSize,
  cannotSeeImages,
} from "@sigo/bots/contract";
import { X } from "lucide-react";
import { useState, type DragEvent, type ReactNode } from "react";

import { FileImage } from "./chat-composer-images.tsx";
import { cn } from "./lib/utils.ts";
import type { ComposerImage } from "./use-composer-images.ts";

// What stands above the message field of a Bot (BotAttachments board, decision 0237): each image with its own way out,
// and one in trouble says why in its own place.

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-line-focus";
const SMALL_BUTTON = cn(
  "h-6 flex-none cursor-pointer rounded-capsule border-0 bg-fill-regular px-2.5 text-label font-medium whitespace-nowrap text-fg hover:bg-fill-strong",
  FOCUS,
);

export interface BotAttachmentTrayProps {
  readonly images: readonly ComposerImage[];
  /** While the computer is offline the images wait, and nothing about them can be tried again. */
  readonly online: boolean;
  /** Send was pressed, and the message waits for its images. */
  readonly waiting: boolean;
  /** What is true of all of them, such as that there are too many. */
  readonly problem: string | undefined;
  /** The Bot whose model cannot see them. */
  readonly blind: { readonly botName: string; readonly onChangeModel: () => void } | undefined;
  readonly onRemove: (id: string) => void;
  readonly onRetry: (id: string) => void;
}

/** `Uploading 1 image`, and after Send that the message waits for it. */
function uploadNote(count: number, waiting: boolean): string {
  const uploading = `Uploading ${String(count)} ${count === 1 ? "image" : "images"}`;
  return waiting ? `${uploading}. It is sent when that is done.` : uploading;
}

export function BotAttachmentTray({
  images,
  online,
  waiting,
  problem,
  blind,
  onRemove,
  onRetry,
}: BotAttachmentTrayProps) {
  const uploading = online ? images.filter(({ state }) => state === "uploading").length : 0;
  const note = (!waiting && problem) || (uploading > 0 ? uploadNote(uploading, waiting) : problem);
  if (images.length === 0 && !note) return null;
  return (
    <div data-slot="bot-attachment-tray" className="flex-none px-3 pt-3">
      {images.length > 0 && (
        <div
          role="group"
          aria-label={`${String(images.length)} ${images.length === 1 ? "attachment" : "attachments"}`}
          className="flex flex-wrap gap-2"
        >
          {images.map((image) => (
            <TrayImage
              key={image.id}
              image={image}
              online={online}
              onRemove={() => onRemove(image.id)}
              onRetry={() => onRetry(image.id)}
            />
          ))}
        </div>
      )}
      <p role="status" className={cn("m-0 px-0.5 text-label text-fg-muted", note && "pt-2")}>
        {note}
      </p>
      {blind && images.length > 0 && (
        <p
          role="status"
          className="m-0 flex items-center gap-2 px-0.5 pt-2 text-label text-fg-muted"
        >
          <span>{cannotSeeImages(blind.botName)}</span>
          <button type="button" onClick={blind.onChangeModel} className={SMALL_BUTTON}>
            Change model
          </button>
        </p>
      )}
    </div>
  );
}

function TrayImage({
  image,
  online,
  onRemove,
  onRetry,
}: {
  readonly image: ComposerImage;
  readonly online: boolean;
  readonly onRemove: () => void;
  readonly onRetry: () => void;
}) {
  const name = image.file.name || "image";
  // It is tried again by itself when the computer is back.
  const trouble = image.state === "unsaved" && (online || !image.again) ? image : undefined;
  const busy = online && image.state === "uploading";
  return (
    <div
      data-slot="bot-attachment-tray-item"
      className={cn(
        "relative h-14 flex-none rounded-row",
        trouble ? "flex w-67 max-w-full items-center bg-fill-regular" : "w-14",
      )}
    >
      <span className="relative block size-14 flex-none overflow-hidden rounded-row bg-surface-ground ring-[0.5px] ring-line">
        <FileImage
          file={image.file}
          alt={name}
          className={cn(
            "block size-full object-cover object-top",
            (busy || trouble) && "opacity-40",
          )}
        />
      </span>
      {busy && (
        <span
          role="status"
          aria-label={`Uploading ${name}`}
          className="pointer-events-none absolute inset-0 grid place-items-center"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            fill="none"
            strokeWidth={1.8}
            strokeLinecap="round"
            className="size-5.5 animate-spin"
          >
            <circle cx="8" cy="8" r="6" className="stroke-line" />
            <path d="M8 2a6 6 0 0 1 6 6" className="stroke-fg" />
          </svg>
        </span>
      )}
      {trouble && (
        <span className="flex min-w-0 flex-1 items-center justify-between gap-2 pr-5 pl-3">
          <span role="status" className="min-w-0 text-label text-pretty text-fg">
            {trouble.problem}
          </span>
          {trouble.again && (
            <button
              type="button"
              aria-label={`Try again with ${name}`}
              onClick={onRetry}
              className={SMALL_BUTTON}
            >
              Try again
            </button>
          )}
        </span>
      )}
      <button
        type="button"
        aria-label={`Remove ${name}`}
        onClick={onRemove}
        className={cn(
          "absolute -top-1.5 -right-1.5 grid size-5 cursor-pointer place-items-center rounded-capsule border-0 bg-surface-popover p-0 text-fg-muted shadow-rest ring-[0.5px] ring-line hover:text-fg",
          FOCUS,
        )}
      >
        <X aria-hidden="true" className="size-2.5" strokeWidth={2.6} />
      </button>
    </div>
  );
}

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

/**
 * A conversation that takes what is dropped anywhere on it. It adds no box of its own: the notice covers the nearest
 * positioned ancestor, which is the card of the conversation with its title row.
 */
export function AttachmentDropArea({
  onFiles,
  children,
}: {
  /** Without it nothing is taken now. */
  readonly onFiles: ((files: readonly File[]) => void) | undefined;
  readonly children: ReactNode;
}) {
  const [over, setOver] = useState(false);
  const shown = over && onFiles !== undefined;
  return (
    <div
      data-slot="attachment-drop-area"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        // Also when nothing is taken: the browser would open the file in the place of the page.
        event.preventDefault();
        event.dataTransfer.dropEffect = onFiles ? "copy" : "none";
        setOver(true);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        setOver(false);
        onFiles?.([...event.dataTransfer.files]);
      }}
    >
      {children}
      {shown && <DropNotice onLeave={() => setOver(false)} />}
    </div>
  );
}

/** It takes the pointer, so what is under it neither lights up nor tells that the files left. */
export function DropNotice({ onLeave }: { readonly onLeave: () => void }) {
  return (
    <div
      role="status"
      data-slot="attachment-drop"
      onDragLeave={onLeave}
      // The pointer moves only after a drag: one that ended without a word.
      onPointerMove={onLeave}
      className="absolute inset-0 z-4 flex flex-col items-center justify-center rounded-card bg-surface-pane/88 text-center ring-2 ring-line-focus ring-inset [&>*]:pointer-events-none"
    >
      <p className="m-0 text-title-lg font-semibold text-fg">Drop to add to your message</p>
      <p className="m-0 mt-1 text-body text-fg-muted">
        {`Up to ${String(MAX_MESSAGE_ATTACHMENTS)} images, ${attachmentSize(MAX_ATTACHMENT_BYTES)} each`}
      </p>
    </div>
  );
}
