import { queryKeys } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";

import { readTerminalPreviews } from "../environment-api.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";

/** Low-rate thumbnail refresh interval while IOSSpaceDetail is foregrounded and visible (decision 0061). */
const PREVIEW_REFRESH_MS = 3_000;
const PREVIEW_LINES = 22;

const EMPTY_PREVIEWS: Readonly<Record<string, string>> = {};

/**
 * Polls read-only plain-text terminal screen snapshots for the visible tab's live panes in SpaceDetail.
 * Stops immediately when the screen is hidden, covered by a terminal, or backgrounded.
 */
export function useTerminalPreviews(
  connection: EnvironmentConnection,
  references: readonly TerminalReference[],
  enabled: boolean,
): { readonly previews: Readonly<Record<string, string>>; readonly refetch: () => void } {
  const key = references.map((ref) => `${ref.coreId}:${ref.address}`).join(",");
  const active = enabled && references.length > 0;
  const query = useQuery({
    queryKey: queryKeys.environment(connection.id, "terminal-previews", key),
    queryFn: ({ signal }) => readTerminalPreviews(connection, references, signal, PREVIEW_LINES),
    enabled: active,
    refetchInterval: active ? PREVIEW_REFRESH_MS : false,
    retry: false,
    placeholderData: (previous) => previous,
  });
  return {
    previews: query.data ?? EMPTY_PREVIEWS,
    refetch: () => {
      void query.refetch();
    },
  };
}
