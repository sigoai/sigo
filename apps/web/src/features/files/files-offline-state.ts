import type { FilesChannelClient, FilesChannelState, FilesTreeModel } from "@sigo/files/client";
import { useFilesOfflineSnapshot } from "@sigo/files/headless";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { probeEnvironmentProjection } from "../environment/environment-projection.ts";
import { filesReadAllKey } from "./file-read-query.ts";
import {
  getBrowserFilesSnapshotStore,
  subscribeFilesSnapshotsCleared,
} from "./files-snapshot-idb.ts";

// Coordinates offline detection, IndexedDB snapshot persistence/hydration, relative-age ticking,
// revocation cleanup, and automatic live refresh on reconnect for `FilesRail` (ADR-0039, SIGO-426).

const IDLE_CHANNEL_STATE: FilesChannelState = { status: "idle", endReason: undefined };
const AGE_TICK_MS = 30_000;

function subscribeOptionalChannel(
  client: FilesChannelClient | undefined,
  listener: () => void,
): () => void {
  if (!client) return () => {};
  return client.subscribe(listener);
}

function readOptionalChannelState(client: FilesChannelClient | undefined): FilesChannelState {
  return client ? client.getState() : IDLE_CHANNEL_STATE;
}

export interface UseFilesOfflineCoordinationOptions {
  readonly open: boolean;
  readonly computerOffline: boolean;
  readonly environmentId: string;
  readonly terminalKey: string | undefined;
  readonly envClient: EnvironmentClient;
  readonly channelClient: FilesChannelClient | undefined;
  readonly model: FilesTreeModel;
}

export interface UseFilesOfflineCoordinationResult {
  readonly isOffline: boolean;
  readonly refreshToken: number;
  readonly savedAt: number | null;
  readonly nowMs: number;
  readonly offlineBlockedFile: string | null;
  readonly reportOfflineBlockedFile: (filePath: string) => void;
}

export function useFilesOfflineCoordination(
  options: UseFilesOfflineCoordinationOptions,
): UseFilesOfflineCoordinationResult {
  const { open, computerOffline, environmentId, terminalKey, envClient, channelClient, model } =
    options;
  const queryClient = useQueryClient();

  const channelState = useSyncExternalStore(
    (listener) => subscribeOptionalChannel(channelClient, listener),
    () => readOptionalChannelState(channelClient),
    () => IDLE_CHANNEL_STATE,
  );

  const channelOffline = channelState.status === "reconnecting" || channelState.status === "closed";
  const isOffline = computerOffline || channelOffline;

  const [refreshToken, setRefreshToken] = useState(0);
  const [offlineBlockedFile, setOfflineBlockedFile] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const wasOfflineRef = useRef(isOffline);

  // When transitioning from offline back to online, trigger an automatic live refresh of the tree,
  // working-tree changes, and file-read cache with zero manual user action.
  useEffect(() => {
    const wasOffline = wasOfflineRef.current;
    wasOfflineRef.current = isOffline;
    if (wasOffline && !isOffline) {
      setOfflineBlockedFile(null);
      setRefreshToken((token) => token + 1);
      void queryClient.invalidateQueries({ queryKey: filesReadAllKey() });
    }
  }, [isOffline, queryClient]);

  // If the Files channel reopens while the Environment projection stream is still in backoff,
  // wake the projection stream immediately so both converge online together.
  useEffect(() => {
    if (open && computerOffline && channelState.status === "open") {
      probeEnvironmentProjection(envClient);
    }
  }, [open, computerOffline, channelState.status, envClient]);

  // Clear in-memory tree immediately whenever snapshots are cleared by sign-out or device revocation.
  useEffect(() => {
    return subscribeFilesSnapshotsCleared((clearedEnvId) => {
      if (clearedEnvId === null || clearedEnvId === environmentId) {
        model.clearEnvironment(environmentId);
        setOfflineBlockedFile(null);
      }
    });
  }, [environmentId, model]);

  const { savedAt } = useFilesOfflineSnapshot({
    enabled: open,
    offline: isOffline,
    environmentId,
    terminalKey,
    model,
    store: getBrowserFilesSnapshotStore(),
  });

  // Update the relative age display ("Showing files from N min ago") periodically while offline.
  useEffect(() => {
    if (!open || !isOffline) return;
    const immediate = setTimeout(() => {
      setNowMs(Date.now());
    }, 0);
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, AGE_TICK_MS);
    return () => {
      clearTimeout(immediate);
      clearInterval(timer);
    };
  }, [open, isOffline, savedAt]);

  function reportOfflineBlockedFile(filePath: string): void {
    const segments = filePath.split("/");
    const fileName = segments[segments.length - 1] || filePath;
    setOfflineBlockedFile(fileName);
  }

  return {
    isOffline,
    refreshToken,
    savedAt,
    nowMs,
    offlineBlockedFile: isOffline ? offlineBlockedFile : null,
    reportOfflineBlockedFile,
  };
}
