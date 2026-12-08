// Link hover highlighting and opening: underline and pointer cursor on hover, open on Cmd / Ctrl + click.
import type { TerminalModel } from "../model.ts";
import type { TerminalFileAction } from "../view-api.ts";
import type { CellPoint } from "./cells.ts";
import { linkAt } from "./links.ts";
import type { Link } from "./links.ts";
import type { PointerPaint } from "./paint.ts";

export interface LinkHoverHost {
  readonly root: HTMLElement;
  readonly paint: PointerPaint;
  readonly fileLinks?: TerminalFileAction | undefined;
  terminal(): TerminalModel;
  offset(): number;
  requestRender(): void;
}

function sameLink(left: Link | null, right: Link | null): boolean {
  if (left === right) return true;
  return (
    left !== null &&
    right !== null &&
    left.uri === right.uri &&
    left.file?.target.kind === right.file?.target.kind &&
    left.file?.rawValue === right.file?.rawValue &&
    left.file?.line === right.file?.line &&
    left.file?.column === right.file?.column &&
    (left.file?.target.kind !== "relative" ||
      (right.file?.target.kind === "relative" &&
        left.file.target.directoryUri === right.file.target.directoryUri)) &&
    left.row === right.row &&
    left.startCol === right.startCol &&
    left.endCol === right.endCol
  );
}

function abortController(controller: AbortController | null): null {
  controller?.abort();
  return null;
}

/** Span of a hovered link in the viewport (row and cols are viewport coordinates; cols are a closed interval). */
export interface ViewportLink {
  readonly row: number;
  readonly startCol: number;
  readonly endCol: number;
}

export class LinkHover {
  readonly #host: LinkHoverHost;
  #hovered: Link | null = null;
  #candidate: Link | null = null;
  #checkAbort: AbortController | null = null;
  #openAbort: AbortController | null = null;

  constructor(host: LinkHoverHost) {
    this.#host = host;
  }

  /** Clear hover visual state and cancel any in-flight hover verification without aborting an active open. */
  reset(): void {
    this.#checkAbort = abortController(this.#checkAbort);
    this.#candidate = null;
    this.hover(null);
  }

  /** Dispose link state on view teardown, aborting both hover verification and any in-flight open. */
  dispose(): void {
    this.reset();
    this.#openAbort = abortController(this.#openAbort);
  }

  get trackingFile(): boolean {
    return this.#candidate !== null;
  }

  /** True only when the file currently under the pointer has been verified. */
  hoverAt(point: CellPoint, meta: boolean, filesOnly = false): boolean {
    const action = this.#host.fileLinks;
    const hit = linkAt(this.#host.terminal(), point, meta && Boolean(action));
    const link = filesOnly && !hit?.file ? null : hit;
    if (!link?.file || !action) {
      this.#checkAbort = abortController(this.#checkAbort);
      this.#candidate = null;
      this.hover(link);
      return false;
    }
    if (sameLink(link, this.#candidate)) return sameLink(link, this.#hovered);
    this.#checkAbort = abortController(this.#checkAbort);
    const controller = new AbortController();
    this.#checkAbort = controller;
    this.#candidate = link;
    this.hover(null);
    void action("check", link.file, controller.signal).then(
      (allowed) => {
        if (this.#checkAbort === controller) this.#checkAbort = null;
        if (
          !controller.signal.aborted &&
          allowed &&
          this.#candidate === link &&
          sameLink(link, linkAt(this.#host.terminal(), point, true))
        )
          this.hover(link);
      },
      () => {
        if (this.#checkAbort === controller) this.#checkAbort = null;
      },
    );
    return false;
  }

  fileAt(point: CellPoint, verified: boolean): Link | null {
    if (!this.#host.fileLinks) return null;
    const hit = linkAt(this.#host.terminal(), point, true);
    return hit?.file && (!verified || sameLink(hit, this.#hovered)) ? hit : null;
  }

  openFile(point: CellPoint, pressed: Link): boolean {
    const action = this.#host.fileLinks;
    const hit = this.fileAt(point, false);
    if (!hit?.file || !action || !sameLink(hit, pressed)) return false;
    this.#openAbort = abortController(this.#openAbort);
    const controller = new AbortController();
    this.#openAbort = controller;
    void action("open", hit.file, controller.signal).then(
      () => {
        if (this.#openAbort === controller) this.#openAbort = null;
      },
      () => {
        if (this.#openAbort === controller) this.#openAbort = null;
      },
    );
    return true;
  }

  /** Keep the existing web link gesture independent of the desktop file action. */
  openUrl(point: CellPoint): boolean {
    const link = linkAt(this.#host.terminal(), point);
    if (!link) return false;
    // Matches the Terminal package: open in a new window without an opener.
    window.open(link.uri, "_blank", "noopener,noreferrer");
    return true;
  }

  /** Hovered link position in viewport coordinates (for external renderer underlining, SIGO-185); null when none. */
  get hovered(): ViewportLink | null {
    const link = this.#hovered;
    if (!link) return null;
    const host = this.#host;
    const row = link.row - host.terminal().getScrollbackLength() + host.offset();
    return { row, startCol: link.startCol, endCol: link.endCol };
  }

  private hover(link: Link | null): void {
    if (sameLink(this.#hovered, link)) return;
    this.#hovered = link;
    const host = this.#host;
    host.root.style.cursor = link ? "pointer" : "";
    if (link) {
      const row = link.row - host.terminal().getScrollbackLength() + host.offset();
      host.paint.setHoveredLinkRange({
        startX: link.startCol,
        startY: row,
        endX: link.endCol,
        endY: row,
      });
    } else {
      host.paint.setHoveredLinkRange(null);
    }
    host.requestRender();
  }
}
