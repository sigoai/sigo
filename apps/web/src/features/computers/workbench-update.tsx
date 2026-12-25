import { EnvironmentUpdateRequired } from "@sigo/environment/client";
import { environmentHello } from "@sigo/environment/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";

import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { HomeLink, PlaceUnavailable } from "./place-unavailable.tsx";

// Web is released on its own, before people update their computers, so it also serves a computer that
// speaks an older Environment protocol (ADR-0098). Only the workbench needs the current version, and it asks here.

/** How often a computer that needs an update is asked whether it has it. */
const RECHECK_MS = 10_000;

async function needsUpdate(client: EnvironmentClient, signal: AbortSignal): Promise<boolean> {
  const { negotiateProtoEnvironmentHello } = await import("@sigo/environment/proto-hello");
  try {
    await negotiateProtoEnvironmentHello(client.rpc, environmentHello("web"), signal);
    return false;
  } catch (error) {
    if (error instanceof EnvironmentUpdateRequired && error.action === "update_daemon") return true;
    throw error;
  }
}

/** Whether this computer runs a Sigo that is too old for the workbench; false until it has said so. */
export function useWorkbenchNeedsUpdate(client: EnvironmentClient, connected: boolean): boolean {
  const { data } = useQuery({
    queryKey: queryKeys.environment(environmentKey(client.target), "workbench-update"),
    queryFn: ({ signal }) => needsUpdate(client, signal),
    enabled: connected,
    staleTime: ({ state }) => (state.data === false ? Number.POSITIVE_INFINITY : 0),
    refetchInterval: ({ state }) => (state.data ? RECHECK_MS : false),
  });
  return data === true;
}

export function WorkbenchNeedsUpdate({ computer }: { computer: string }) {
  return (
    <PlaceUnavailable
      heading={`Update Sigo on ${computer}`}
      detail="Its version is too old to open terminals in the browser. Update the Sigo app there, or run “sigo update” in a terminal on it. This page then opens by itself."
    >
      <HomeLink />
    </PlaceUnavailable>
  );
}
