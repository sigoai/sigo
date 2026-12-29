import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { accountEnvironmentsQuery } from "../account/account-session.ts";
import { shownComputers } from "../computers/workbench-computers.ts";
import type { EnvironmentSession } from "../environment/environment-context.ts";
import { useEnvironmentTopology } from "../environment/environment-projection.ts";
import { useTrustedComputers } from "../environment/trusted-computers.ts";
import { useLastFailure } from "./last-failure.ts";
import type { PageInFront } from "./navigation/page-in-front.ts";

const FIRST_COMPUTER_MS = 5_000;

/** Computers opened since this page was loaded, the one in front included. */
function useVisitedComputers(inFront: PageInFront): readonly string[] {
  const [visited, setVisited] = useState<readonly string[]>([]);
  const current = inFront.kind === "computer" ? inFront.environmentId : undefined;
  if (!current || visited.includes(current)) return visited;
  const next = [...visited, current];
  setVisited(next);
  return next;
}

export type ShellDirectory = ReturnType<typeof useShellComputers>;

/** The computers of the account, and which of them this browser may read. */
export function useShellComputers(
  service: URL,
  accountId: string,
  session: EnvironmentSession | undefined,
  /** The computer that the address names. */
  environmentId: string | undefined,
  inFront: PageInFront,
) {
  const visited = useVisitedComputers(inFront);
  const list = useQuery({
    ...accountEnvironmentsQuery(service),
    // The page says that the first computer shows up by itself.
    refetchInterval: ({ state }) =>
      state.data?.environments.length === 0 ? FIRST_COMPUTER_MS : false,
  });
  const failed = useLastFailure(list) !== null;
  const listed = list.data?.environments;
  // One opened by its address stays listed: its page reads the Spaces that the sidebar keeps current.
  const computers = useMemo(() => {
    if (!listed) return undefined;
    const offered = new Set(shownComputers(listed));
    return listed.filter((item) => offered.has(item) || visited.includes(item.id));
  }, [listed, visited]);
  const known =
    useEnvironmentTopology(session?.client, false, session !== undefined).projection !== undefined;
  const answering = known ? environmentId : undefined;
  // One that this build does not offer may trust this browser from another build.
  const trust = useTrustedComputers(service, accountId, environmentId, answering);
  return {
    computers,
    failed,
    retry: () => void list.refetch(),
    nameOf: (id: string) => listed?.find((item) => item.id === id)?.name,
    visited,
    /** The one in front, once this browser reached for it. */
    opened: session && environmentId && visited.includes(environmentId) ? environmentId : undefined,
    /** The one in front, once it has answered this browser. */
    answering,
    trusted: {
      ids: trust.ids.filter(
        (id) =>
          !listed?.some((item) => item.id === id) || computers?.some((item) => item.id === id),
      ),
      known: trust.known,
    },
  };
}
