import type { AccountEnvironments } from "@sigo/relay/contract";

import { useAccountBotsFrom } from "../../bots/bots-api.ts";
import { useKeptMessages } from "../../bots/use-kept-messages.ts";
import type { EnvironmentSession } from "../../environment/environment-context.ts";

/** Bots of every computer of the account, cloud ones included. */
export function useSidebarBots(
  /** Reaches the account's computers; undefined while the account has none. */
  scope: EnvironmentSession | undefined,
  openEnvironmentId: string | undefined,
  /** The account's list, and what became of it. */
  directory: {
    readonly computers: AccountEnvironments["environments"] | undefined;
    readonly connected: readonly string[];
    readonly failed: boolean;
    readonly retry: () => void;
  },
) {
  const computers = directory.computers ?? [];
  useKeptMessages(scope, computers);
  const ids = new Set(computers.map(({ id }) => id));
  // The open computer has Bots to show before the account's list arrives.
  if (openEnvironmentId) ids.add(openEnvironmentId);
  const list = useAccountBotsFrom(
    scope,
    openEnvironmentId,
    [...ids],
    computers.map(({ id, name, online, origin }) => ({
      environmentId: id,
      name,
      offline: !online,
      connected: directory.connected.includes(id),
      isCloud: origin?.kind === "cloud",
    })),
  );
  if (directory.computers) return list;
  return {
    ...list,
    status: directory.failed ? ("failed" as const) : ("loading" as const),
    retry: () => {
      directory.retry();
      list.retry();
    },
  };
}
