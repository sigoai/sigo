import { isInlineAttachmentType } from "@sigo/collab/schema";
import { File } from "lucide-react";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";

import { Dialog, DialogContent, DialogTitle } from "../../ui/index.ts";
import { downloadFile } from "../../ui/lib/download-file.ts";
import type { CommentAttachment } from "./comment-attachments.ts";
import { CommentFilesContext } from "./comment-files.ts";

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

function CommentFile({ name, url, size }: Pick<CommentAttachment, "name" | "url" | "size">) {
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
  const files = use(CommentFilesContext);
  const canLoad = files !== null;
  const tile = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  const load = useEffectEvent((signal: AbortSignal) => files?.load(url, signal));
  const [image, setImage] = useState<{ readonly url: string; readonly shown: string | null }>();
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const current = image?.url === url ? image : undefined;
  const failed = current?.shown === null;

  // A long discussion has every comment in the page, and must not ask for all of its images at once.
  useEffect(() => {
    if (!tile.current || near) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setNear(true);
      },
      { rootMargin: "100%" },
    );
    observer.observe(tile.current);
    return () => observer.disconnect();
  }, [near]);

  useEffect(() => {
    if (!canLoad || !near) return;
    const controller = new AbortController();
    const { signal } = controller;
    let shown: string | null = null;
    void load(signal)
      ?.then((blob) => {
        if (signal.aborted) return;
        if (isInlineAttachmentType(blob.type)) shown = URL.createObjectURL(blob);
        setImage({ url, shown });
      })
      .catch(() => {
        if (!signal.aborted) setImage({ url, shown: null });
      });
    return () => {
      controller.abort();
      if (shown !== null) URL.revokeObjectURL(shown);
    };
  }, [url, canLoad, near, attempt]);

  const retry = useEffectEvent(() => {
    setImage(undefined);
    setAttempt((before) => before + 1);
  });
  useEffect(() => {
    if (!failed) return;
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [failed]);

  if (!canLoad || failed) return <CommentFile name={name} url={url} size={undefined} />;
  const src = current?.shown;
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
            // The bytes come from a person: what does not decode is a file after all.
            onError={() => setImage({ url, shown: null })}
            className="block size-full object-cover object-top"
          />
        )}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="xl" aria-describedby={undefined} className="p-3">
          <DialogTitle className="truncate pr-8 pl-1 text-body font-medium">{name}</DialogTitle>
          {src && (
            <img
              src={src}
              alt={name}
              className="block max-h-[80vh] w-full rounded-row object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
