import { COLLAB_ATTACHMENT_MAX_BYTES } from "@sigo/collab/schema";
import { File, Image, Paperclip, X } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { cn } from "../../ui/index.ts";
import type { CommentAttachment } from "./comment-attachments.ts";
import type { CommentUpload } from "./comment-uploads.ts";

// The part of the comment field that takes files (TaskActivity `writing`, decision 0215).

export interface CommentAttachmentField {
  readonly uploads: readonly CommentUpload[];
  /** Puts files in the field, and returns why some of them were left out. */
  readonly attach: (files: readonly File[]) => string | undefined;
  readonly retry: (id: number) => void;
  readonly remove: (id: number) => void;
}

const MAX_MEGABYTES = COLLAB_ATTACHMENT_MAX_BYTES / (1024 * 1024);

/** Why a file cannot be attached, before any of it is sent. */
export function attachmentProblem(file: File): string | undefined {
  if (file.size > COLLAB_ATTACHMENT_MAX_BYTES)
    return `${file.name} is too large. A file can have up to ${String(MAX_MEGABYTES)} MB.`;
  return file.size === 0 ? `${file.name} is empty.` : undefined;
}

/** Why the text cannot be posted yet, or undefined when every file is there. */
export function uploadsProblem(uploads: readonly CommentUpload[]): string | undefined {
  const failed = uploads.filter((upload) => upload.failed);
  const [first] = failed.length > 0 ? failed : uploads;
  if (!first) return undefined;
  const count = failed.length > 0 ? failed.length : uploads.length;
  const what = count === 1 ? first.name : `${String(count)} files`;
  const them = count === 1 ? "it" : "them";
  return failed.length > 0
    ? `${what} ${count === 1 ? "was" : "were"} not uploaded. Try again or remove ${them}.`
    : `Wait until ${what} ${count === 1 ? "is" : "are"} uploaded, or remove ${them}.`;
}

/**
 * The files of a paste. Office apps put a picture of the copied text beside it: then the text is what was meant. A file
 * manager puts the names of the files there.
 */
export function pastedFiles(data: DataTransfer | null): readonly File[] {
  const files = [...(data?.files ?? [])];
  const lines = (data?.getData("text/plain") ?? "").split(/\r?\n/).filter((line) => line.trim());
  return lines.every((line) => files.some(({ name }) => line.endsWith(name))) ? files : [];
}

const ROW_BUTTON =
  "flex h-6 flex-none cursor-pointer items-center justify-center rounded-capsule border-0 bg-transparent text-fg-muted outline-none hover:bg-fill-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus";

export function CommentAttachmentRows({
  attachments,
  onRemove,
  uploads,
  onRetryUpload,
  onRemoveUpload,
}: {
  readonly attachments: readonly CommentAttachment[];
  readonly onRemove: (index: number) => void;
  readonly uploads: readonly CommentUpload[];
  readonly onRetryUpload: (id: number) => void;
  readonly onRemoveUpload: (id: number) => void;
}) {
  if (attachments.length + uploads.length === 0) return null;
  return (
    <ul
      aria-label="Attached files"
      className="m-0 flex list-none flex-col gap-1.5 px-3 pt-2 text-label"
    >
      {attachments.map(({ name, url, isImage, size }, index) => (
        // The same file can be there twice.
        <Row
          key={`${url}:${String(index)}`}
          name={name}
          isImage={isImage}
          onRemove={() => onRemove(index)}
        >
          {size && <span className="flex-none text-fg-subtle tabular-nums">{size}</span>}
        </Row>
      ))}
      {uploads.map(({ id, name, percent, failed }) => (
        <Row key={id} name={name} isImage={false} onRemove={() => onRemoveUpload(id)}>
          {failed ? (
            <>
              <span role="status" className="flex-none text-danger">
                Not uploaded
              </span>
              <button
                type="button"
                aria-label={`Try again to upload ${name}`}
                onClick={() => onRetryUpload(id)}
                className={cn(ROW_BUTTON, "px-2")}
              >
                Try again
              </button>
            </>
          ) : (
            <span
              role="progressbar"
              aria-label={`Uploading ${name}`}
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
              className="flex-none text-fg-subtle tabular-nums"
            >
              {`Uploading ${String(percent)}%`}
            </span>
          )}
        </Row>
      ))}
    </ul>
  );
}

function Row({
  name,
  isImage,
  onRemove,
  children,
}: {
  readonly name: string;
  readonly isImage: boolean;
  readonly onRemove: () => void;
  readonly children: ReactNode;
}) {
  const Icon = isImage ? Image : File;
  return (
    <li className="flex h-8 items-center gap-2 rounded-row bg-fill-regular pr-1 pl-2.5">
      <Icon aria-hidden="true" className="size-3.5 flex-none" strokeWidth={2.1} />
      <span title={name} className="min-w-0 flex-1 truncate">
        {name}
      </span>
      {children}
      <button
        type="button"
        aria-label={`Remove ${name}`}
        title="Remove"
        onClick={onRemove}
        className={cn(ROW_BUTTON, "w-6")}
      >
        <X aria-hidden="true" className="size-3" strokeWidth={2.4} />
      </button>
    </li>
  );
}

/** The files a person picks. It stays in the page while the system asks for them. */
export function AttachmentPicker({
  inputRef,
  onPick,
}: {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly onPick: (files: readonly File[]) => void;
}) {
  return (
    <input
      ref={inputRef}
      type="file"
      multiple
      aria-hidden="true"
      tabIndex={-1}
      className="hidden"
      onChange={(event) => {
        const files = [...(event.target.files ?? [])];
        // The same file can be picked again.
        event.target.value = "";
        if (files.length > 0) onPick(files);
      }}
    />
  );
}

export function AttachButton({ onPress }: { readonly onPress: () => void }) {
  return (
    <button
      type="button"
      aria-label="Attach a file"
      title="Attach a file"
      // The text keeps the focus. An empty field that loses it takes this button away before it is pressed.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPress}
      className="-ml-0.5 grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <Paperclip aria-hidden="true" className="size-3.5" strokeWidth={2.25} />
    </button>
  );
}
