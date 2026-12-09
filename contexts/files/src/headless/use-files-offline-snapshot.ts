import { useEffect, useRef, useState } from "react";

import type { FilesSnapshotCache, FilesTreeModel, FilesTreeStoreState } from "../client.ts";
import { useFilesTreeState, useShallow } from "./files-selectors.ts";

// Headless React hook managing offline Files tree snapshots (ADR-0039, SIGO-426):
// - While online, persists loaded directory entries, Git change marks/summary, expansion state,
//   and root metadata (never file contents) into `FilesSnapshotCache`.
// - While offline, hydrates the last saved snapshot when no live tree is in memory and exposes `savedAt`.

const SAVE_DEBOUNCE_MS = 50;

export interface UseFilesOfflineSnapshotOptions {
  /** Whether the Files rail is currently open. */
  readonly enabled: boolean;
  readonly accessSignal?: AbortSignal | undefined;
  /** Whether the target Computer or Files channel is currently offline. */
  readonly offline: boolean;
  /** Target Environment ID (used for snapshot lookup and isolation). */
  readonly environmentId: string;
  /** Focused terminal key (`<coreId>:<address>`) to match offline reloads to the right root. */
  readonly terminalKey?: string | undefined;
  readonly model: FilesTreeModel;
  readonly cache: FilesSnapshotCache | undefined;
  /** Optional clock override for deterministic tests. */
  readonly now?: (() => number) | undefined;
}

export interface UseFilesOfflineSnapshotResult {
  /** Timestamp (epoch ms) of the currently displayed tree snapshot, or `null` if none exists. */
  readonly savedAt: number | null;
  /** True while reading a saved snapshot from `FilesSnapshotCache` on offline mount. */
  readonly hydrating: boolean;
}

function buildPersistSignature(model: FilesTreeModel, rootKey: string): string | null {
  const snapshot = model.getSnapshot();
  if (snapshot.activeRootKey !== rootKey || !snapshot.activeRoot) return null;
  const loadedDirs = model.getLoadedDirs(rootKey);
  if (loadedDirs.length === 0) return null;
  const dirParts: string[] = [];
  for (const dirPath of loadedDirs) {
    const state = model.getDirState(rootKey, dirPath);
    if (state?.status === "loaded") {
      dirParts.push(
        `${dirPath}:${state.entries.length}:${state.truncated ? 1 : 0}:${state.entries
          .map((e) => `${e.path}:${e.kind}:${e.ignored ? 1 : 0}`)
          .join(",")}`,
      );
    }
  }
  const expanded = Array.from(snapshot.expandedPaths).sort().join(",");
  const changesPart = snapshot.changes
    ? `${snapshot.changes.isGitRepo ? 1 : 0}:${snapshot.changes.unavailable ? 1 : 0}:${snapshot.changes.summary.fileCount}:${snapshot.changes.summary.added}:${snapshot.changes.summary.removed}:${snapshot.changes.entries.map((e) => `${e.path}:${e.status}`).join(",")}`
    : "none";
  return [
    rootKey,
    snapshot.activeRoot.name,
    snapshot.activeRoot.branch ?? "",
    String(snapshot.activeRoot.revision),
    snapshot.computerName ?? "",
    snapshot.isRemoteComputer ? "1" : "0",
    expanded,
    dirParts.join("|"),
    changesPart,
  ].join("\0");
}

