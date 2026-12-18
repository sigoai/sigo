import { WORKBENCH_HEADERS } from "./workbench-headers.ts";
import { isApiPath } from "./workbench-paths.ts";

// Request routing for the desktop workbench protocol (`sigo-local://workbench/`, ADR-0011, ADR-0083).
// The protocol serves pages and static files only. The renderer reaches Host daemon over its Secure
// channel port, so `/api/` stays reserved and is refused. Electron-free for unit tests.

export interface WorkbenchProtocolTarget {
  /** Whether the request targets the workbench origin while its window is open. */
  readonly authorized: boolean;
  /** Serves a page or static file; rejects when the page cannot be built yet. */
  readonly servePage: (request: Request, pathname: string) => Promise<Response>;
}

/** Protocol denial response: empty body with the same security headers as pages. */
function refuse(status: number): Response {
  return new Response(null, { status, headers: WORKBENCH_HEADERS });
}

/** Answers one workbench protocol request. Every `/api/` path is 404, whatever the state of the window or Host daemon. */
export async function serveWorkbench(
  request: Request,
  { authorized, servePage }: WorkbenchProtocolTarget,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (isApiPath(pathname)) return refuse(404);
  if (!authorized) return refuse(403);
  if (request.method !== "GET") return refuse(405);
  try {
    return await servePage(request, pathname);
  } catch (error: unknown) {
    // Host daemon stayed unavailable: local Environment cannot be identified, so let the page reload and retry later.
    console.error(error);
    return refuse(503);
  }
}
