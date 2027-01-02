import {
  applyEnvironmentStreamEvent,
  environmentStreamEventSchema,
} from "@sigo/environment/contract";
import { queryKeys } from "@sigo/state/react";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { useQueries } from "@tanstack/react-query";

import { webOfflineSnapshot } from "../security/offline-snapshot.ts";
import { environmentKey, type EnvironmentClient } from "./environment-api.ts";
import { resolveEnvironmentSession } from "./environment-context.ts";
import {
  isEnvironmentSignedOut,
  useEnvironmentProjectionSnapshots,
} from "./environment-projection.ts";
import { computerLayoutsQuery, readSavedSpaces, type FollowedLayouts } from "./layout-watch.ts";
import type { SeenSpaces } from "./seen-spaces.ts";
import { placeSpaces, type PlacedSpace } from "./use-computer-places.ts";

// The places of several computers from what this browser already has: what the page follows now, or
// the offline snapshot. It asks no computer anything, so a search wakes and connects to none.

const MAX_SNAPSHOT_BYTES = 512 * 1024;

export interface KnownPlaces {
  readonly environmentId: string;
  readonly cores: TerminalDirectory["cores"];
  readonly spaces: readonly PlacedSpace[];
  readonly layouts: FollowedLayouts["layouts"];
}

interface SavedPlaces {
  readonly cores: TerminalDirectory["cores"];
  readonly spaces: SeenSpaces;
}

async function readSavedPlaces(client: EnvironmentClient): Promise<SavedPlaces | null> {
  const saved = await webOfflineSnapshot(client.access, "environment", MAX_SNAPSHOT_BYTES)?.read();
  const event = environmentStreamEventSchema.safeParse(saved?.value);
  if (!event.success || event.data.kind !== "snapshot") return null;
  const cores = applyEnvironmentStreamEvent(undefined, event.data).state?.directory.cores ?? [];
  const spaces = await readSavedSpaces(
    client,
    cores.map(({ coreId }) => coreId),
  );
  return { cores, spaces: spaces ?? {} };
}

export function useKnownPlaces(
  service: URL,
  environmentIds: readonly string[],
): readonly KnownPlaces[] {
  const clients = environmentIds.flatMap((environmentId) => {
    const client = resolveEnvironmentSession({ service, environmentId })?.client;
    return client && !isEnvironmentSignedOut(client) ? [client] : [];
  });
  const live = useEnvironmentProjectionSnapshots(
    clients.map((client) => ({ client, host: false })),
  );
  const saved = useQueries({
    queries: clients.map((client) => ({
      queryKey: queryKeys.environment(environmentKey(client.target), "saved-places"),
      queryFn: () => readSavedPlaces(client),
      // Read again each time: another tab may have saved newer places.
      staleTime: 0,
      gcTime: 0,
      retry: false,
      networkMode: "always" as const,
    })),
  });
  const coresOf = clients.map(
    (_, index) => live[index]?.projection?.directory.cores ?? saved[index]?.data?.cores ?? [],
  );
  const followed = useQueries({
    queries: clients.map((client, index) =>
      computerLayoutsQuery(
        client,
        (coresOf[index] ?? []).map(({ coreId }) => coreId),
      ),
    ),
  });
  return clients.map(({ target }, index) => {
    const cores = coresOf[index] ?? [];
    const seen = followed[index]?.data?.spaces ?? saved[index]?.data?.spaces ?? {};
    return {
      environmentId: target.environmentId,
      cores,
      spaces: placeSpaces(cores, seen),
      layouts: followed[index]?.data?.layouts,
    };
  });
}
