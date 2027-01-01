import { accountEnvironmentsQueryOptions } from "@sigo/accounts/headless";
import { workbenchComputers, type AccountEnvironments } from "@sigo/relay/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";

import { accountApi, AccountSessionExpired } from "./account-api.ts";
import { keepAccount } from "./kept-account.ts";

export type Computer = AccountEnvironments["environments"][number];

const directoryQuery = (service: URL) =>
  accountEnvironmentsQueryOptions(service.origin, async (signal) => {
    const directory = await accountApi(service).readEnvironments(signal);
    keepAccount(service.origin, directory);
    return directory;
  });

/** A release build leaves out development Environments (ADR-0100). */
function offered(directory: AccountEnvironments): AccountEnvironments {
  return { ...directory, environments: workbenchComputers(directory.environments, __DEV__) };
}

/** Every computer linked to the account, including the ones that a release build does not show: deleting the account unlinks them all. */
export function useAccountComputerCount(service: URL): number | undefined {
  return useQuery(directoryQuery(service)).data?.environments.length;
}

/** One computer of the account, or `undefined` while the list is not there or does not have it. */
export function useComputer(service: URL, environmentId: string): Computer | undefined {
  return useQuery(directoryQuery(service)).data?.environments.find(
    ({ id }) => id === environmentId,
  );
}

/** Computers this app offers (one query for Inbox, Spaces, filters, pickers, and Settings). */
export function useComputers(service: URL, onExpired: () => void) {
  const query = useQuery({ ...directoryQuery(service), select: offered });
  const expired = query.error instanceof AccountSessionExpired;
  const onSessionExpired = useEffectEvent(onExpired);
  // Session expiry is an external account state change: notify caller to return to sign-in.
  useEffect(() => {
    if (expired) onSessionExpired();
  }, [expired]);
  return {
    computers: query.data,
    readAt: query.dataUpdatedAt,
    // Without a connection Query does not even ask.
    failed: (query.isError && !expired) || query.fetchStatus === "paused",
    /** The list is being read, including again after a failure. */
    checking: query.isFetching,
    retry: () => void query.refetch(),
  };
}
