import type { LayoutReceipt } from "@sigo/layout/client";
import { closedSpaceSchema, type LayoutIntent } from "@sigo/layout/contract";
import type { ClosedPlace, CloseNotice, LayoutScene } from "@sigo/terminal-engine/bindings";

import type { TabPlace } from "./core-layout.ts";

interface SpaceUndo {
  readonly seq: number;
  readonly partialText: string | undefined;
  front: TabPlace | undefined;
  open: number;
  ended: number;
}

/** A Space closes one tab at a time. Its notice remains undoable after a partial failure. */
export class CloseHistory {
  readonly #scene: LayoutScene;
  readonly #edit: (intent: LayoutIntent) => Promise<LayoutReceipt>;
  #space: SpaceUndo | undefined;

  constructor(scene: LayoutScene, edit: (intent: LayoutIntent) => Promise<LayoutReceipt>) {
    this.#scene = scene;
    this.#edit = edit;
  }

  recordSpace(entries: ClosedPlace[], name: string, agents: string[], stillOpen: boolean) {
    if (!entries.length) return;
    // The scene keeps the whole group, even when it exceeds the individual close limit.
    this.#scene.recordClosedSpace(entries, name, agents);
    const notice = this.#scene.notice;
    if (!notice) return;
    this.#space = {
      seq: notice.seq,
      partialText: stillOpen
        ? `Closed ${entries.length} ${entries.length === 1 ? "tab" : "tabs"}`
        : undefined,
      front: undefined,
      open: 0,
      ended: 0,
    };
  }

  get notice(): CloseNotice | undefined {
    const notice = this.#scene.notice;
    if (this.#space?.seq !== notice?.seq) this.#space = undefined;
    if (notice && this.#space?.partialText) return { ...notice, text: this.#space.partialText };
    return notice;
  }

  undo() {
    const tabs = this.#scene.closedSpaceLength();
    return tabs === undefined || !this.#space
      ? this.#undoOne()
      : this.#undoSpace(tabs, this.#space);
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

  async #undoSpace(tabs: number, group: SpaceUndo): Promise<TabPlace | undefined> {
    // A retry continues after the tabs already restored, keeping the first one's focus.
    if (group.front && !this.#scene.selectTab(group.front.spaceId, group.front.tabId))
      group.front = undefined;
    for (let tab = 0; tab < tabs; tab += 1) {
      // One after the other: each tab returns to a place beside the one before.
      const last = await this.#restoreLast();
      if (!last) break;
      // The tab that was in front closed last, so it is the first to come back.
      group.front ??= this.#showRestored(last.receipt);
      const { restored, obsolete } = last.receipt;
      const shown =
        restored && !obsolete ? Math.max(0, last.closed.terminalCount - restored.exited) : 0;
      group.open += shown;
      group.ended += last.closed.terminalCount - shown;
    }
    this.#scene.recordSpaceRestored(group.open, group.ended);
    return group.front;
  }
}
