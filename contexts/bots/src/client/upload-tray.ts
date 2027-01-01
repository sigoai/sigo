import { createStore, type StoreApi } from "@sigo/state";

import type { BotAttachment } from "../contract.ts";

// What waits in a message field to go with the next message, on every client and for a chat with an agent or with a Bot.
// Each item uploads as soon as it is added. A tray is no part of a page, so an upload and a message that waits for it go
// on when the person leaves, for as long as the tray has a destination.

/** What a computer takes as a picture. A phone also has others, such as HEIC. */
export const PICTURE_TYPES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];

/** What stands beside an item that was not saved. */
export interface UploadProblem {
  readonly problem: string;
  /** Another try can go better. */
  readonly again?: boolean | undefined;
}

export interface SavedAs {
  /** What the destination calls it, for the message that takes it. */
  readonly savedAs: string;
  /** What its bytes are, from a destination that takes other files too and has read them. */
  readonly isImage?: boolean | undefined;
  /** The whole Attachment, from the computer of a Bot. */
  readonly attachment?: BotAttachment | undefined;
}

export type UploadResult = SavedAs | UploadProblem;

/** Where the items of a message go. */
export interface UploadDestination<Picked> {
  /**
   * Saves one item. A failure is a `problem`, not a rejection. `id` stays the same for another try, so that the
   * destination can know what it has saved already. The signal aborts with `left`, or with `taken_out` when the person
   * took the item out: what is saved after that is for the destination to delete.
   */
  readonly upload: (picked: Picked, signal: AbortSignal, id: string) => Promise<UploadResult>;
  /** Deletes what was saved for an item that the person took out. */
  readonly discard?: ((savedAs: string) => void) | undefined;
  /**
   * An item that was not saved leaves the tray, and this is told why. A message that waits for it does not go. Without
   * this, it stays with its reason and holds back nothing.
   */
  readonly onLeave?: ((problem: string) => void) | undefined;
}

interface AddedItem<Picked> {
  /** Also for the destination. */
  readonly id: string;
  readonly picked: Picked;
}
/** An item that is there. */
export type SavedItem<Picked> = AddedItem<Picked> & SavedAs & { readonly state: "saved" };
export type TrayItem<Picked> =
  /** On its way, or waiting until the destination can be reached. */
  | (AddedItem<Picked> & { readonly state: "uploading" })
  | SavedItem<Picked>
  | (AddedItem<Picked> & UploadProblem & { readonly state: "unsaved" });

/** Why an upload was cut off: by the person, or because its destination is gone. */
type UploadStop = "taken_out" | "left";
type UploadEnd = UploadResult | UploadStop;

interface Upload {
  readonly end: Promise<UploadEnd>;
  readonly stop: (why: UploadStop) => void;
}

type Readable<State> = Pick<StoreApi<State>, "getState" | "getInitialState" | "subscribe">;

export interface UploadTray<Picked> {
  readonly items: Readable<readonly TrayItem<Picked>[]>;
  /** A message waits for its items. */
  readonly waiting: Readable<boolean>;
  /** Without a destination nothing uploads, and the items wait. With one, what waits or failed goes again. */
  readonly connect: (destination: UploadDestination<Picked> | undefined) => void;
  /** One that `refuse` has a problem with is not uploaded, and stays with it. */
  readonly add: (
    picked: readonly Picked[],
    refuse?: (picked: Picked) => UploadProblem | undefined,
  ) => void;
  readonly remove: (id: string) => void;
  /** Uploads one again that was not saved. */
  readonly retry: (id: string) => void;
  /** The same for each one that another try can help. */
  readonly retryAll: () => void;
  /**
   * Waits until the items in the tray now are uploaded, takes them out and returns them in order. One that is added
   * meanwhile stays for the next message, and so does one that was not saved. All of them stay when the destination was
   * gone before they were there, when another message waits already (`left`), or when one of them left (`unsaved`).
   */
  readonly settle: () => Promise<readonly SavedItem<Picked>[] | "unsaved" | "left">;
  /** Items of a message that did not go, ahead of what was added since. `anew`: the destination has lost them. */
  readonly restore: (back: readonly TrayItem<Picked>[], anew?: boolean) => void;
  /** Stops every upload and forgets every item. */
  readonly clear: () => void;
}

