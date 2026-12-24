import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Dialog, DialogContent, DialogTitle } from "./dialog.tsx";
import { cn } from "./lib/utils.ts";
import { Spinner } from "./spinner.tsx";

// Images pasted, dropped or picked into the Chat composer (decision 0090): 56px thumbnails above the draft. Each one
// uploads at once; the caller returns the text that stands for it in the message (its path on the terminal's
// computer), or nothing when it failed, having told the user why.

/** Uploads an image for the message; resolves with the text to send for it, or undefined when it did not upload. */
type AttachChatImage = (image: Blob, signal: AbortSignal) => Promise<string | undefined>;

/** Types the terminal image paste accepts (ADR-0027). */
const CHAT_IMAGE_TYPES = "image/png,image/jpeg,image/gif,image/webp";
const accepted = new Set(CHAT_IMAGE_TYPES.split(","));

interface ComposerImage {
  readonly key: number;
  readonly url: string;
  /** Set once uploaded. */
  readonly text: string | undefined;
  readonly controller: AbortController;
  /** Settles with the text once the upload ends, or how it ended without one. */
  readonly done: Promise<{ readonly text: string } | "failed" | "removed">;
}

/**
 * The composer's images: add, remove, and hand them over (with their texts) when the message goes. `kept` are uploaded
 * images a previous composer for the same conversation left behind; with `keep`, uploaded images outlive this composer
 * (their object URLs stay valid) so the next one can show them again.
 */
function useComposerImages(
  attach: AttachChatImage | undefined,
  kept: readonly ComposerImage[] = [],
  keep = false,
) {
  const [images, setImages] = useState<readonly ComposerImage[]>(kept);
  // Every image still holding an object URL or an upload, for cleanup outside render.
  const owned = useRef(new Map(kept.map((image) => [image.key, image])));
  const nextKey = useRef(Math.max(0, ...kept.map((image) => image.key)) + 1);

  useEffect(() => {
    const live = owned.current;
    return () => {
      for (const image of live.values()) {
        if (keep && image.text !== undefined) continue;
        image.controller.abort();
        URL.revokeObjectURL(image.url);
      }
      live.clear();
    };
  }, [keep]);

  function remove(key: number) {
    const image = owned.current.get(key);
    if (!image) return;
    owned.current.delete(key);
    image.controller.abort();
    URL.revokeObjectURL(image.url);
    setImages((current) => current.filter((each) => each.key !== key));
  }

  /** Adds the images among `files`; returns whether there were any. */
  function add(files: readonly File[]): boolean {
    const added = attach ? files.filter((file) => accepted.has(file.type)) : [];
    for (const file of added) {
      const key = nextKey.current++;
      const controller = new AbortController();
      const done = (attach?.(file, controller.signal) ?? Promise.resolve(undefined)).then(
        (text) => {
          if (controller.signal.aborted) return "removed" as const;
          if (!text) {
            remove(key);
            return "failed" as const;
          }
          const image = owned.current.get(key);
          if (!image) return "removed" as const;
          const uploaded = { ...image, text };
          owned.current.set(key, uploaded);
          setImages((current) => current.map((each) => (each.key === key ? uploaded : each)));
          return { text };
        },
        () => {
          remove(key);
          return "failed" as const;
        },
      );
      const image: ComposerImage = {
        key,
        url: URL.createObjectURL(file),
        text: undefined,
        controller,
        done,
      };
      owned.current.set(key, image);
      setImages((current) => [...current, image]);
    }
    return added.length > 0;
  }

  /**
   * Waits for the images in the composer now to finish uploading, takes them out of it and returns their texts in
   * order; their files stay on the computer. Images added meanwhile stay for the next message. When an upload failed
   * it returns nothing, and the images that did upload stay in the composer.
   */
  async function settle(): Promise<string[] | undefined> {
    const batch = [...owned.current.values()];
    const ends = await Promise.all(batch.map((image) => image.done));
    if (ends.includes("failed")) return undefined;
    for (const image of batch) {
      if (owned.current.delete(image.key)) URL.revokeObjectURL(image.url);
    }
    const sent = new Set(batch.map((image) => image.key));
    setImages((current) => current.filter((image) => !sent.has(image.key)));
    return ends.flatMap((end) => (typeof end === "string" ? [] : [end.text]));
  }

  const uploading = images.filter((image) => image.text === undefined).length;
  return { images, uploading, add, remove, settle };
}

/** Thumbnails above the draft: an uploading image dims under a spinner; click one to see it full size; each has a remove button on its corner. */
function ComposerImages({
  images,
  onRemove,
}: {
  images: readonly ComposerImage[];
  onRemove: (key: number) => void;
}) {
  const [previewKey, setPreviewKey] = useState<number>();
  const previewIndex = images.findIndex((image) => image.key === previewKey);
  const preview = images[previewIndex];
  if (images.length === 0) return null;
  return (
    <>
      <div
        role="group"
        aria-label={`${images.length} ${images.length === 1 ? "image" : "images"} attached`}
        className="flex flex-wrap gap-2 px-2"
      >
        {images.map((image, index) => {
          const name = `Pasted image ${index + 1}`;
          const uploading = image.text === undefined;
          return (
            <div key={image.key} className="relative size-14 flex-none">
              <img
                src={image.url}
                alt={uploading ? `${name}, uploading` : name}
                className={cn(
                  "block size-full rounded-row bg-surface-ground object-cover shadow-[inset_0_0_0_0.5px_var(--line-hair)]",
                  uploading && "opacity-50",
                )}
              />
              {uploading && <Spinner className="absolute inset-0 m-auto size-5 text-accent" />}
              {/* A sibling over the image, not a wrapper, so the image keeps its own accessible name. */}
              <button
                type="button"
                aria-label={`Preview image ${index + 1}`}
                onClick={() => setPreviewKey(image.key)}
                className="absolute inset-0 cursor-zoom-in rounded-row border-0 bg-transparent p-0 focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
              />
              <button
                type="button"
                aria-label={`Remove image ${index + 1}`}
                onClick={() => onRemove(image.key)}
                className="absolute -top-1.25 -right-1.25 grid size-4.5 cursor-pointer place-items-center rounded-capsule border-0 bg-surface-popover p-0 text-fg-muted shadow-rest ring-[0.5px] ring-line-hair hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
              >
                <X aria-hidden="true" className="size-2.5" strokeWidth={2.4} />
              </button>
            </div>
          );
        })}
      </div>
      <Dialog
        open={preview !== undefined}
        onOpenChange={(open) => !open && setPreviewKey(undefined)}
      >
        <DialogContent size="xl" aria-describedby={undefined} className="p-3">
          <DialogTitle className="sr-only">{`Pasted image ${previewIndex + 1}`}</DialogTitle>
          {preview && (
            <img
              src={preview.url}
              alt={`Pasted image ${previewIndex + 1}, full size`}
              className="block max-h-[80vh] w-full rounded-row object-contain"
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

export { CHAT_IMAGE_TYPES, ComposerImages, useComposerImages };
export type { AttachChatImage, ComposerImage };
