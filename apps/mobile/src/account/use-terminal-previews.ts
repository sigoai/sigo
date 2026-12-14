import { queryKeys } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useReducer } from "react";

import { subscribeTerminalPreviews } from "../environment-api.ts";
import type { EnvironmentConnection } from "../environment/connection.ts";
import { useLiveTopic } from "./use-live-topic.ts";

const PREVIEW_LINES = 22;
const EMPTY_PREVIEWS: Readonly<Record<string, string>> = {};

/** Subscribe to read-only terminal thumbnails only while the Space detail is visible. */
export function useTerminalPreviews(
  connection: EnvironmentConnection,
  references: readonly TerminalReference[],
  enabled: boolean,
): { readonly previews: Readonly<Record<string, string>>; readonly refetch: () => void } {
  const key = JSON.stringify(references);
  const queryKey = queryKeys.environment(connection.id, "terminal-previews", key);
  const queryClient = useQueryClient();
  const [retryToken, refetch] = useReducer((token: number) => token + 1, 0);
  const query = useQuery<Record<string, string>>({ queryKey, queryFn: skipToken });
  useLiveTopic<Record<string, string>>({
    connection,
    key,
    active: enabled && references.length > 0,
    retryToken,
    subscribe: (reader, signal) =>
      subscribeTerminalPreviews(connection, references, PREVIEW_LINES, reader, signal),
    publish: (previews) => queryClient.setQueryData(queryKey, previews),
  });
  return { previews: query.data ?? EMPTY_PREVIEWS, refetch };
}
