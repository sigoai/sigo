import {
  FILES_PREFETCH_DELAY_MS,
  FILES_PREFETCH_WINDOW_BYTES,
  isSensitiveFilePath,
} from "../contract.ts";

// React-free hover prefetch controller (ADR-0038, ADR-0039, SIGO-421):
// waits 120 ms before requesting the first metadata frame + first 64 KiB content window at prefetch
// priority, cancels immediately on pointer leave, and NEVER prefetches sensitive files.

export interface FilesPrefetchTarget {
  readonly environmentKey: string;
  readonly rootHandle: string;
  readonly path: string;
  readonly revision: number;
}

export interface FilesPrefetchControllerOptions {
  readonly delayMs?: number | undefined;
  readonly windowBytes?: number | undefined;
  readonly onPrefetch: (
    target: FilesPrefetchTarget,
    windowBytes: number,
    signal: AbortSignal,
  ) => void | Promise<void>;
}

export interface FilesPrefetchController {
  hoverStart(target: FilesPrefetchTarget): void;
  hoverEnd(path?: string): void;
  dispose(): void;
}

function targetKey(target: FilesPrefetchTarget): string {
  return `${target.environmentKey}\0${target.rootHandle}\0${target.path}\0${target.revision}`;
}

export function createFilesPrefetchController(
  options: FilesPrefetchControllerOptions,
): FilesPrefetchController {
  const delayMs = options.delayMs ?? FILES_PREFETCH_DELAY_MS;
  const windowBytes = options.windowBytes ?? FILES_PREFETCH_WINDOW_BYTES;

  let activePath: string | undefined;
  let activeKey: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: AbortController | undefined;
  let disposed = false;

  function cancelCurrent(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (inFlight) {
      inFlight.abort();
      inFlight = undefined;
    }
    activePath = undefined;
    activeKey = undefined;
  }

  return {
    hoverStart(target): void {
      if (disposed) return;
      const key = targetKey(target);
      if (activeKey === key) return;
      cancelCurrent();
      // Sensitive files (.env*, *.pem, *.key, id_*, *.p12, .npmrc, .netrc) are NEVER prefetched.
      if (isSensitiveFilePath(target.path)) return;

      activePath = target.path;
      activeKey = key;
      timer = setTimeout(() => {
        timer = undefined;
        if (disposed || activeKey !== key) return;
        const controller = new AbortController();
        inFlight = controller;
        void Promise.resolve(options.onPrefetch(target, windowBytes, controller.signal)).catch(
          () => {
            // Prefetch failures are non-fatal; explicit open handles user-facing errors.
          },
        );
      }, delayMs);
    },

    hoverEnd(path): void {
      if (path !== undefined && activePath !== path) return;
      cancelCurrent();
    },

    dispose(): void {
      disposed = true;
      cancelCurrent();
    },
  };
}
