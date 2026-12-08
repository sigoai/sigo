import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { clearAllFilesSnapshots } from "../files/files-snapshot-idb.ts";
import {
  desktopAccountSchema,
  desktopEnvironmentsSchema,
  type DesktopAccountState,
  type DesktopWorkbench,
} from "./desktop-workbench.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";

// Account and "My computers" exposed by the Desktop main process over IPC. Credentials stay in the main process; local devices are managed via Companion API (`devices/owner-devices.ts`).

const accountKey = ["desktop-account"] as const;
const environmentsKey = ["desktop-environments"] as const;
/** Online status for "My computers" comes from the Relay; Companion sends heartbeats every 10 seconds. */
const ENVIRONMENTS_REFRESH_MS = 10_000;

async function readAccount(desktop: DesktopWorkbench | undefined): Promise<DesktopAccountState> {
  if (!desktop) return { kind: "unavailable" };
  const state = desktopAccountSchema.safeParse(await desktop.account());
  if (!state.success) throw new Error("Invalid desktop account state.");
  return state.data;
}

/** Desktop Account state; re-reads when the main process notifies of changes. */
export function useDesktopAccount() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      desktop?.onAccountChange(() => {
        void queryClient.invalidateQueries({ queryKey: accountKey });
        void queryClient.invalidateQueries({ queryKey: environmentsKey });
      }),
    [desktop, queryClient],
  );
  return useQuery({ queryKey: accountKey, queryFn: () => readAccount(desktop) });
}

export function useDesktopSignOut() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await desktop?.signOut();
      await clearAllFilesSnapshots();
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: accountKey }),
  });
}

async function readEnvironments(desktop: DesktopWorkbench | undefined) {
  const environments = desktopEnvironmentsSchema.safeParse(await desktop?.environments());
  if (!environments.success) throw new Error("Invalid desktop environments.");
  return environments.data ?? null;
}

/** "My computers": polled while signed in; on session expiry the main process signs out and notifies of the Account change. */
export function useDesktopEnvironments(enabled: boolean) {
  const desktop = useDesktopBridge();
  return useQuery({
    queryKey: environmentsKey,
    queryFn: () => readEnvironments(desktop),
    enabled: enabled && Boolean(desktop),
    retry: false,
    refetchInterval: ENVIRONMENTS_REFRESH_MS,
  });
}