export function useFilesOfflineSnapshot(
  options: UseFilesOfflineSnapshotOptions,
): UseFilesOfflineSnapshotResult {
  const { enabled, accessSignal, offline, environmentId, terminalKey, model, cache, now } = options;
  const snapshot = useFilesTreeState(
    model,
    useShallow((state: FilesTreeStoreState) => ({
      activeRoot: state.activeRoot,
      activeRootKey: state.activeRootKey,
      directoryVersion: state.directoryVersion,
      expandedPaths: state.expandedPaths,
      changes: state.changes,
    })),
  );

  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [settledHydrateKey, setSettledHydrateKey] = useState<string | null>(null);

  const lastSavedSignatureRef = useRef<string | null>(null);
  const savedAtByEnvRef = useRef<Map<string, number>>(new Map());
  const pendingSaveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingSaveFnRef = useRef<(() => void) | null>(null);
  const nowRef = useRef(now);

  useEffect(() => {
    nowRef.current = now;
  }, [now]);

  // Synchronize offline flag into FilesTreeModel so unloaded folders show an offline notice instead of skeletons.
  useEffect(() => {
    model.setOffline(offline);
  }, [model, offline]);

  // Persist live loaded tree snapshots to `FilesSnapshotCache` whenever structure, expansion, or Git marks change.
  const activeRootKey = snapshot.activeRootKey;
  const envPrefix = `${environmentId}:`;
  const hasActiveRootForEnv =
    activeRootKey !== null && snapshot.activeRoot !== null && activeRootKey.startsWith(envPrefix);

  useEffect(() => {
    if (!enabled || !cache || offline || !hasActiveRootForEnv || !activeRootKey) {
      return;
    }

    const signature = buildPersistSignature(model, activeRootKey);
    if (!signature || signature === lastSavedSignatureRef.current) return;

    const flushSave = () => {
      if (pendingSaveTimerRef.current !== undefined) {
        clearTimeout(pendingSaveTimerRef.current);
        pendingSaveTimerRef.current = undefined;
      }
      pendingSaveFnRef.current = null;
      if (accessSignal?.aborted) return;
      const timestamp = nowRef.current ? nowRef.current() : Date.now();
      const built = model.exportRootSnapshot(activeRootKey, {
        environmentId,
        terminalKey,
        now: timestamp,
      });
      if (!built) return;
      lastSavedSignatureRef.current = signature;
      savedAtByEnvRef.current.set(environmentId, built.savedAt);
      setSavedAt(built.savedAt);
      void cache.save(built).catch(() => {
        // Non-fatal: storage quota or private browsing errors must never break browsing.
      });
    };

    if (pendingSaveTimerRef.current !== undefined) {
      clearTimeout(pendingSaveTimerRef.current);
    }
    pendingSaveFnRef.current = flushSave;
    pendingSaveTimerRef.current = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
  }, [
    enabled,
    accessSignal,
    cache,
    offline,
    hasActiveRootForEnv,
    activeRootKey,
    environmentId,
    terminalKey,
    model,
    snapshot,
  ]);

  // Flush any pending live snapshot immediately when transitioning offline or unmounting.
  useEffect(() => {
    if (offline && pendingSaveFnRef.current) {
      pendingSaveFnRef.current();
    }
  }, [offline]);

  useEffect(() => {
    return () => {
      if (pendingSaveFnRef.current) {
        pendingSaveFnRef.current();
      }
      if (pendingSaveTimerRef.current !== undefined) {
        clearTimeout(pendingSaveTimerRef.current);
        pendingSaveTimerRef.current = undefined;
      }
    };
  }, []);

  // Hydrate the last saved snapshot from `FilesSnapshotCache` when offline and no live tree is loaded for this environment.
  const hasLoadedInMemory =
    activeRootKey !== null &&
    activeRootKey.startsWith(envPrefix) &&
    model.getLoadedDirs(activeRootKey).length > 0;
  const hydrateKey =
    enabled && offline && cache && !hasLoadedInMemory
      ? `${environmentId}\0${terminalKey ?? ""}`
      : null;
  const hydrating = hydrateKey !== null && settledHydrateKey !== hydrateKey;

  useEffect(() => {
    if (!enabled || !offline || !cache) {
      return;
    }

    if (hasLoadedInMemory) {
      const knownSavedAt = savedAtByEnvRef.current.get(environmentId);
      let cancelled = false;
      if (knownSavedAt !== undefined) {
        queueMicrotask(() => {
          if (!cancelled && !accessSignal?.aborted) setSavedAt(knownSavedAt);
        });
        return () => {
          cancelled = true;
        };
      }
      // Recover savedAt from cache if in-memory tree existed before hook initialized.
      void cache
        .loadLatestForEnvironment(environmentId, terminalKey)
        .then((loaded) => {
          if (cancelled || accessSignal?.aborted) return;
          const ts = loaded?.savedAt ?? (nowRef.current ? nowRef.current() : Date.now());
          savedAtByEnvRef.current.set(environmentId, ts);
          setSavedAt(ts);
        })
        .catch(() => {
          if (cancelled || accessSignal?.aborted) return;
          const ts = nowRef.current ? nowRef.current() : Date.now();
          setSavedAt(ts);
        });
      return () => {
        cancelled = true;
      };
    }

    const activeHydrateKey = hydrateKey;
    let cancelled = false;
    void cache
      .loadLatestForEnvironment(environmentId, terminalKey)
      .then((loaded) => {
        if (cancelled || accessSignal?.aborted) return;
        setSettledHydrateKey(activeHydrateKey);
        if (loaded) {
          savedAtByEnvRef.current.set(environmentId, loaded.savedAt);
          setSavedAt(loaded.savedAt);
          model.hydrateRootSnapshot(loaded);
        } else {
          savedAtByEnvRef.current.delete(environmentId);
          setSavedAt(null);
        }
      })
      .catch(() => {
        if (cancelled || accessSignal?.aborted) return;
        setSettledHydrateKey(activeHydrateKey);
        setSavedAt(null);
      });

    return () => {
      cancelled = true;
    };
  }, [
    enabled,
    accessSignal,
    offline,
    cache,
    environmentId,
    hasLoadedInMemory,
    hydrateKey,
    terminalKey,
    model,
  ]);

  // Reset cached savedAt when the active environment's tree is cleared (e.g., on sign-out or device revocation).
  const displayedSavedAt = hasActiveRootForEnv || hydrating ? savedAt : offline ? null : savedAt;

  return {
    savedAt: displayedSavedAt,
    hydrating,
  };
}