/** Whether it is shown as a picture. Its type is only a claim, until the destination has read its bytes. */
export function isImage<Picked>(item: TrayItem<Picked>, mediaType: string): boolean {
  const known = item.state === "saved" ? item.isImage : undefined;
  return known ?? PICTURE_TYPES.includes(mediaType);
}

const isSaved = <Picked>(item: TrayItem<Picked>): item is SavedItem<Picked> =>
  item.state === "saved";

const asNew = <Picked>(picked: Picked) =>
  ({ id: crypto.randomUUID(), picked, state: "uploading" }) as const;

export function createUploadTray<Picked>(
  kept: readonly TrayItem<Picked>[] = [],
): UploadTray<Picked> {
  const items = createStore<readonly TrayItem<Picked>[]>(() => kept);
  const waiting = createStore<boolean>(() => false);
  const uploads = new Map<string, Upload>();
  let destination: UploadDestination<Picked> | undefined;

  const find = (id: string) => items.getState().find((item) => item.id === id);
  const without = (ids: ReadonlySet<string>) =>
    items.setState((current) => current.filter(({ id }) => !ids.has(id)), true);
  const put = (item: TrayItem<Picked>) =>
    items.setState((current) => current.map((each) => (each.id === item.id ? item : each)), true);

  function start({ upload }: UploadDestination<Picked>, { id, picked }: AddedItem<Picked>): Upload {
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

  function upload({ id, picked }: AddedItem<Picked>) {
    const item = { id, picked, state: "uploading" } as const;
    put(item);
    const to = destination;
    if (!to || uploads.has(id)) return;
    const started = start(to, item);
    uploads.set(id, started);
    void started.end.then((end) => {
      if (uploads.get(id) === started) uploads.delete(id);
      if (typeof end === "string") return;
      if ("savedAs" in end) put({ ...item, ...end, state: "saved" });
      else if (!to.onLeave) put({ ...item, ...end, state: "unsaved" });
      else {
        without(new Set([id]));
        to.onLeave(end.problem);
      }
    });
  }

  function stopAll() {
    for (const { stop } of uploads.values()) stop("left");
    uploads.clear();
  }

  function retryAll() {
    for (const item of items.getState())
      if (item.state === "uploading" || (item.state === "unsaved" && item.again)) upload(item);
  }

  return {
    items,
    waiting,
    connect(next) {
      destination = next;
      if (next) retryAll();
      else stopAll();
    },
    add(picked, refuse) {
      const added = picked.map((each): TrayItem<Picked> => {
        const problem = refuse?.(each);
        return problem ? { ...asNew(each), ...problem, state: "unsaved" } : asNew(each);
      });
      items.setState((current) => [...current, ...added], true);
      for (const item of added) if (item.state === "uploading") upload(item);
    },
    remove(id) {
      const item = find(id);
      without(new Set([id]));
      uploads.get(id)?.stop("taken_out");
      uploads.delete(id);
      if (item && isSaved(item)) destination?.discard?.(item.savedAs);
    },
    retry(id) {
      const item = find(id);
      if (item?.state === "unsaved" && item.again) upload(item);
    },
    retryAll,
    async settle() {
      if (waiting.getState()) return "left";
      const ids = new Set(items.getState().map(({ id }) => id));
      if (ids.size === 0) return [];
      waiting.setState(true, true);
      const to = destination;
      const ends = await Promise.all([...ids].flatMap((id) => uploads.get(id)?.end ?? []));
      waiting.setState(false, true);
      if (!destination || ends.includes("left")) return "left";
      if (to?.onLeave && ends.some((end) => typeof end === "object" && "problem" in end))
        return "unsaved";
      const batch = items
        .getState()
        .filter((item) => ids.has(item.id))
        .filter(isSaved);
      without(new Set(batch.map(({ id }) => id)));
      return batch;
    },
    restore(back, anew = false) {
      const batch = anew ? back.map(({ picked }) => asNew(picked)) : back;
      items.setState((current) => [...batch, ...current], true);
      for (const item of batch) if (item.state === "uploading") upload(item);
    },
    clear() {
      stopAll();
      items.setState([], true);
    },
  };
}
