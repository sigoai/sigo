import { useEffect, useEffectEvent, useRef, useState } from "react";

import { IMAGE_TYPES } from "./lib/image-types.ts";

// Images pasted, dropped or picked into the message field of a chat with an agent (decision 0090) or with a Bot
// (decision 0237), which takes other files the same way. Each one uploads at once to the destination that the composer names; the message goes out with what
// the uploads returned.

/** What the destination calls the saved image, for the message that takes it; or why it was not saved. */
export type ImageUploadResult = SavedImage | ImageProblem;

interface SavedImage {
  readonly savedAs: string;
  /** What its bytes are, from a destination that takes other files too and has read them. */
  readonly isImage?: boolean;
}

export interface ImageProblem {
  readonly problem: string;
  /** Another try can go better. */
  readonly again?: boolean;
}

/** A limit, and what the person reads when an image passes it. */
interface ImageLimit {
  readonly max: number;
  readonly problem: string;
}

/** Where a composer's images go, and what one message may take there. */
export interface ImageDestination {
  /**
   * Saves one image. A failure is a `problem`, not a rejection. `id` stays the same for another try, so that the
   * destination can know what it has saved already. The signal aborts with `left`, or with `taken_out` when the person
   * took the image out: what is saved after that is for the destination to delete.
   */
  readonly upload: (file: File, signal: AbortSignal, id: string) => Promise<ImageUploadResult>;
  /** Deletes what was saved for an image that the person took out. */
  readonly discard?: (savedAs: string) => void;
  /** An image that was not saved `stays` with its reason, or it `leaves` and the composer is told the reason. */
  readonly unsaved: "stays" | "leaves";
  /** While it is false nothing uploads, and the images wait: their computer is offline. */
  readonly reachable: boolean;
  readonly limits: {
    /** Media types; other files are left to the field. Without it, any file is taken. */
    readonly types?: readonly string[];
    /** Bytes of one image. Without it, the destination alone decides. */
    readonly size?: ImageLimit;
    /** Images of one message. */
    readonly count?: ImageLimit;
  };
}

interface FieldImage {
  /** Also for the destination. */
  readonly id: string;
  readonly file: File;
}
type UnsavedImage = FieldImage & ImageProblem & { readonly state: "unsaved" };
/** An image that is there. */
export type UploadedImage = FieldImage & SavedImage & { readonly state: "saved" };
export type ComposerImage =
  /** On its way, or waiting until the destination can be reached. */
  (FieldImage & { readonly state: "uploading" }) | UploadedImage | UnsavedImage;

/** Why an upload was cut off: by the person, or because its composer or its computer is gone. */
type UploadStop = "taken_out" | "left";
type UploadEnd = ImageUploadResult | UploadStop;

interface Upload {
  readonly end: Promise<UploadEnd>;
  readonly stop: (why: UploadStop) => void;
}

/** The image as if it had just been added, for a destination that has lost it. */
export function imageAnew({ file }: ComposerImage): ComposerImage {
  return { id: crypto.randomUUID(), file, state: "uploading" };
}

/** Whether it is shown as a picture. Its type comes from its name, until the destination says what is in it. */
export function isImage(image: ComposerImage): boolean {
  const known = image.state === "saved" ? image.isImage : undefined;
  return known ?? IMAGE_TYPES.includes(image.file.type);
}

const isUploaded = (image: ComposerImage): image is UploadedImage => image.state === "saved";

/**
 * The field's images: add, remove, and hand them over when the message goes. They outlive the composer in `kept`, the
 * draft of the conversation. An upload does not: the next composer starts it again.
 */
