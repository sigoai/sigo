import type { FilesWatchEvent, FilesWatchFileChange } from "@sigo/files/contract";

// Lightweight in-memory pub/sub bus for coalesced `watch.event` notifications (ADR-0038, SIGO-423).
// Kept separate from query invalidation helpers so `file-read-query.ts` and `file-diff-query.ts`
// can subscribe open sensitive files without introducing circular imports.

export type FilesWatchEventListener = (event: FilesWatchEvent) => void;
export type FilePathChangedListener = (change: FilesWatchFileChange) => void;

const rootListeners = new Map<string, Set<FilesWatchEventListener>>();

function watchBusKey(environmentId: string, rootHandle: string): string {
  return `${environmentId}\0${rootHandle}`;
}

/** Publish a coalesced `watch.event` to any subscribed Web views (Peek, File panes, Changes, open sensitive files). */
export function publishFilesWatchEvent(environmentId: string, event: FilesWatchEvent): void {
  const listeners = rootListeners.get(watchBusKey(environmentId, event.root));
  if (!listeners || listeners.size === 0) return;
  for (const listener of Array.from(listeners)) {
    listener(event);
  }
}

/** Subscribe to all coalesced watch events for a given `(environmentId, rootHandle)`. */
export function subscribeFilesWatchEvents(
  environmentId: string,
  rootHandle: string,
  listener: FilesWatchEventListener,
): () => void {
  const key = watchBusKey(environmentId, rootHandle);
  let set = rootListeners.get(key);
  if (!set) {
    set = new Set();
    rootListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = rootListeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      rootListeners.delete(key);
    }
  };
}

/** Subscribe to changes affecting a specific open file path (fires on matching file event or overflow). */
export function subscribeFilePathChanged(
  environmentId: string,
  rootHandle: string,
  filePath: string,
  listener: FilePathChangedListener,
): () => void {
  return subscribeFilesWatchEvents(environmentId, rootHandle, (event) => {
    const matched = event.files.find((item) => item.path === filePath);
    if (matched) {
      listener(matched);
      return;
    }
    if (event.overflow) {
      listener({ path: filePath, kind: "update" });
    }
  });
}
