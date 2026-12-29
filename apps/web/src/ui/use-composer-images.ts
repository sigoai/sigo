import {
  PICTURE_TYPES,
  isImage as isPicture,
  type TrayItem,
  type UploadDestination,
  type UploadProblem,
  type UploadTray,
} from "@sigo/bots/client";
import { useStore } from "@sigo/state/react";

// Images pasted, dropped or picked into the message field of a chat with an agent (decision 0090) or with a Bot
// (decision 0237), which takes other files the same way. The tray uploads each one at once to the destination that the
// composer connects it to, and the message goes out with what the uploads returned.

export type ComposerImage = TrayItem<File>;
export type ComposerTray = UploadTray<File>;
export type ImageDestination = UploadDestination<File>;

/** A limit, and what the person reads when an image passes it. */
interface ImageLimit {
  readonly max: number;
  readonly problem: string;
}

/** What one message may take. */
export interface ComposerLimits {
  /** Media types; other files are left to the field. Without it, any file is taken. */
  readonly types?: readonly string[];
  /** Bytes of one image. A larger one stays in the field and says so. Without it, the destination alone decides. */
  readonly size?: ImageLimit;
  /** Images of one message. */
  readonly count?: ImageLimit;
}

/** Whether it is shown as a picture. Its type comes from its name, until the destination says what is in it. */
export const isImage = (image: ComposerImage): boolean => isPicture(image, image.picked.type);

/** The images of the chat with an agent: a file picker offers these. */
export const AGENT_IMAGES: ComposerLimits = { types: PICTURE_TYPES };

/** The images that wait in the field. */
export function useComposerImages(
  tray: ComposerTray,
  { types, size, count }: ComposerLimits,
  onProblem: (problem: string) => void,
) {
  const images = useStore(tray.items, (items) => items);

  function tooLarge(file: File): UploadProblem | undefined {
    return size && file.size > size.max ? { problem: size.problem } : undefined;
  }

  /** Adds those of `files` that the limits allow; returns whether there were any that the destination takes. */
  function add(files: readonly File[]): boolean {
    const taken = types ? files.filter((file) => types.includes(file.type)) : files;
    const room = count ? Math.max(0, count.max - tray.items.getState().length) : taken.length;
    if (count && taken.length > room) onProblem(count.problem);
    tray.add(taken.slice(0, room), tooLarge);
    return taken.length > 0;
  }

  return {
    images,
    /** For a file picker. */
    accept: types?.join(","),
    uploading: images.filter(({ state }) => state === "uploading").length,
    add,
    remove: tray.remove,
    retry: tray.retry,
  };
}