export function useComposerImages(
  { upload: save, discard, unsaved, reachable, limits }: ImageDestination,
  kept: readonly ComposerImage[],
  onProblem: (problem: string) => void,
) {
  const [images, setImages] = useState(kept);
  // Every image still in the field, for work outside render.
  const owned = useRef(new Map(kept.map((image) => [image.id, image])));
  const uploads = useRef(new Map<string, Upload>());

  const resume = useEffectEvent(() => {
    for (const image of owned.current.values())
      if (image.state === "uploading" || (image.state === "unsaved" && image.again)) upload(image);
  });
  useEffect(() => {
    if (!reachable) return;
    const running = uploads.current;
    resume();
    return () => {
      for (const { stop } of running.values()) stop("left");
      running.clear();
    };
  }, [reachable]);

  function put(image: ComposerImage) {
    owned.current.set(image.id, image);
    setImages((current) => current.map((each) => (each.id === image.id ? image : each)));
  }

  function start({ file, id }: FieldImage): Upload {
    const controller = new AbortController();
    // The executor runs at once, so `settle` is set before anything can call it.
    let settle: ((why: UploadEnd) => void) | undefined;
    const stopped = new Promise<UploadEnd>((resolve) => (settle = resolve));
    return {
      end: Promise.race([stopped, save(file, controller.signal, id)]),
      stop(why) {
        settle?.(why);
        controller.abort(why);
      },
    };
  }

  function remove(id: string) {
    const image = owned.current.get(id);
    if (!image) return;
    owned.current.delete(id);
    uploads.current.get(id)?.stop("taken_out");
    uploads.current.delete(id);
    if (isUploaded(image)) discard?.(image.savedAs);
    setImages((current) => current.filter((each) => each.id !== id));
  }

  function upload({ id, file }: FieldImage) {
    const image = { id, file, state: "uploading" } as const;
    put(image);
    if (!reachable || uploads.current.has(id)) return;
    const started = start(image);
    uploads.current.set(id, started);
    void started.end.then((end) => {
      if (uploads.current.get(id) === started) uploads.current.delete(id);
      if (typeof end === "string" || !owned.current.has(id)) return;
      if ("savedAs" in end) return put({ ...image, ...end, state: "saved" });
      if (unsaved === "stays") return put({ ...image, ...end, state: "unsaved" });
      onProblem(end.problem);
      remove(id);
    });
  }

  function append(image: ComposerImage) {
    owned.current.set(image.id, image);
    setImages((current) => [...current, image]);
  }

  /** Adds those of `files` that the limits allow; returns whether there were any that the destination takes. */
  function add(files: readonly File[]): boolean {
    const { types, size, count } = limits;
    const offered = types ? files.filter((file) => types.includes(file.type)) : files;
    const fits = (file: File) => !size || file.size <= size.max;
    const taken = unsaved === "stays" ? offered : offered.filter(fits);
    const room = count ? Math.max(0, count.max - owned.current.size) : taken.length;
    if (size && taken.length < offered.length) onProblem(size.problem);
    if (count && taken.length > room) onProblem(count.problem);
    for (const file of taken.slice(0, room)) {
      const image = { id: crypto.randomUUID(), file };
      if (size && !fits(file)) {
        append({ ...image, state: "unsaved", problem: size.problem });
        continue;
      }
      append({ ...image, state: "uploading" });
      upload(image);
    }
    return offered.length > 0;
  }

  /** Uploads one again that was not saved. */
  function retry(id: string) {
    const image = owned.current.get(id);
    if (image?.state === "unsaved" && image.again) upload(image);
  }

  /**
   * Waits until the images in the field now are uploaded, takes them out and returns them in order. Images added
   * meanwhile stay for the next message, and one that is removed meanwhile is left out. One that was not saved stays
   * without holding back the others, where the destination says so; else `unsaved` is returned and all of them stay, as
   * they do when the composer or the computer `left` before all were there.
   */
  async function settle(): Promise<readonly UploadedImage[] | "unsaved" | "left"> {
    const ids = [...owned.current.keys()];
    const ends = await Promise.all(ids.flatMap((id) => uploads.current.get(id)?.end ?? []));
    if (ends.includes("left")) return "left";
    if (unsaved === "leaves" && ends.some((end) => typeof end === "object" && "problem" in end))
      return "unsaved";
    const batch = ids.flatMap((id) => owned.current.get(id) ?? []).filter(isUploaded);
    for (const { id } of batch) owned.current.delete(id);
    setImages((current) => current.filter(({ id }) => owned.current.has(id)));
    return batch;
  }

  /** Images of a message that did not go in, ahead of what was added since. */
  function restore(back: readonly ComposerImage[]) {
    owned.current = new Map([...back.map((image) => [image.id, image] as const), ...owned.current]);
    setImages((current) => [...back, ...current]);
    for (const image of back) if (image.state === "uploading") upload(image);
  }

  return {
    images,
    /** For a file picker. */
    accept: limits.types?.join(","),
    uploading: images.filter(({ state }) => state === "uploading").length,
    add,
    remove,
    retry,
    settle,
    restore,
  };
}
