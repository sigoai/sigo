import { AccountApi } from "@sigo/accounts/client";

import { clearMobileService } from "../security/access-scopes.ts";
import { readBearer } from "./account-client.ts";

export { AccountSessionExpired, GrantRefused, type ServiceProbe } from "@sigo/accounts/client";

// Account Service HTTP API on the Service (API) origin, using the AccountApi shared with Web and desktop.
// The app uses the session token saved by expoClient as a Bearer token; there is no browser Origin and no CORS.

/** Account API for a Service; throws AccountSessionExpired when the session is missing or returns 401. */
export function accountApi(service: URL, bearer = () => readBearer(service)): AccountApi {
  return new AccountApi(service, {
    bearer,
    onSessionExpired(bearer) {
      void readBearer(service)
        .then((current) => {
          if (current === bearer) return clearMobileService(service.origin);
          return undefined;
        })
        .catch(() => undefined);
    },
  });
}
