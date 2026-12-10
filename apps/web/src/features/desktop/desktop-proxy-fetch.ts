import { z } from "zod";

import type { DesktopWorkbench } from "./desktop-workbench.ts";

// Account API transport for Desktop: requests are tunneled through the main-process proxy, which attaches the Account
// bearer so the token never reaches the renderer (ADR-0014). Used by the Space API and Personal access token management.

const desktopReplySchema = z.object({ status: z.number().int(), body: z.string() });
type ProxyMethod = "GET" | "POST" | "PUT" | "DELETE";

function proxyMethod(method: string): ProxyMethod | undefined {
  const upper = method.toUpperCase();
  return upper === "GET" || upper === "POST" || upper === "PUT" || upper === "DELETE"
    ? upper
    : undefined;
}

/** Fetch that tunnels an Account API request through the Desktop main process. */
export function desktopProxyFetch(
  bridge: NonNullable<DesktopWorkbench["cloud"]>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const method = proxyMethod(request.method);
    if (!method) return Response.json({ error: "unsupported_method" }, { status: 405 });
    const url = new URL(request.url);
    const body = method === "GET" ? "" : await request.text();
    const reply = await bridge.request({
      method,
      path: `${url.pathname}${url.search}`,
      ...(body && { body }),
    });
    if (!reply) return Response.json({ error: "session_required" }, { status: 401 });
    const parsed = desktopReplySchema.safeParse(reply);
    if (!parsed.success) return Response.json({ error: "invalid_proxy_reply" }, { status: 502 });
    const { status, body: replyBody } = parsed.data;
    return new Response(status === 204 ? null : replyBody, {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
}
