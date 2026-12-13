// Message helpers for the parser worker: event forwarding, kitty image delivery, request replies, and screen stamps.
import type { FromWorker } from "./protocol.ts";
import type { ScreenStamp, VtEvent } from "./vt.ts";
import type { Mounted } from "./worker-mount.ts";

export type Post = (message: FromWorker, transfer?: Transferable[]) => void;

/** Forward terminal events produced since the last call. */
export function postEvents(
  post: Post,
  id: string,
  entry: Mounted,
  events: VtEvent[] = entry.vt.takeEvents(),
): void {
  for (const event of events) {
    if (event.kind === "bell") post({ t: "bell", id });
    else if (event.kind === "title") post({ t: "title", id, title: event.title });
    else post({ t: "clipboard", id, target: event.target, text: event.text });
  }
}

/** Send pixels for placed images the reader does not have yet; forget images no longer placed so a later placement resends them. */
export function sendImages(
  post: Post,
  id: string,
  entry: Mounted,
  placed: Map<number, number>,
  frame: number,
): void {
  for (const image of entry.images.keys()) if (!placed.has(image)) entry.images.delete(image);
  for (const [image, generation] of placed) {
    if (entry.images.get(image) === generation) continue;
    const pixels = entry.vt.image(image);
    if (!pixels || pixels.width === 0 || pixels.height === 0) continue;
    entry.images.set(image, pixels.generation);
    post(
      {
        t: "image",
        id,
        image,
        generation: pixels.generation,
        frame,
        width: pixels.width,
        height: pixels.height,
        imageWidth: pixels.imageWidth,
        imageHeight: pixels.imageHeight,
        rgba: pixels.rgba,
      },
      [pixels.rgba.buffer],
    );
  }
}

/**
 * Answer a worker request: transfer packed screen buffers when present, and report failures without
 * throwing across the worker message boundary.
 */
export function reply(post: Post, req: number, run: () => unknown): void {
  try {
    const value = run();
    const transfer =
      typeof value === "object" &&
      value !== null &&
      "cells" in value &&
      value.cells instanceof Uint32Array
        ? [
            value.cells.buffer,
            ...("extras" in value && value.extras instanceof Uint32Array
              ? [value.extras.buffer]
              : []),
          ]
        : [];
    post({ t: "reply", req, value }, transfer);
  } catch (error) {
    post({ t: "failed", req, reason: error instanceof Error ? error.message : String(error) });
  }
}

/** SAB frame corresponding to the result; marked held when synchronized output holds publishing (dirty rows consumed before full redraw) so SAB lags behind terminal state. */
export function stamp(entry: Mounted): ScreenStamp {
  return {
    frame: entry.screen.frame,
    scrollback: entry.screen.scrollback,
    held: entry.needsFull,
  };
}
