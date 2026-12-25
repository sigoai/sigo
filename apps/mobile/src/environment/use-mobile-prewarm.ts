import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { useEffect } from "react";

import { syncMobilePrewarm } from "./relay.ts";

/**
 * Connects to the account's computers before they are opened. A connection keeps a cloud computer
 * running, so one is left out until the usage says that it runs and has time left.
 */
export function useMobilePrewarm(
  service: URL,
  computers: AccountEnvironments["environments"] | undefined,
  usage: CloudUsageSummary | undefined,
) {
  useEffect(() => {
    if (!computers) return;
    const states = new Map(usage?.environments.map((env) => [env.environmentId, env.state]));
    syncMobilePrewarm(
      service,
      computers.filter(({ id, origin }) => {
        const state = states.get(id);
        if (state === undefined) return origin?.kind !== "cloud";
        return state === "running" && !usage?.exhausted;
      }),
    );
  }, [service, computers, usage]);
}
