import { File } from "lucide-react";
import { use, useState, type ReactNode } from "react";

import { Dialog, DialogContent, DialogTitle } from "../../ui/index.ts";
import { downloadFile } from "../../ui/lib/download-file.ts";
import { useNear } from "../../ui/lib/use-near.ts";
import type { CommentAttachment } from "./comment-attachments.ts";
import { CommentFilesContext } from "./comment-files.ts";
import { useShownFile } from "./use-shown-file.ts";

// The images and files of a comment (TaskActivity `attachments`, decision 0215). Only the Service says what is an image:
// what it does not serve as one is a file, whatever the comment says about it.

const FILE_CLASS =
  "flex h-9 w-65 max-w-full items-center gap-2 rounded-row border-0 bg-fill-faint px-3 text-left text-label text-fg ring-1 ring-line-well outline-none ring-inset enabled:cursor-pointer enabled:hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";

export function CommentAttachmentList({
  attachments,
}: {
  readonly attachments: readonly CommentAttachment[];
}) {
  return attachments.map((attachment, index) => (
    // The same file can be in a comment twice, and nothing moves in a list that is only read.
    <div key={`${attachment.url}:${String(index)}`} className="mt-2 flex">
      {attachment.isImage ? (
        <CommentImage name={attachment.name} url={attachment.url} />
      ) : (
        <CommentFile name={attachment.name} url={attachment.url} size={attachment.size} />
      )}
    </div>
  ));
}

/** A file is saved with the credential of the person, and never opened in the page. */
export function useSaveCommentFile(name: string, url: string) {
  const files = use(CommentFilesContext);
  const [state, setState] = useState<"idle" | "loading" | "failed">("idle");
  async function save() {
    if (!files || state === "loading") return;
    setState("loading");
    try {
      downloadFile(await files.load(url), name, "application/octet-stream");
      setState("idle");
    } catch {
      setState("failed");
    }
  }
  return { save: files ? () => void save() : undefined, state };
}

export function CommentFile({ name, url, size }: Pick<CommentAttachment, "name" | "url" | "size">) {
  const { save, state } = useSaveCommentFile(name, url);
  const note =
    state === "loading" ? "Downloading\u2026" : state === "failed" ? "Not downloaded. Retry" : size;
  return (
    <button
      type="button"
      data-slot="comment-file"
      title={name}
      disabled={!save}
      onClick={save}
      className={FILE_CLASS}
    >
      <File aria-hidden="true" className="size-3.5 flex-none text-fg-muted" strokeWidth={2.1} />
      <span className="sr-only">Download</span>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span
        aria-live="polite"
        // On the fill of a comment that is under the pointer or lit, the subtle color is too weak to read.
        className="flex-none text-fg-subtle tabular-nums group-hover/comment:text-fg-muted group-data-lit/comment:text-fg-muted"
      >
        {note}
      </span>
    </button>
  );
}

/** Its place has one size from the start, so that nothing moves when it arrives. */
export function CommentImage({ name, url }: Pick<CommentAttachment, "name" | "url">) {
  // A long discussion has every comment in the page, and must not ask for all of its images at once.
  const [tile, near] = useNear<HTMLButtonElement>();
  const { src, failed, fail } = useShownFile(url, near);
  const [open, setOpen] = useState(false);

  if (failed) return <CommentFile name={name} url={url} size={undefined} />;
  return (
    <>
      <button
        ref={tile}
        type="button"
        data-slot="comment-image"
        aria-label={`Open ${name}`}
        aria-busy={!src}
        disabled={!src}
        onClick={() => setOpen(true)}
        className="relative block h-33 w-65 max-w-full overflow-hidden rounded-row border-0 bg-surface-pane-dim p-0 outline-none after:absolute after:inset-0 after:rounded-row after:ring-1 after:ring-line-hair after:ring-inset focus-visible:ring-2 focus-visible:ring-line-focus enabled:cursor-zoom-in"
      >
        {src && (
          <img
            src={src}
            alt=""
            onError={fail}
            className="block size-full object-cover object-top"
          />
        )}
      </button>
      <FileViewer name={name} open={open} onOpenChange={setOpen}>
        {src && (
          <img
            src={src}
            alt={name}
            className="block max-h-[80vh] w-full rounded-row object-contain"
          />
        )}
      </FileViewer>
    </>
  );
}

/** One image or recording over the page. */
export function FileViewer({
  name,
  open,
  onOpenChange,
  children,
}: {
  readonly name: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl" aria-describedby={undefined} className="p-3">
        <DialogTitle className="truncate pr-8 pl-1 text-body font-medium">{name}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
