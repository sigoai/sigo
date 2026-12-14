import {
  clampFilesRailWidth,
  dragMaxWidth,
  dragRailWidth,
  dragVelocity,
  shouldSnapClosed,
} from "./shell-motion-physics.ts";
import {
  FILES_FLING_CLOSE_VELOCITY,
  FILES_MIN_WIDTH,
  FILES_SNAP_CLOSE_WIDTH,
  type MutableRail,
} from "./shell-motion-types.ts";

// Pointer drag-resize for the right Files rail: 1:1 tracking, tactile rubber-band near close,
// velocity handoff on release, and fling/snap close detection.

const SETTLE_POSITION_EPS = 0.25;

export interface RailDragPorts {
  readonly right: MutableRail;
  readonly leftPosition: () => number;
  readonly shellWidth: () => number;
  readonly narrow: () => boolean;
  readonly measure: () => void;
  readonly recomputeOverlay: () => void;
  readonly applyCss: () => void;
  readonly syncFrame: () => void;
  readonly syncSnapshot: () => void;
  readonly schedule: () => void;
  readonly settle: (rail: MutableRail) => void;
  readonly skipMotion: () => boolean;
  readonly ensureMotion: (maxMainWidth: number) => void;
  readonly maxMainWidth: () => number;
  readonly persistWidth: (width: number) => void;
}

export class RightRailDrag {
  readonly #ports: RailDragPorts;
  #startX = 0;
  #startWidth = 0;
  #lastX = 0;
  #lastTime = 0;
  #velocityPxPerSec = 0;

  constructor(ports: RailDragPorts) {
    this.#ports = ports;
  }

  /** Begin drag-resize on the right rail's left edge; pre-allocates backing store for the full drag range. */
  start(clientX: number, timestamp: number): void {
    const { right } = this.#ports;
    if (this.#ports.narrow() || !right.open) return;
    this.#ports.measure();
    right.dragging = true;
    right.velocity = 0;
    right.phase = "expanded";
    this.#startX = clientX;
    this.#startWidth = right.position;
    this.#lastX = clientX;
    this.#lastTime = timestamp;
    this.#velocityPxPerSec = 0;
    // Pre-allocate for the widest possible drag outcome (pulling the right rail all the way shut to 0px).
    const maxDragMainWidth = Math.max(0, this.#ports.shellWidth() - this.#ports.leftPosition());
    this.#ports.ensureMotion(maxDragMainWidth);
    this.#ports.applyCss();
    this.#ports.syncFrame();
    this.#ports.syncSnapshot();
  }

  /** Update width directly from pointer movement. */
  move(clientX: number, timestamp: number): void {
    const { right } = this.#ports;
    if (!right.dragging) return;
    const rawWidth = this.#startWidth + (this.#startX - clientX);
    const nextWidth = dragRailWidth(
      rawWidth,
      dragMaxWidth({
        overlay: right.overlay,
        shellWidth: this.#ports.shellWidth(),
        leftPosition: this.#ports.leftPosition(),
      }),
    );

    const dtMs = timestamp - this.#lastTime;
    const velocity = dragVelocity(this.#velocityPxPerSec, this.#lastX, clientX, dtMs);
    this.#velocityPxPerSec = velocity;
    if (dtMs > 0) {
      this.#lastX = clientX;
      this.#lastTime = timestamp;
    }

    const prevOverlay = right.overlay;
    const prevFullWidth = right.fullWidth;
    right.position = nextWidth;
    if (nextWidth >= FILES_MIN_WIDTH) right.fullWidth = clampFilesRailWidth(nextWidth);
    this.#ports.recomputeOverlay();
    this.#ports.applyCss();
    this.#ports.syncFrame();
    if (prevOverlay !== right.overlay || prevFullWidth !== right.fullWidth) {
      this.#ports.syncSnapshot();
    }
  }

  /** Finish drag-resize; returns whether the drag should snap the Files rail closed. */
  end(cancelled = false): { readonly shouldClose: boolean; readonly width: number } {
    const { right } = this.#ports;
    if (!right.dragging) return { shouldClose: false, width: right.fullWidth };
    right.dragging = false;
    const shouldClose = shouldSnapClosed({
      cancelled,
      velocity: this.#velocityPxPerSec,
      position: right.position,
      snapWidth: FILES_SNAP_CLOSE_WIDTH,
      flingVelocity: FILES_FLING_CLOSE_VELOCITY,
    });

    if (shouldClose) {
      right.velocity = Math.min(this.#velocityPxPerSec, -200);
      right.open = false;
      right.target = 0;
      if (this.#ports.skipMotion() || right.position <= SETTLE_POSITION_EPS) {
        this.#ports.settle(right);
        return { shouldClose: true, width: right.fullWidth };
      }
      right.phase = "collapsing";
      this.#ports.ensureMotion(this.#ports.maxMainWidth());
      this.#ports.applyCss();
      this.#ports.syncFrame();
      this.#ports.syncSnapshot();
      this.#ports.schedule();
      return { shouldClose: true, width: right.fullWidth };
    }

    const finalWidth = clampFilesRailWidth(right.position);
    right.fullWidth = finalWidth;
    right.target = finalWidth;
    this.#ports.persistWidth(finalWidth);

    if (this.#ports.skipMotion() || Math.abs(right.position - finalWidth) <= SETTLE_POSITION_EPS) {
      this.#ports.settle(right);
      return { shouldClose: false, width: finalWidth };
    }

    right.velocity = this.#velocityPxPerSec * 0.5;
    right.phase = "expanding";
    this.#ports.applyCss();
    this.#ports.syncFrame();
    this.#ports.syncSnapshot();
    this.#ports.schedule();
    return { shouldClose: false, width: finalWidth };
  }
}
