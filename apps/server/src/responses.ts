/**
 * Cross-origin isolated hosted Web pages (COEP require-corp, ADR-0028) block cross-origin no-cors resources lacking CORP.
 * Tag every API response with `Cross-Origin-Resource-Policy: cross-origin` so the page may reference it directly.
 */
export function withResourcePolicy(response: Response): Response {
  if (response.status === 101 || response.webSocket) return response;
  const headers = new Headers(response.headers);
  headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** `GET /version`: which build serves this origin, probed by the release workflow after each deploy. */
export function versionResponse(
  service: string,
  env: { SIGO_RELEASE_SHA?: string; SIGO_RELEASE?: string },
): Response {
  return Response.json(
    { service, sha: env.SIGO_RELEASE_SHA || "dev", release: env.SIGO_RELEASE || "dev" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
