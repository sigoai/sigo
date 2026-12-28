import type { AccountEnvironments } from "@sigo/relay/contract";
import { useState } from "react";

import { useAccountBotsFrom } from "../../bots/bots-api.ts";
import type { EnvironmentSession } from "../../environment/environment-context.ts";

/** Bots of every computer of the account, cloud ones included. */
export function useSidebarBots(
  /** Reaches the account's computers; undefined while the account has none. */
  scope: EnvironmentSession | undefined,
  openEnvironmentId: string | undefined,
  /** Computers whose Inbox answers this browser: asking them for their Bots wakes and asks nobody. */
  connected: readonly string[],
  /** The account's list, and what became of it. */
  directory: {
    readonly computers: AccountEnvironments["environments"] | undefined;
    readonly failed: boolean;
    readonly retry: () => void;
  },
) {
  const computers = directory.computers ?? [];
  const ids = new Set(computers.map(({ id }) => id));
  // The open computer has Bots to show before the account's list arrives.
  if (openEnvironmentId) ids.add(openEnvironmentId);
  const list = useAccountBotsFrom(
    scope,
    openEnvironmentId ? [openEnvironmentId, ...connected] : connected,
    [...ids],
    computers.map(({ id, name, online, origin }) => ({
      environmentId: id,
      name,
      offline: !online,
      isCloud: origin?.kind === "cloud",
    })),
  );
  // A list that is read again keeps what it said, so nothing under it moves.
  const [settled, setSettled] = useState<typeof list.status>();
  const said = directory.computers && list.status !== "loading" ? list.status : settled;
  if (said !== settled) setSettled(said);
  if (directory.computers) return { ...list, status: said ?? list.status };
  return {
    ...list,
    status: directory.failed ? ("failed" as const) : ("loading" as const),
    retry: () => {
      directory.retry();
      list.retry();
    },
  };
}
