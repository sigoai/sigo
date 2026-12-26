import { decodePlacements, INFO, PLACEMENT_WORDS } from "@sigo/terminal-engine/layout";
import type { VtImage, VtTerminal } from "@sigo/terminal-engine/parser";

import type { TerminalScreen } from "./terminal-port.ts";

/** The images on one screen (Kitty graphics protocol). */
export interface ScreenImages {
  /** Packed placements. Their rows count from the program's first screen row. */
  readonly placements: Uint32Array<ArrayBuffer>;
  /** How many rows the window's top is above the program's first screen row. */
  readonly offset: number;
  /** Pixels that the renderer does not have yet. */
  readonly pixels: readonly VtImage[];
}

/** Knows which pixels the renderer has. It keeps those of the images on its last screen only. */
export class PlacedImages {
  #sent = new Map<number, number>();

  /** A new renderer has no pixels. */
  reset(): void {
    this.#sent.clear();
  }

  take(
    source: Pick<VtTerminal, "placements" | "image">,
    { update: { info }, top }: Pick<TerminalScreen, "update" | "top">,
  ): ScreenImages {
    const placements = source.placements();
    const pixels: VtImage[] = [];
    const sent = new Map<number, number>();
    for (const { image, generation } of decodePlacements(
      placements,
      placements.length / PLACEMENT_WORDS,
    )) {
      if (sent.get(image) === generation) continue;
      if (this.#sent.get(image) !== generation) {
        const found = source.image(image);
        if (!found) continue;
        pixels.push(found);
      }
      sent.set(image, generation);
    }
    this.#sent = sent;
    return { placements, offset: (info[INFO.scrollback] ?? 0) - top, pixels };
  }
}
