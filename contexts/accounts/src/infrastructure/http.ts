import { DESKTOP_WEB_SURFACE_ORIGIN, isAllowedWebOrigin } from "../contract.ts";

// Shared HTTP boundary for the account service and relay on the same Worker: enables CORS only for the configured Web origin and loopback origins, and reads JSON bodies up to a size limit.

/** Parses JSON text; returns undefined if invalid so the caller's schema rejects it as invalid input. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Not valid JSON: the caller's schema will reject undefined.
    return undefined;
  }
}

/** Reads and parses a JSON request body; returns undefined if it exceeds `maxLength` characters or is not valid JSON. */
export async function readJsonBody(request: Request, maxLength: number): Promise<unknown> {
  const text = await request.text();
  return text.length > maxLength ? undefined : parseJson(text);
}

/** Extracts a non-empty `Authorization: Bearer <token>` value, or undefined if absent or empty. */
export function readBearer(headers: Headers | undefined): string | undefined {
  const authorization = headers?.get("authorization");
  if (!authorization || authorization.slice(0, 7).toLowerCase() !== "bearer ") return undefined;
  const token = authorization.slice(7).trim();
  return token.length > 0 ? token : undefined;
}

/** Methods and request headers allowed in CORS preflight responses. */
export interface CorsPreflight {
  methods: string;
  headers: string;
}

/**
 * Web cross-origin policy: attaches `Access-Control-Allow-Origin` (echoing the request origin) only for `webOrigin`
 * or loopback origins (local workbench pages, `isLoopbackOrigin`); other origins (including mobile and Host daemon)
 * are processed normally without CORS headers. Preflight allows only those origins and returns 403 for others.
 * Clients always use Bearer tokens without cookies, so echoing the origin does not widen credential scope.
 */
export class WebCors {
  readonly #webOrigin: string | undefined;

  constructor(webOrigin: string | undefined) {
    this.#webOrigin = webOrigin;
  }

  /** Returns the origin if the request comes from a trusted browser or Desktop Web surface origin. */
  #origin(request: Request): string | undefined {
    const origin = request.headers.get("Origin");
    return origin !== null &&
      (isAllowedWebOrigin(this.#webOrigin, origin) || origin === DESKTOP_WEB_SURFACE_ORIGIN)
      ? origin
      : undefined;
  }

  /** Whether this request comes from the configured Web origin or a loopback origin. */
  fromWeb(request: Request): boolean {
    return this.#origin(request) !== undefined;
  }

  /** CORS headers to include in the response (empty when not from a trusted origin). */
  headers(request: Request): Record<string, string> {
    const origin = this.#origin(request);
    return origin ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {};
  }

  /** OPTIONS preflight: responds 204 with allowed methods and headers for Web origins, or 403 otherwise. */
  preflight(request: Request, allow: CorsPreflight): Response {
    if (!this.fromWeb(request)) return new Response(null, { status: 403 });
    return new Response(null, {
      status: 204,
      headers: {
        ...this.headers(request),
        "Access-Control-Allow-Methods": allow.methods,
        "Access-Control-Allow-Headers": allow.headers,
        "Access-Control-Max-Age": "600",
      },
    });
  }

  /** Attaches CORS headers to an existing response (returns unchanged if not from a Web origin); `expose` lists response headers readable by Web. */
  apply(request: Request, response: Response, expose?: string): Response {
    const origin = this.#origin(request);
    if (!origin) return response;
    const headers = new Headers(response.headers);
    headers.set("Access-Control-Allow-Origin", origin);
    if (expose) headers.set("Access-Control-Expose-Headers", expose);
    headers.append("Vary", "Origin");
    return new Response(response.body, { status: response.status, headers });
  }
}
