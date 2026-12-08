import {
  accountQueryKeys,
  clearServiceAccountQueries,
  hostAccountEnvironmentsQueryOptions,
  hostAccountQueryOptions,
} from "@sigo/accounts/headless";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { clearAllFilesSnapshots } from "../files/files-snapshot-idb.ts";
import { readDesktopService } from "./host-relay-account.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";

/** Desktop Account state; re-reads when the main process notifies of changes. */
export function useDesktopAccount() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  const origin = desktop ? (readDesktopService(desktop)?.origin ?? "") : "";
  useEffect(
    () =>
      desktop?.onAccountChange(() => {
        void queryClient.invalidateQueries({ queryKey: accountQueryKeys.host() });
        void queryClient.invalidateQueries({
          queryKey: accountQueryKeys.scope(origin),
        });
      }),
    [desktop, origin, queryClient],
  );
  return useQuery(hostAccountQueryOptions(desktop ? () => desktop.account() : undefined));
}

export function useDesktopSignOut() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  const service = desktop ? readDesktopService(desktop) : undefined;
  return useMutation({
    mutationKey: accountQueryKeys.host(),
    retry: false,
    networkMode: "always",
    mutationFn: async () => {
      await desktop?.signOut();
      await clearAllFilesSnapshots();
    },
    onSuccess: async () => {
      if (service) await clearServiceAccountQueries(queryClient, service.origin);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: accountQueryKeys.host() }),
  });
}

/** "My computers": polled while signed in; session expiry from IPC triggers an Account update. */
export function useDesktopEnvironments(enabled: boolean) {
  const desktop = useDesktopBridge();
  const service = desktop ? readDesktopService(desktop) : undefined;
  return useQuery(
    hostAccountEnvironmentsQueryOptions(
      service?.origin ?? "",
      enabled && desktop ? () => desktop.environments() : undefined,
    ),
  );
}
