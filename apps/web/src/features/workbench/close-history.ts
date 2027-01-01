import type { LayoutReceipt } from "@sigo/layout/client";
import { closedSpaceSchema, type LayoutIntent } from "@sigo/layout/contract";
import type { ClosedPlace, LayoutScene } from "@sigo/terminal-engine/bindings";

import type { TabPlace } from "./core-layout.ts";

/** A Space closes one tab at a time. Its notice remains undoable after a partial failure. */
export class CloseHistory {
  readonly #scene: LayoutScene;
  readonly #edit: (intent: LayoutIntent) => Promise<LayoutReceipt>;
  #spaceClose: { seq: number; count: number } | undefined;

  constructor(scene: LayoutScene, edit: (intent: LayoutIntent) => Promise<LayoutReceipt>) {
    this.#scene = scene;
    this.#edit = edit;
  }

  recordSpace(count: number) {
    const notice = this.#scene.notice;
    if (notice && count > 1) this.#spaceClose = { seq: notice.seq, count };
  }

  undo() {
    const tabs =
      this.#spaceClose?.seq === this.#scene.notice?.seq
        ? this.#spaceClose?.count
        : this.#scene.closedSpaceLength();
    return tabs === undefined ? this.#undoOne() : this.#undoSpace(tabs);
  }

  async #restoreLast(): Promise<{ closed: ClosedPlace; receipt: LayoutReceipt } | undefined> {
    const closed = this.#scene.lastClosed();
    if (!closed) return undefined;
    const { closedSpace, ...intent } = closed.restore();
    const receipt = await this.#edit({
      kind: "restore-closed",
      ...intent,
      closedSpace: closedSpaceSchema.parse(closedSpace),
    });
    this.#scene.popClosed();
    return { closed, receipt };
  }

  #showRestored({ restored, obsolete }: LayoutReceipt): TabPlace | undefined {
    if (!restored || obsolete) return undefined;
    const { spaceId, tabId, paneId } = restored;
    this.#scene.selectTab(spaceId, tabId);
    this.#scene.focusPane(paneId);
    return { spaceId, tabId };
  }

  async #undoOne(): Promise<TabPlace | undefined> {
    const last = await this.#restoreLast();
    if (!last) return undefined;
    const place = this.#showRestored(last.receipt);
    const { moved = false, exited = 0 } = last.receipt.restored ?? {};
    this.#scene.recordRestored(last.closed, place !== undefined, moved, exited);
    return place;
  }

  async #undoSpace(tabs: number): Promise<TabPlace | undefined> {
    let front: TabPlace | undefined;
    let open = 0;
    let ended = 0;
    for (let tab = 0; tab < tabs; tab += 1) {
      // One after the other: each tab returns to a place beside the one before.
      const last = await this.#restoreLast();
      if (!last) break;
      if (this.#spaceClose) this.#spaceClose.count -= 1;
      // The tab that was in front closed last, so it is the first to come back.
      const place = front ? undefined : this.#showRestored(last.receipt);
      front ??= place;
      const { restored, obsolete } = last.receipt;
      const shown =
        restored && !obsolete ? Math.max(0, last.closed.terminalCount - restored.exited) : 0;
      open += shown;
      ended += last.closed.terminalCount - shown;
    }
    this.#spaceClose = undefined;
    this.#scene.recordSpaceRestored(open, ended);
    return front;
  }
}
