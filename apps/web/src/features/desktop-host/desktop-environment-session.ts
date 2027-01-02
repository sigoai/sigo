import { environmentClient } from "../environment/environment-api.ts";
import type { EnvironmentSession } from "../environment/environment-context.ts";

/** Reaches the computers of the account through the Rust carrier, with `environmentId` as the one in front. */
export function desktopEnvironmentSession(service: URL, environmentId: string): EnvironmentSession {
  const client = environmentClient({ via: "local", environmentId });
  return {
    host: true,
    environmentId,
    local: true,
    localEnvironmentId: environmentId,
    service,
    relayAccount: undefined,
    client,
  };
}
