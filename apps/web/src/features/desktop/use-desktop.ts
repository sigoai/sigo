import {
  accountQueryKeys,
  clearServiceAccountQueries,
  hostAccountEnvironmentsQueryOptions,
  hostAccountQueryOptions,
} from "@sigo/accounts/headless";
import { clearSessionInviteLinkSecrets } from "@sigo/workspaces/headless";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { RemovableComputer, RemoveComputerOutcome } from "../computers/remove-computer.tsx";
import { clearWebService } from "../security/access-scopes.ts";
import { desktopRemoveEnvironmentResultSchema } from "./desktop-workbench.ts";
import { readDesktopService } from "./host-relay-account.ts";
import { useDesktopBridge } from "./use-desktop-bridge.ts";

/** Desktop Account state; re-reads when the main process notifies of changes. */
export function useDesktopAccount() {
  const desktop = useDesktopBridge();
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
      if (service) await clearWebService(service.origin);
    },
    onSuccess: async () => {
      if (service) {
        clearSessionInviteLinkSecrets(queryClient, service.origin);
        await clearServiceAccountQueries(queryClient, service.origin);
      }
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

/**
 * Remove an offline computer through the main process (it holds the Account bearer), then refresh the list and the
 * Account state: freeing a slot or a stale record can link this computer again. Undefined on Desktop builds without it.
 */
export function useDesktopRemoveEnvironment() {
  const desktop = useDesktopBridge();
  const queryClient = useQueryClient();
  const service = desktop ? readDesktopService(desktop) : undefined;
  const removeEnvironment = desktop?.removeEnvironment;
  if (!removeEnvironment) return undefined;
  return {
    remove: async ({ id, generation }: RemovableComputer): Promise<RemoveComputerOutcome> =>
      desktopRemoveEnvironmentResultSchema.parse(
        await removeEnvironment({ environmentId: id, generation }),
      ),
    refresh: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: accountQueryKeys.host() }),
        service &&
          queryClient.invalidateQueries({
            queryKey: accountQueryKeys.hostEnvironments(service.origin),
          }),
      ]),
  };
}
