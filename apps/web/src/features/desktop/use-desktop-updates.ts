import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { resolvePrimaryDesktopUpdateAction } from "./desktop-update-action.ts";
import {
  desktopUpdateSnapshotSchema,
  type DesktopUpdateSnapshot,
  type DesktopWorkbench,
} from "./desktop-workbench.ts";
import { sharedBridgeSubscription } from "./shared-bridge-subscription.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";

/** Canonical React Query key shared by Settings, update toasts, and required-update banners. */
export const desktopUpdatesQueryKey = ["desktop-updates"] as const;

/**
 * Multiple Desktop update consumers (`DesktopUpdateToastHost`, `DesktopRequiredUpdateBanner`, Settings, etc.) share one
 * `desktop.updates.onChange` listener.
 */
export const subscribeDesktopUpdates = sharedBridgeSubscription(
  (desktop, queryClient) =>
    desktop.updates?.onChange((raw) => {
      const parsed = desktopUpdateSnapshotSchema.safeParse(raw);
      if (parsed.success) {
        queryClient.setQueryData(desktopUpdatesQueryKey, parsed.data);
      } else {
        void queryClient.invalidateQueries({ queryKey: desktopUpdatesQueryKey });
      }
    }) ?? (() => undefined),
);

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

/**
 * One action that brings Desktop up to date, for places that need a newer version: it checks and starts the download, and
 * once the update is downloaded it restarts. `label` is undefined when this copy cannot update itself.
 */
export function useUpdateDesktop() {
  const snapshot = useDesktopUpdates().data;
  const check = useCheckForDesktopUpdates();
  const download = useDownloadDesktopUpdate();
  const install = useInstallDesktopUpdate();
  const openDownloadPage = useOpenDesktopDownloadPage();
  const ready = snapshot?.status === "downloaded" || snapshot?.status === "installing";

  function fetchUpdate(known: DesktopUpdateSnapshot) {
    const action =
      known.status === "available_manual" ? resolvePrimaryDesktopUpdateAction(known) : undefined;
    if (action?.kind === "download") download.mutate();
    else if (action?.kind === "open_download_page") openDownloadPage.mutate();
    return action !== undefined;
  }

  let label: string | undefined;
  if (snapshot && snapshot.status !== "disabled")
    label = ready ? "Restart to update" : "Update Desktop";
  return {
    label,
    isPending:
      check.isPending ||
      download.isPending ||
      install.isPending ||
      snapshot?.status === "checking" ||
      snapshot?.status === "downloading" ||
      snapshot?.status === "installing",
    run() {
      if (!snapshot) return;
      if (ready) install.mutate();
      else if (!fetchUpdate(snapshot)) check.mutate(undefined, { onSuccess: fetchUpdate });
    },
  };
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
