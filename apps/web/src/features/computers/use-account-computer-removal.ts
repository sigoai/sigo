import { useRefreshAccountEnvironments } from "@sigo/accounts/headless";

import { AccountSessionExpired, removeAccountEnvironment } from "../account/account-api.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { useComputerRemoval, type ComputerRemoval } from "./remove-computer.tsx";

/** Removes an offline computer from the signed-in account, then reads the list again. */
export function useAccountComputerRemoval(service: URL): ComputerRemoval {
  const desktopHost = useDesktopHost();
  const refresh = useRefreshAccountEnvironments(service.origin);
  return useComputerRemoval(async ({ id, generation }) => {
    try {
      return await removeAccountEnvironment(service, id, generation, desktopHost);
    } catch (error) {
      // An ended session leaves the page through the session query; the dialog just closes.
      if (error instanceof AccountSessionExpired) return "signed_out";
      throw error;
    }
  }, refresh);
}
