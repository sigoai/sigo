import { createStore, type StoreApi } from "@sigo/state";

// The pictures that wait in a message field, for a chat with an agent or with a Bot, which takes other files the same
// way. Each one uploads as soon as it is added. A tray is no part of a page, so an upload and a message that waits for it go on when the person leaves.

/** What a computer takes as a picture. A phone also has others, such as HEIC. */
export const PICTURE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

/** A picture, or another file, that the person picked. */
export interface PickedPicture {
  /** For the thumbnail. */
  readonly uri: string;
  readonly name: string;
  /** Of the bytes that `read` gives. */
  readonly mediaType: string;
  /** Of the bytes that `read` gives. Absent when they are made only then. */
  readonly size?: number | undefined;
  readonly read: () => Promise<Uint8Array>;
}

export interface PictureProblem {
  readonly problem: string;
  /** Another try can go better. */
  readonly again?: boolean | undefined;
}

/** What the destination calls the saved picture, for the message that takes it; or why it was not saved. */
export type PictureUploadResult = SavedAs | PictureProblem;

interface SavedAs {
  readonly savedAs: string;
  /** What its bytes are, from a destination that takes other files too and has read them. */
  readonly isImage?: boolean;
}

/** Where the pictures of a message go. */
export interface PictureDestination {
  /**
   * Saves one picture. A failure is a `problem`, not a rejection. `id` stays the same for another try, so that the
   * destination can know what it has saved already. The signal aborts with `left`, or with `taken_out` when the person
   * took the picture out: what is saved after that is for the destination to delete.
   */
  readonly upload: (
    picture: PickedPicture,
    signal: AbortSignal,
    id: string,
  ) => Promise<PictureUploadResult>;
  /** Deletes what was saved for a picture that the person took out. */
  readonly discard?: ((savedAs: string) => void) | undefined;
}

interface AddedPicture {
  /** Also for the destination. */
  readonly id: string;
  readonly picked: PickedPicture;
}
/** A picture that is there. */
export type SavedPicture = AddedPicture & SavedAs & { readonly state: "saved" };
export type TrayPicture =
  /** On its way, or waiting until the destination can be reached. */
  | (AddedPicture & { readonly state: "uploading" })
  | SavedPicture
  | (AddedPicture & PictureProblem & { readonly state: "unsaved" });

/** Why an upload was cut off: by the person, or because its destination is gone. */
type UploadStop = "taken_out" | "left";
type UploadEnd = PictureUploadResult | UploadStop;

interface Upload {
  readonly end: Promise<UploadEnd>;
  readonly stop: (why: UploadStop) => void;
}

export interface PictureTray {
  readonly pictures: Pick<
    StoreApi<readonly TrayPicture[]>,
    "getState" | "getInitialState" | "subscribe"
  >;
  /** A message waits for its pictures. */
  readonly waiting: Pick<StoreApi<boolean>, "getState" | "getInitialState" | "subscribe">;
  /** Without a destination nothing uploads, and the pictures wait. With one, what waits or failed goes again. */
  readonly connect: (destination: PictureDestination | undefined) => void;
  readonly add: (picked: readonly PickedPicture[]) => void;
  readonly remove: (id: string) => void;
  /** Uploads one again that was not saved. */
  readonly retry: (id: string) => void;
  /** The same for each one that another try can help. */
  readonly retryAll: () => void;
  /**
   * Waits until the pictures in the tray now are uploaded, takes them out and returns them in order. One that is added
   * meanwhile stays for the next message, and so does one that was not saved. `left`: the destination was gone before
   * all were there, or another message waits already, and all of them stay.
   */
  readonly settle: () => Promise<readonly SavedPicture[] | "left">;
  /** Pictures of a message that did not go, ahead of what was added since. `anew`: the destination has lost them. */
  readonly restore: (back: readonly SavedPicture[], anew?: boolean) => void;
  /** Stops every upload and forgets every picture. */
  readonly clear: () => void;
}

