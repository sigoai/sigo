import { snapshotChanged } from "./shell-motion-physics.ts";
import type {
  ShellFrameGeometry,
  ShellMotionSnapshot,
  ShellStageObserver,
} from "./shell-motion-types.ts";

// Stage observers, per-frame geometry listeners, and discrete React snapshot store for ShellMotionController.

export class ShellMotionObservers {
  readonly #stages = new Set<ShellStageObserver>();
  readonly #listeners = new Set<() => void>();
  readonly #frameListeners = new Set<(frame: ShellFrameGeometry) => void>();
  #motionActive = false;
  #snapshot: ShellMotionSnapshot;

  constructor(initialSnapshot: ShellMotionSnapshot) {
    this.#snapshot = initialSnapshot;
  }

  get motionActive(): boolean {
    return this.#motionActive;
  }

  getSnapshot = (): ShellMotionSnapshot => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly snapshotStore = {
    getState: this.getSnapshot,
    getInitialState: this.getSnapshot,
    subscribe: (listener: (next: ShellMotionSnapshot, previous: ShellMotionSnapshot) => void) => {
      let previous = this.#snapshot;
      return this.subscribe(() => {
        const next = this.#snapshot;
        const before = previous;
        previous = next;
        listener(next, before);
      });
    },
  };

  subscribeFrame(listener: (frame: ShellFrameGeometry) => void): () => void {
    this.#frameListeners.add(listener);
    return () => {
      this.#frameListeners.delete(listener);
    };
  }

  registerStage(
    stage: ShellStageObserver,
    maxMainWidthPx: () => number,
    frame: () => ShellFrameGeometry,
  ): () => void {
    this.#stages.add(stage);
    if (this.#motionActive) {
      const current = frame();
      stage.beginShellMotion(maxMainWidthPx(), current);
      stage.syncShellFrame(current);
    }
    return () => {
      this.#stages.delete(stage);
    };
  }

  ensureMotionStarted(maxMainWidthPx: number, frame: () => ShellFrameGeometry): void {
    if (!this.#motionActive) {
      this.#motionActive = true;
      const current = frame();
      for (const stage of this.#stages) {
        stage.beginShellMotion(maxMainWidthPx, current);
      }
      return;
    }
    for (const stage of this.#stages) {
      stage.ensureShellMaxWidth(maxMainWidthPx);
    }
  }

  syncStagesFrame(shellWidth: number, frame: ShellFrameGeometry): void {
    if (shellWidth > 0) {
      for (const stage of this.#stages) {
        stage.syncShellFrame(frame);
      }
    }
    this.notifyFrameListeners(frame);
  }

  notifyFrameListeners(frame: ShellFrameGeometry): void {
    for (const listener of this.#frameListeners) listener(frame);
  }

  endMotion(applyCss: () => void, frame: ShellFrameGeometry): void {
    if (!this.#motionActive) return;
    this.#motionActive = false;
    applyCss();
    this.notifyFrameListeners(frame);
    for (const stage of this.#stages) {
      stage.endShellMotion();
    }
  }

  syncSnapshotIfChanged(next: ShellMotionSnapshot): void {
    if (!snapshotChanged(this.#snapshot, next)) return;
    this.#snapshot = next;
    for (const listener of this.#listeners) listener();
  }

  clear(): void {
    this.#stages.clear();
    this.#listeners.clear();
    this.#frameListeners.clear();
  }
}
