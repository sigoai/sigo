import type { Dispatch, SetStateAction } from "react";

import type { CanvasStage } from "../canvas-stage.ts";
import type { TakeoverNotice } from "../terminal-session-types.ts";
import type { Attention } from "./local-vt-attention-types.ts";

// Displacement banner dismissal for local terminal takeover: while the banner is shown the pane is shorter,
// so regaining attention waits a few frames for relayout before taking control once cleanly.

/** Max frames to wait for the banner to dismiss when regaining attention before taking control anyway. */
const BANNER_WAIT_FRAMES = 6;

export interface BannerPorts {
  readonly viewport: () => HTMLDivElement | null;
  readonly stage: CanvasStage | undefined;
  readonly setNotice: Dispatch<SetStateAction<TakeoverNotice | undefined>>;
  readonly claim: (attention: Attention) => void;
  readonly setAttending: (attention: Attention | undefined) => void;
  readonly attending: () => Attention | undefined;
}

export class TakeoverBanner {
  readonly #ports: BannerPorts;
  /** Banner shown when displaced (previously held by this client): dismiss banner first on regaining attention. */
  #bannered = false;
  /** Frame waiting for banner dismissal and pane relayout. */
  #unbanner: number | undefined;

  constructor(ports: BannerPorts) {
    this.#ports = ports;
  }

  get bannered(): boolean {
    return this.#bannered;
  }

  setBannered(bannered: boolean): void {
    this.#bannered = bannered;
  }

  get pending(): boolean {
    return this.#unbanner !== undefined;
  }

  dispose(): void {
    if (this.#unbanner !== undefined) cancelAnimationFrame(this.#unbanner);
  }

  /**
   * Displaced client regains user attention: pane is shorter while banner is shown, so dismiss banner first, wait for removal (a few frames max),
   * relayout at the restored pane height, and take control once cleanly (program sees only one SIGWINCH).
   */
  drop(): void {
    this.#bannered = false;
    this.#ports.setAttending("user");
    this.#ports.setNotice(undefined);
    let frames = 0;
    const settle = () => {
      frames += 1;
      // Banner sits inside the pane card, outside the terminal view: look up by pane (or terminal view on standalone pages).
      const viewport = this.#ports.viewport();
      const pane = viewport?.closest("[data-layout-pane]") ?? viewport?.closest(".terminal-view");
      if (pane?.querySelector('[data-slot="pane-takeover"]') && frames < BANNER_WAIT_FRAMES) {
        this.#unbanner = requestAnimationFrame(settle);
        return;
      }
      this.#unbanner = undefined;
      // Stage relayout provides the new grid (followLayout claims while attending); standalone pages without stage measure viewport.
      this.#ports.stage?.relayout();
      const attending = this.#ports.attending();
      if (attending) this.#ports.claim(attending);
    };
    this.#unbanner = requestAnimationFrame(settle);
  }
}
