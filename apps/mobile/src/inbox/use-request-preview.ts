import { queryKeys } from "@sigo/state/react";
import type { InboxRequest, StaleRequest } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";

import { previewInboxRequest } from "../environment-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";

type QuickReplyView =
  | { kind: "loading" }
  | { kind: "current"; tail: string[] }
  | { kind: "stale"; stale: StaleRequest }
  | { kind: "failed" };

/** The end of the terminal that waits, once its computer says that the request still does. */
export function useRequestPreview(
  service: URL,
  request: InboxRequest,
  online: boolean,
): { readonly view: QuickReplyView; readonly reload: () => void } {
  const connection = relayConnectionFor(service, request.reference.environmentId);
  const preview = useQuery({
    queryKey: queryKeys.environment(connection.id, "inbox-preview", request),
    queryFn: ({ signal }) => previewInboxRequest(connection, request, signal),
    enabled: online,
    retry: false,
    gcTime: 0,
  });
  let view: QuickReplyView = { kind: "loading" };
  if (preview.data?.status === "current") view = { kind: "current", tail: preview.data.tail };
  else if (preview.data) view = { kind: "stale", stale: preview.data };
  else if (preview.isError) view = { kind: "failed" };
  return { view, reload: () => void preview.refetch() };
}
