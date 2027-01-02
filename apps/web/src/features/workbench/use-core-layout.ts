import type { VersionedLayout } from "@sigo/layout/contract";
import { loadBindings, type SplitRules } from "@sigo/terminal-engine/bindings";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import type { CoreLayout } from "./core-layout.ts";
import { coreLayoutOf } from "./core-layouts.ts";

export const engineQuery = {
  queryKey: ["terminal-engine"],
  queryFn: loadBindings,
  staleTime: Number.POSITIVE_INFINITY,
  gcTime: Number.POSITIVE_INFINITY,
  structuralSharing: false,
  networkMode: "always",
} as const;

/** The layout of a core, kept on what the computer publishes. Undefined until the engine is loaded. */
export function useCoreLayout(
  client: EnvironmentClient,
  coreId: string,
  watched: VersionedLayout | undefined,
  enabled = true,
): {
  layout: CoreLayout | undefined;
  rules: SplitRules | undefined;
  failed: boolean;
  retry: () => void;
} {
  const engine = useQuery({ ...engineQuery, enabled });
  const layout =
    enabled && watched && engine.data
      ? coreLayoutOf(client, coreId, engine.data, watched)
      : undefined;
  useEffect(() => {
    if (watched) layout?.follow(watched);
  }, [layout, watched]);
  return { layout, rules: engine.data, failed: engine.isError, retry: () => void engine.refetch() };
}
