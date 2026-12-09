import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import {
  desktopUpdateSnapshotSchema,
  type DesktopUpdateSnapshot,
  type DesktopWorkbench,
} from "./desktop-workbench.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";

/** Canonical React Query key shared by Settings, update toasts, and required-update banners. */
export const desktopUpdatesQueryKey = ["desktop-updates"] as const;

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

  useEffect(
    () =>
      desktop?.updates?.onChange((raw) => {
        const parsed = desktopUpdateSnapshotSchema.safeParse(raw);
        if (parsed.success) {
          queryClient.setQueryData(desktopUpdatesQueryKey, parsed.data);
        } else {
          void queryClient.invalidateQueries({ queryKey: desktopUpdatesQueryKey });
        }
      }),
    [desktop, queryClient],
  );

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
