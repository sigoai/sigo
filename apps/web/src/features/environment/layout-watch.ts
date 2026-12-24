import { parseLayoutViews, type LayoutView } from "@sigo/layout/client";
import { queryKeys } from "@sigo/state/react";
import {
  queryOptions,
  skipToken,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";

import { webOfflineSnapshot } from "../security/offline-snapshot.ts";
import { LAYOUTS_TOPIC } from "./channel-port.ts";
import { environmentKey, type EnvironmentClient } from "./environment-api.ts";
import { seenSpaces, seenSpacesSchema, type SeenSpaces } from "./seen-spaces.ts";

// The Spaces of a computer: one subscription for all its cores. What the sidebar shows of them stays
// in the 7-day offline snapshot store, so that a computer out of reach still shows its places. Following never asks for approval:
// a topic of a computer that the person did not open stays in the background (`environment-api.ts`).

const RETRY_MIN_MS = 500;
const RETRY_MAX_MS = 10_000;
const MAX_SNAPSHOT_BYTES = 512 * 1024;

export type ComputerLayouts = Readonly<Record<string, LayoutView>>;

export interface FollowedLayouts {
  /** Undefined until this browser has read the computer; a snapshot does not hold them. */
  readonly layouts?: ComputerLayouts;
  readonly spaces: SeenSpaces;
  /** What the computer publishes now has a shape that this page does not know; the rest is what it read before. */
  readonly unreadable?: true;
}

function layoutsKey(client: EnvironmentClient, coreKey: string) {
  return queryKeys.environment(environmentKey(client.target), "layouts", coreKey);
}

function coreKeyOf(coreIds: readonly string[]): string {
  return [...new Set(coreIds)].sort().join("\0");
}

function savedSpaces(client: EnvironmentClient, coreKey: string) {
  return webOfflineSnapshot(client.access, `layout:${coreKey}`, MAX_SNAPSHOT_BYTES);
}

/** The Spaces that this browser saw last, from its own storage. */
export async function readSavedSpaces(
  client: EnvironmentClient,
  coreIds: readonly string[],
): Promise<SeenSpaces | undefined> {
  const saved = await savedSpaces(client, coreKeyOf(coreIds))?.read();
  return seenSpacesSchema.safeParse(saved?.value).data;
}

function readLayouts(value: unknown): ComputerLayouts | undefined {
  try {
    return parseLayoutViews(value);
  } catch {
    // The caller says so: the computer may have a newer Sigo than this page.
    return undefined;
  }
}

async function follow(
  client: EnvironmentClient,
  coreKey: string,
  signal: AbortSignal,
  publish: (followed: FollowedLayouts | "unreadable") => void,
): Promise<void> {
  const snapshot = savedSpaces(client, coreKey);
  const cached = seenSpacesSchema.safeParse((await snapshot?.read())?.value);
  signal.throwIfAborted();
  if (cached.success) publish({ spaces: cached.data });
  let seed: Parameters<EnvironmentClient["topic"]>[2];
  const target = { method: LAYOUTS_TOPIC, params: { coreIds: coreKey.split("\0") } } as const;
  for (let attempt = 0; ; attempt += 1) {
    try {
      for await (const state of client.topic(target, signal, seed)) {
        if (!state.live || state.value === undefined) continue;
        const layouts = readLayouts(state.value);
        if (!layouts) {
          // Another subscription would bring the same bytes, so this one waits for the next change.
          publish("unreadable");
          continue;
        }
        const spaces = seenSpaces(layouts);
        if (state.cursor) {
          seed = { cursor: state.cursor, value: state.value };
          snapshot?.save(spaces);
        }
        attempt = 0;
        publish({ layouts, spaces });
      }
    } catch {
      // A lost or refused subscription is opened again below; the last places stay on screen.
    }
    signal.throwIfAborted();
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(RETRY_MIN_MS * 2 ** attempt, RETRY_MAX_MS)),
    );
    signal.throwIfAborted();
  }
}

/** Keeps the layouts of these cores current for `useComputerLayouts` while mounted. */
export function useFollowLayouts(client: EnvironmentClient, coreIds: readonly string[]): void {
  const queryClient = useQueryClient();
  const coreKey = coreKeyOf(coreIds);
  useEffect(() => {
    if (!coreKey || client.access?.signal.aborted) return;
    const lifetime = new AbortController();
    const signal = client.access
      ? AbortSignal.any([lifetime.signal, client.access.signal])
      : lifetime.signal;
    void follow(client, coreKey, signal, (followed) => {
      if (signal.aborted) return;
      queryClient.setQueryData<FollowedLayouts>(layoutsKey(client, coreKey), (current) => {
        if (followed === "unreadable")
          return { ...(current ?? { spaces: {} }), unreadable: true as const };
        return followed.layouts || !current ? followed : current;
      });
    }).catch(() => {
      // Only leaving the page or losing access ends it.
    });
    return () => lifetime.abort();
  }, [client, coreKey, queryClient]);
}

/** The layout of a core that this page read last, if it did. */
export function readFollowedLayout(
  queryClient: QueryClient,
  client: EnvironmentClient,
  coreId: string,
): LayoutView | undefined {
  // The key has all cores of the computer, so a core that came or went leaves older entries behind.
  const queryKey = queryKeys.environment(environmentKey(client.target), "layouts");
  return queryClient
    .getQueryCache()
    .findAll({ queryKey })
    .toSorted((one, other) => other.state.dataUpdatedAt - one.state.dataUpdatedAt)
    .map((query) => queryClient.getQueryData<FollowedLayouts>(query.queryKey)?.layouts?.[coreId])
    .find((layout) => layout !== undefined);
}

/** What a page follows of these cores. It follows nothing itself. */
export function computerLayoutsQuery(client: EnvironmentClient, coreIds: readonly string[]) {
  return queryOptions<FollowedLayouts>({
    queryKey: layoutsKey(client, coreKeyOf(coreIds)),
    queryFn: skipToken,
  });
}

/** The Spaces of these cores: live, or the last ones this browser saw; undefined before the first. */
export function useComputerLayouts(
  client: EnvironmentClient,
  coreIds: readonly string[],
): FollowedLayouts | undefined {
  return useQuery(computerLayoutsQuery(client, coreIds)).data;
}
