import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import {
  desktopUpdateSnapshotSchema,
  type DesktopUpdateSnapshot,
  type DesktopWorkbench,
} from "./desktop-workbench.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";

/** Canonical React Query key shared by Settings, update toasts, and required-update banners. */
export const desktopUpdatesQueryKey = ["desktop-updates"] as const;

interface SharedSubscription {
  count: number;
  readonly unsubscribe: () => void;
}

const subscriptions = new WeakMap<DesktopWorkbench, WeakMap<QueryClient, SharedSubscription>>();

/**
 * Ref-counted IPC subscription helper keyed by `(desktop, queryClient)`: ensures mounting multiple
 * Desktop update consumers (`DesktopUpdateToastHost`, `DesktopRequiredUpdateBanner`, Settings, etc.)
 * registers at most one `desktop.updates.onChange` listener and unsubscribes cleanly when unmounted.
 */
export function subscribeDesktopUpdates(
  desktop: DesktopWorkbench,
  queryClient: QueryClient,
): () => void {
  const updates = desktop.updates;
  if (!updates) return () => undefined;

  let byClient = subscriptions.get(desktop);
  if (!byClient) {
    byClient = new WeakMap<QueryClient, SharedSubscription>();
    subscriptions.set(desktop, byClient);
  }

  let entry = byClient.get(queryClient);
  if (!entry) {
    const unsubscribe = updates.onChange((raw) => {
      const parsed = desktopUpdateSnapshotSchema.safeParse(raw);
      if (parsed.success) {
        queryClient.setQueryData(desktopUpdatesQueryKey, parsed.data);
      } else {
        void queryClient.invalidateQueries({ queryKey: desktopUpdatesQueryKey });
      }
    });
    entry = { count: 0, unsubscribe };
    byClient.set(queryClient, entry);
  }

  entry.count += 1;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = subscriptions.get(desktop)?.get(queryClient);
    if (!current || current !== entry) return;
    current.count -= 1;
    if (current.count <= 0) {
      subscriptions.get(desktop)?.delete(queryClient);
      current.unsubscribe();
    }
  };
}

function parseSnapshot(raw: unknown): DesktopUpdateSnapshot {
  const parsed = desktopUpdateSnapshotSchema.safeParse(raw);
  if (!parsed.success) throw new Error("Invalid desktop update state.");
  return parsed.data;
}

async function readDesktopUpdates(
  desktop: DesktopWorkbench | undefined,
): Promise<DesktopUpdateSnapshot> {
  return parseSnapshot(await desktop?.updates?.state());
}

/** Reads the current Desktop update snapshot and subscribes to live main-process updates. */
export function useDesktopUpdates() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!desktop?.updates) return undefined;
    return subscribeDesktopUpdates(desktop, queryClient);
  }, [desktop, queryClient]);

  return useQuery({
    queryKey: desktopUpdatesQueryKey,
    queryFn: () => readDesktopUpdates(desktop),
    enabled: Boolean(desktop?.updates),
    retry: false,
  });
}

export function useCheckForDesktopUpdates() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => parseSnapshot(await desktop?.updates?.check()),
    onSuccess: (snapshot) => queryClient.setQueryData(desktopUpdatesQueryKey, snapshot),
    onSettled: () => queryClient.invalidateQueries({ queryKey: desktopUpdatesQueryKey }),
  });
}

export function useDownloadDesktopUpdate() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => parseSnapshot(await desktop?.updates?.download()),
    onSuccess: (snapshot) => queryClient.setQueryData(desktopUpdatesQueryKey, snapshot),
    onSettled: () => queryClient.invalidateQueries({ queryKey: desktopUpdatesQueryKey }),
  });
}

export function useInstallDesktopUpdate() {
  const desktop = useDesktopBridge();
  return useMutation({
    mutationFn: async () => {
      await desktop?.updates?.install();
    },
  });
}

export function useSetDesktopAutoDownload() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (enabled: boolean) =>
      parseSnapshot(await desktop?.updates?.setAutoDownload(enabled)),
    onSuccess: (snapshot) => queryClient.setQueryData(desktopUpdatesQueryKey, snapshot),
    onSettled: () => queryClient.invalidateQueries({ queryKey: desktopUpdatesQueryKey }),
  });
}

export function useDismissDesktopUpdateVersion() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (version: string) =>
      parseSnapshot(await desktop?.updates?.dismissVersion(version)),
    onSuccess: (snapshot) => queryClient.setQueryData(desktopUpdatesQueryKey, snapshot),
    onSettled: () => queryClient.invalidateQueries({ queryKey: desktopUpdatesQueryKey }),
  });
}

export function useOpenDesktopReleaseNotes() {
  const desktop = useDesktopBridge();
  return useMutation({
    mutationFn: async () => {
      await desktop?.updates?.openReleaseNotes();
    },
  });
}

export function useOpenDesktopDownloadPage() {
  const desktop = useDesktopBridge();
  return useMutation({
    mutationFn: async () => {
      await desktop?.updates?.openDownloadPage();
    },
  });
}
