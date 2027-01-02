import { queryOptions } from "@tanstack/react-query";

import { probeService } from "./account-api.ts";

/** What a Service offers, such as its sign-in providers. */
export function serviceMetadataQuery(service: URL) {
  return queryOptions({
    queryKey: ["service-metadata", service.origin],
    queryFn: ({ signal }) => probeService(service, signal),
    retry: false,
  });
}