/** Whether it is shown as a picture. Its type is what the phone says, until the destination has read its bytes. */
export function isImage(picture: TrayPicture): boolean {
  const known = picture.state === "saved" ? picture.isImage : undefined;
  return known ?? PICTURE_TYPES.has(picture.picked.mediaType);
}

const isSaved = (picture: TrayPicture): picture is SavedPicture => picture.state === "saved";

export function createPictureTray(): PictureTray {
  const pictures = createStore<readonly TrayPicture[]>(() => []);
  const waiting = createStore<boolean>(() => false);
  const uploads = new Map<string, Upload>();
  let destination: PictureDestination | undefined;

  const find = (id: string) => pictures.getState().find((picture) => picture.id === id);
  const without = (ids: ReadonlySet<string>) =>
    pictures.setState((current) => current.filter(({ id }) => !ids.has(id)), true);
  const put = (picture: TrayPicture) =>
    pictures.setState(
      (current) => current.map((each) => (each.id === picture.id ? picture : each)),
      true,
    );

  function start({ upload }: PictureDestination, { id, picked }: AddedPicture): Upload {
    const controller = new AbortController();
    // The executor runs at once, so `settle` is set before anything can call it.
    let settle: ((why: UploadEnd) => void) | undefined;
    const stopped = new Promise<UploadEnd>((resolve) => (settle = resolve));
    return {
      end: Promise.race([stopped, upload(picked, controller.signal, id)]),
      stop(why) {
        settle?.(why);
        controller.abort(why);
      },
    };
  }

  function upload({ id, picked }: AddedPicture) {
    const picture = { id, picked, state: "uploading" } as const;
    put(picture);
    if (!destination || uploads.has(id)) return;
    const started = start(destination, picture);
    uploads.set(id, started);
    void started.end.then((end) => {
      if (uploads.get(id) === started) uploads.delete(id);
      if (typeof end === "string") return;
      if ("savedAs" in end) put({ ...picture, ...end, state: "saved" });
      else put({ ...picture, ...end, state: "unsaved" });
    });
  }

  function stopAll() {
    for (const { stop } of uploads.values()) stop("left");
    uploads.clear();
  }

  function retryAll() {
    for (const picture of pictures.getState())
      if (picture.state === "uploading" || (picture.state === "unsaved" && picture.again))
        upload(picture);
  }

  return {
    pictures,
    waiting,
    connect(next) {
      destination = next;
      if (next) retryAll();
      else stopAll();
    },
    add(picked) {
      const added = picked.map(
        (each) => ({ id: crypto.randomUUID(), picked: each, state: "uploading" }) as const,
      );
      pictures.setState((current) => [...current, ...added], true);
      for (const picture of added) upload(picture);
    },
    remove(id) {
      const picture = find(id);
      without(new Set([id]));
      uploads.get(id)?.stop("taken_out");
      uploads.delete(id);
      if (picture && isSaved(picture)) destination?.discard?.(picture.savedAs);
    },
    retry(id) {
      const picture = find(id);
      if (picture?.state === "unsaved" && picture.again) upload(picture);
    },
    retryAll,
    async settle() {
      if (waiting.getState()) return "left";
      waiting.setState(true, true);
      const ids = new Set(pictures.getState().map(({ id }) => id));
      const ends = await Promise.all([...ids].flatMap((id) => uploads.get(id)?.end ?? []));
      waiting.setState(false, true);
      if (!destination || ends.includes("left")) return "left";
      const batch = pictures
        .getState()
        .filter((picture) => ids.has(picture.id))
        .filter(isSaved);
      without(new Set(batch.map(({ id }) => id)));
      return batch;
    },
    restore(back, anew = false) {
      const batch = anew
        ? back.map(
            ({ picked }) => ({ id: crypto.randomUUID(), picked, state: "uploading" }) as const,
          )
        : back;
      pictures.setState((current) => [...batch, ...current], true);
      for (const picture of batch) if (picture.state === "uploading") upload(picture);
    },
    clear() {
      stopAll();
      pictures.setState([], true);
    },
  };
}
