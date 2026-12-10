import { createSpacesApi, type SpacesApi } from "@sigo/spaces/headless";

import { useAccountTransport } from "../account/account-transport.ts";

/** Space API for the signed-in Account on the workbench Service, or undefined while signed out. */
export function useSpacesApi(): SpacesApi | undefined {
  const transport = useAccountTransport();
  return transport && createSpacesApi(transport);
}
