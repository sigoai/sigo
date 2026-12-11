import { createWorkspacesApi, type WorkspacesApi } from "@sigo/workspaces/headless";

import { readBearer } from "../account/account-client.ts";

// Mobile Workspace API client (ADR-0044, ADR-0052): wraps `@sigo/workspaces/headless` with the mobile Account Bearer token.
// Unauthenticated requests (such as public `/join/<token>` previews before sign-in) omit the Authorization header.

const apis = new Map<string, WorkspacesApi>();

export function mobileWorkspacesApi(service: URL): WorkspacesApi {
  const existing = apis.get(service.origin);
  if (existing) return existing;
  const api = createWorkspacesApi({
    origin: service.origin,
    fetch: async (request) => {
      const bearer = await readBearer(service);
      const headers = new Headers(request.headers);
      if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
      const hasBody = request.method !== "GET" && request.method !== "HEAD";
      const body = hasBody ? await request.text() : undefined;
      return fetch(request.url, {
        method: request.method,
        headers,
        ...(body !== undefined && { body }),
        signal: request.signal,
      });
    },
  });
  apis.set(service.origin, api);
  return api;
}
