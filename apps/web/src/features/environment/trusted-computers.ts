import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";

import { deviceKeyEnvironments } from "./device-key.ts";

/**
 * Computers this browser holds a device key for. Connecting to one of them asks nobody for
 * approval; every other computer gets a request only when the person opens it.
 */
export function useKeyedComputers(service: URL | undefined): readonly string[] {
  const origin = service?.origin ?? "";
  return (
    useQuery({
      queryKey: queryKeys.service(origin, "device-key-computers"),
      queryFn: () => deviceKeyEnvironments(origin),
      enabled: service !== undefined,
      staleTime: 0,
      retry: false,
    }).data ?? []
  );
}
