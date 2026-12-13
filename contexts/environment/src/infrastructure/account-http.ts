/** Service returned an unrecognized response (version mismatch or service error). */
export class LoginServiceError extends Error {
  override name = "LoginServiceError";
}

const TIMEOUT_MS = 10_000;

export interface ServiceRequest {
  /** Defaults to JSON POST when body is present, otherwise GET. */
  method?: "DELETE";
  ifMatch?: string;
  body?: string;
  bearer?: string;
  signal?: AbortSignal | undefined;
}

export function request(
  service: URL,
  path: string,
  { method, body, bearer, signal, ifMatch }: ServiceRequest = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (bearer) headers["Authorization"] = `Bearer ${bearer}`;
  if (ifMatch) headers["If-Match"] = ifMatch;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return fetch(new URL(path, service), {
    method: method ?? (body === undefined ? "GET" : "POST"),
    redirect: "error",
    headers,
    ...(body !== undefined && { body }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

export async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    // Let the caller's schema validation handle non-JSON responses.
    return undefined;
  }
}
