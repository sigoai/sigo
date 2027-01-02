import {
  EnvironmentUpdateRequired,
  requestComputerUpdate,
  type ComputerUpdateProgress,
} from "@sigo/environment/client";
import { environmentHello } from "@sigo/environment/contract";
import { useComputerUpdate } from "@sigo/environment/headless";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";

import { Button } from "../../ui/index.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { DevicesLink, PlaceUnavailable } from "./place-unavailable.tsx";

// Web is released on its own, before people update their computers, so it also serves a computer that
// speaks an older Environment protocol (ADR-0098). Only the workbench needs the current version, and it asks here.

/** How often a computer that needs an update is asked whether it has it. */
const RECHECK_MS = 10_000;

async function readUpdate(
  client: EnvironmentClient,
  signal: AbortSignal,
): Promise<EnvironmentUpdateRequired | null> {
  const { negotiateProtoEnvironmentHello } = await import("@sigo/environment/proto-hello");
  try {
    await negotiateProtoEnvironmentHello(client.rpc, environmentHello("web"), signal);
    return null;
  } catch (error) {
    if (error instanceof EnvironmentUpdateRequired && error.action === "update_daemon")
      return error;
    throw error;
  }
}

/** Why this computer's Sigo is too old for the workbench; undefined until it has said so. */
export function useWorkbenchUpdate(
  client: EnvironmentClient,
  connected: boolean,
): EnvironmentUpdateRequired | undefined {
  const { data } = useQuery({
    queryKey: queryKeys.environment(environmentKey(client.target), "workbench-update"),
    queryFn: ({ signal }) => readUpdate(client, signal),
    enabled: connected,
    staleTime: ({ state }) => (state.data === null ? Number.POSITIVE_INFINITY : 0),
    refetchInterval: ({ state }) => (state.data ? RECHECK_MS : false),
  });
  return data ?? undefined;
}

const PROGRESS: Record<Exclude<ComputerUpdateProgress, "upToDate" | "failed">, string> = {
  checking: "Looking for the update…",
  downloading: "Downloading the update…",
  installing: "Sigo restarts there. This page then opens by itself.",
};

export function WorkbenchNeedsUpdate({
  client,
  computer,
  canUpdate,
}: {
  client: EnvironmentClient;
  computer: string;
  /** The computer updates itself when this page asks. */
  canUpdate: boolean;
}) {
  const { progress, start } = useComputerUpdate((signal) =>
    requestComputerUpdate(client.rpc, signal),
  );
  if (!canUpdate)
    return (
      <PlaceUnavailable
        heading={`Update Sigo on ${computer}`}
        detail="Its version is too old to open terminals in the browser. Update the Sigo app there, or run “sigo update” in a terminal on it. This page then opens by itself."
      >
        <DevicesLink />
      </PlaceUnavailable>
    );
  if (progress === undefined)
    return (
      <PlaceUnavailable
        heading={`Update Sigo on ${computer}`}
        detail="Its version is too old to open terminals in the browser. Your terminals keep running while Sigo restarts there."
      >
        <Button onClick={start}>Update now</Button>
        <DevicesLink />
      </PlaceUnavailable>
    );
  if (progress === "failed" || progress === "upToDate")
    return (
      <PlaceUnavailable
        heading={
          progress === "failed"
            ? `Sigo on ${computer} did not update`
            : `No update for ${computer} yet`
        }
        detail={
          progress === "failed"
            ? "Try again, or open Sigo there and choose Check for Updates."
            : "It has the newest published Sigo, and this page needs a newer one. Try again later."
        }
      >
        <Button onClick={start}>Try again</Button>
        <DevicesLink />
      </PlaceUnavailable>
    );
  return (
    <PlaceUnavailable
      heading={`Updating Sigo on ${computer}`}
      detail={<span role="status">{PROGRESS[progress]}</span>}
    >
      <DevicesLink />
    </PlaceUnavailable>
  );
}
