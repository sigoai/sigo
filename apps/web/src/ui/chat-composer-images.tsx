import { X } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Dialog, DialogContent, DialogTitle } from "./dialog.tsx";
import { cn } from "./lib/utils.ts";

// Images pasted, dropped or picked into the message field (decision 0090): 56px thumbnails above it. Each one uploads
// at once to the destination that the composer names; the message goes out with what the uploads returned.

/** What the destination calls the saved image, for the message that takes it; or why it was not saved. */
type ImageUploadResult = { readonly savedAs: string } | { readonly problem: string };

/** A limit, and what the person reads when an image passes it. */
interface ImageLimit {
  readonly max: number;
  readonly problem: string;
}

/** Where a composer's images go, and what one message may take there. */
interface ImageDestination {
  /** Saves one image. A failure is a `problem`, not a rejection. */
  readonly upload: (file: File, signal: AbortSignal) => Promise<ImageUploadResult>;
  readonly limits: {
    /** Media types; other files are left to the field. */
    readonly types: readonly string[];
    /** Bytes of one image. Without it, the destination alone decides. */
    readonly size?: ImageLimit;
    /** Images of one message. */
    readonly count?: ImageLimit;
  };
}

interface ComposerImage {
  readonly key: number;
  readonly url: string;
  readonly file: File;
  /** Set once uploaded. */
  readonly savedAs: string | undefined;
}

/** An image that is there, taken out of the field for its message. */
type UploadedImage = ComposerImage & { readonly savedAs: string };

/** How an upload ended: `removed` by the person, or cut off because its composer `left` the screen. */
type UploadEnd = { readonly savedAs: string } | "failed" | "removed" | "left";

interface Upload {
  readonly end: Promise<UploadEnd>;
  readonly stop: (why: "removed" | "left") => void;
}

let lastKey = 0;

const uploaded = (image: ComposerImage): image is UploadedImage => image.savedAs !== undefined;

/**
 * The field's images: add, remove, and hand them over when the message goes. They outlive the composer in `kept`, the
 * draft of the conversation. An upload does not: the next composer starts it again.
 */
function useComposerImages(
  { upload: save, limits }: ImageDestination,
  kept: readonly ComposerImage[],
  onProblem: (problem: string) => void,
) {
  const [images, setImages] = useState(kept);
  // Every image still in the field, for work outside render.
  const owned = useRef(new Map(kept.map((image) => [image.key, image])));
  const uploads = useRef(new Map<number, Upload>());

  const resume = useEffectEvent(() => {
    for (const image of owned.current.values()) if (!uploaded(image)) upload(image);
  });
  useEffect(() => {
    const running = uploads.current;
    resume();
    return () => {
      for (const { stop } of running.values()) stop("left");
      running.clear();
    };
  }, []);

  function start(file: File): Upload {
    const controller = new AbortController();
    const { signal } = controller;
    // The executor runs at once, so `settle` is set before anything can call it.
    let settle: ((why: UploadEnd) => void) | undefined;
    const stopped = new Promise<UploadEnd>((resolve) => (settle = resolve));
    const put = save(file, signal).then((result): UploadEnd => {
      if ("savedAs" in result) return result;
      if (!signal.aborted) onProblem(result.problem);
      return "failed";
    });
    return {
      end: Promise.race([stopped, put]),
      stop(why) {
        settle?.(why);
        controller.abort();
      },
    };
  }

  function remove(key: number) {
    const image = owned.current.get(key);
    if (!image) return;
    owned.current.delete(key);
    uploads.current.get(key)?.stop("removed");
    uploads.current.delete(key);
    URL.revokeObjectURL(image.url);
    setImages((current) => current.filter((each) => each.key !== key));
  }

  function upload(image: ComposerImage) {
    const { key } = image;
    const started = start(image.file);
    uploads.current.set(key, started);
    void started.end.then((end) => {
      if (uploads.current.get(key) === started) uploads.current.delete(key);
      if (end === "failed") remove(key);
      if (typeof end === "string" || !owned.current.has(key)) return;
      const saved = { ...image, savedAs: end.savedAs };
      owned.current.set(key, saved);
      setImages((current) => current.map((each) => (each.key === key ? saved : each)));
    });
  }

  /** Adds the images among `files` that the limits allow; returns whether there were any images. */
  function add(files: readonly File[]): boolean {
    const { types, size, count } = limits;
    const offered = files.filter((file) => types.includes(file.type));
    const fitting = size ? offered.filter((file) => file.size <= size.max) : offered;
    const room = count ? Math.max(0, count.max - owned.current.size) : fitting.length;
    if (size && fitting.length < offered.length) onProblem(size.problem);
    if (count && fitting.length > room) onProblem(count.problem);
    for (const file of fitting.slice(0, room)) {
      const image = { key: ++lastKey, url: URL.createObjectURL(file), file, savedAs: undefined };
      owned.current.set(image.key, image);
      setImages((current) => [...current, image]);
      upload(image);
    }
    return offered.length > 0;
  }

  /**
   * Waits until the images in the field now are uploaded, takes them out and returns them in order. Images added
   * meanwhile stay for the next message, and one that is removed meanwhile is left out. When an upload `failed`, or the
   * composer `left` the screen before all were there, the images stay.
   */
  async function settle(): Promise<readonly UploadedImage[] | "failed" | "left"> {
    const keys = [...owned.current.keys()];
    const ends = await Promise.all(keys.flatMap((key) => uploads.current.get(key)?.end ?? []));
    if (ends.includes("left")) return "left";
    if (ends.includes("failed")) return "failed";
    const batch = keys.flatMap((key) => owned.current.get(key) ?? []).filter(uploaded);
    for (const { key } of batch) owned.current.delete(key);
    setImages((current) => current.filter(({ key }) => owned.current.has(key)));
    return batch;
  }

  /** Images of a message that did not go in, ahead of what was added since. */
  function restore(back: readonly ComposerImage[]) {
    owned.current = new Map([
      ...back.map((image) => [image.key, image] as const),
      ...owned.current,
    ]);
    setImages((current) => [...back, ...current]);
  }

  return {
    images,
    /** For a file picker. */
    accept: limits.types.join(","),
    uploading: images.filter((image) => !uploaded(image)).length,
    add,
    remove,
    settle,
    restore,
  };
}

/** Thumbnails above the draft, dimmed while they upload; a click shows one in full, and each has a button to remove it. */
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
        className="flex flex-wrap gap-2 px-1 pt-1"
      >
        {images.map((image, index) => {
          const name = `Pasted image ${index + 1}`;
          const uploading = !uploaded(image);
          return (
            <div key={image.key} className="relative size-14 flex-none">
              <img
                src={image.url}
                alt={uploading ? `${name}, uploading` : name}
                className={cn(
                  "block size-full rounded-row bg-surface-ground object-cover shadow-[inset_0_0_0_0.5px_var(--line-hair)]",
                  uploading && "opacity-40",
                )}
              />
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
                className="absolute -top-1.5 -right-1.5 grid size-5 cursor-pointer place-items-center rounded-capsule border-0 bg-surface-popover p-0 text-fg-muted shadow-rest ring-[0.5px] ring-line-hair hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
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

export { ComposerImages, useComposerImages };
export type { ComposerImage, ImageDestination, ImageUploadResult };
