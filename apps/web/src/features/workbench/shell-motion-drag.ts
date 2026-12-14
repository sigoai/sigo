import {
  clampRightRailWidth,
  dragMaxWidth,
  dragRailWidth,
  dragVelocity,
  SETTLE_POSITION_EPS,
  shouldSnapClosed,
} from "./shell-motion-physics.ts";
import {
  RIGHT_RAIL_FLING_CLOSE_VELOCITY,
  RIGHT_RAIL_PROFILES,
  RIGHT_RAIL_SNAP_CLOSE_WIDTH,
  type ActiveRightRailProfile,
  type MutableRail,
  type RightRailProfile,
} from "./shell-motion-types.ts";

// Pointer drag-resize for the contextual Right rail: 1:1 tracking, tactile rubber-band near close,
// velocity handoff on release, and fling/snap close detection.

export interface RailDragPorts {
  readonly right: MutableRail;
  readonly rightProfile: () => RightRailProfile;
  readonly leftPosition: () => number;
  readonly shellWidth: () => number;
  readonly narrow: () => boolean;
  readonly measure: () => void;
  readonly recomputeOverlay: () => void;
  readonly effectiveRightWidth: () => number;
  readonly applyCss: () => void;
  readonly syncFrame: () => void;
  readonly syncSnapshot: () => void;
  readonly schedule: () => void;
  readonly settle: (rail: MutableRail) => void;
  readonly skipMotion: () => boolean;
  readonly ensureMotion: (maxMainWidth: number) => void;
  readonly maxMainWidth: () => number;
  readonly persistWidth: (profile: ActiveRightRailProfile, width: number) => void;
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

  /** Begin pointer drag-resize on the right rail left edge; pre-allocates backing store for full drag range. */
  start(clientX: number, timestamp: number): void {
    const { right } = this.#ports;
    this.#ports.measure();
    if (this.#ports.rightProfile() === "none" || this.#ports.narrow() || !right.open) return;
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

  /** Update right rail width directly from pointer movement (1:1 tracking with tactile rubber-band near close). */
  move(clientX: number, timestamp: number): void {
    const { right } = this.#ports;
    const profile = this.#ports.rightProfile();
    if (!right.dragging || profile === "none") return;
    const { minWidth } = RIGHT_RAIL_PROFILES[profile];
    const rawWidth = this.#startWidth + (this.#startX - clientX);
    const nextWidth = dragRailWidth(
      rawWidth,
      minWidth,
      dragMaxWidth({
        profile,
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
    if (nextWidth >= minWidth) {
      right.fullWidth = clampRightRailWidth(profile, nextWidth);
    }
    this.#ports.recomputeOverlay();
    this.#ports.applyCss();
    this.#ports.syncFrame();
    if (prevOverlay !== right.overlay || prevFullWidth !== right.fullWidth) {
      this.#ports.syncSnapshot();
    }
  }

  /** Finish pointer drag-resize; returns whether the drag should snap the right rail closed. */
  end(cancelled = false): { readonly shouldClose: boolean; readonly width: number } {
    const { right } = this.#ports;
    const profile = this.#ports.rightProfile();
    if (!right.dragging || profile === "none") {
      return { shouldClose: false, width: right.fullWidth };
    }
    right.dragging = false;
    const shouldClose = shouldSnapClosed({
      cancelled,
      velocity: this.#velocityPxPerSec,
      position: right.position,
      snapWidth: RIGHT_RAIL_SNAP_CLOSE_WIDTH,
      flingVelocity: RIGHT_RAIL_FLING_CLOSE_VELOCITY,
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

    const finalWidth = clampRightRailWidth(profile, right.position);
    right.fullWidth = finalWidth;
    this.#ports.persistWidth(profile, finalWidth);
    this.#ports.recomputeOverlay();
    const settledTarget = this.#ports.effectiveRightWidth();
    right.target = settledTarget;

    if (
      this.#ports.skipMotion() ||
      Math.abs(right.position - settledTarget) <= SETTLE_POSITION_EPS
    ) {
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
